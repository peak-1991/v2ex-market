import type { D1DatabaseLike } from "./d1";
import { parseMemberPage, parseTopicsPayload } from "./parse";
import {
  claimCrawlSlot,
  countPendingMembers,
  deleteBoundWalletOwnedBy,
  getState,
  markMemberChecked,
  pickMembersToCheck,
  queueMembers,
  requeueStaleMembers,
  setState,
  upsertBoundWallet,
  type MemberCandidate,
  type MemberStatus,
} from "./store";

/**
 * Slow, budgeted crawler for V2EX members with a bound Solana wallet.
 *
 * Flow of a single batch (triggered by `/api/market` via `waitUntil` or the
 * protected `/api/v2ex-wallets/crawl` route):
 *   1. Claim a crawl slot — at most one batch per `V2EX_CRAWL_INTERVAL_SECONDS`.
 *   2. If the pending queue is nearly empty, discover fresh usernames from
 *      V2EX API 2.0 (Solana node topics / latest topics, 20 topics per call)
 *      using the Personal Access Token, and queue unknown members.
 *   3. Slowly check up to `V2EX_CRAWL_BATCH_SIZE` member pages, sleeping
 *      `V2EX_CRAWL_DELAY_MS` between requests, and store confirmed
 *      wallet -> username mappings in D1.
 *
 * Defaults: 1 batch / 3 min, 3 members per batch, 1.5s between requests
 * (~60 member pages + at most ~20 API calls per hour, far below the 600/hour
 * API 2.0 limit). 403/429 responses pause crawling instead of retrying hard.
 */

export const DEFAULT_API_BASE = "https://edge.v2ex.com/api/v2";
export const DEFAULT_MEMBER_BASE = "https://edge.v2ex.com";
export const DEFAULT_INTERVAL_SECONDS = 180;
export const DEFAULT_BATCH_SIZE = 3;
export const DEFAULT_DELAY_MS = 1500;
export const DEFAULT_RECHECK_UNBOUND_DAYS = 7;
export const DEFAULT_RECHECK_BOUND_DAYS = 14;
export const MAX_BATCH_SIZE = 10;
export const MAX_MEMBER_ATTEMPTS = 3;
export const SOLANA_NODE_MAX_PAGES = 44;
export const LATEST_MAX_PAGES = 20;
/** Stop spending API calls once the reported hourly quota gets this low. */
export const API_REMAINING_FLOOR = 60;
const DISCOVER_PENDING_THRESHOLD = 12;

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type CrawlEnv = Record<string, string | undefined>;

export interface CrawlConfig {
  apiBase: string;
  memberBase: string;
  apiToken: string | null;
  intervalMs: number;
  batchSize: number;
  delayMs: number;
  /** Recheck `unbound` members after this many ms (0 disables). */
  recheckUnboundMs: number;
  /** Recheck `bound` members after this many ms (0 disables). */
  recheckBoundMs: number;
}

export interface CrawlOptions {
  env?: CrawlEnv;
  nowMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export type DiscoverySource = "solana-node" | "latest";

export interface DiscoveryResult {
  source: DiscoverySource | null;
  page: number;
  usernamesFound: number;
  queued: number;
  skipped?: "missing-token" | "api-backoff" | "api-error";
  error?: string;
}

export interface MemberCheckResult {
  username: string;
  status: MemberStatus;
  canonicalUsername?: string;
  walletAddress?: string | null;
  error?: string;
  blocked?: {
    httpStatus: number;
    backoffMs: number;
  };
}

export interface CrawlResult {
  ran: boolean;
  reason?: "cooldown" | "member-backoff";
  backoffUntil?: string;
  /** Stale `unbound` / `bound` members moved back to `pending` this run. */
  requeued: number;
  discovery?: DiscoveryResult;
  checked: MemberCheckResult[];
  counts: {
    bound: number;
    unbound: number;
    failed: number;
  };
  pendingRemaining: number;
}

function readInt(env: CrawlEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/**
 * V2EX docs show the token as the full `Authorization: Bearer <token>` value,
 * so people often paste it with the `Bearer ` prefix included. Strip it here
 * because `apiHeaders` adds the prefix itself.
 */
function normalizeApiToken(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const token = trimmed.replace(/^bearer(?:\s+|$)/i, "").trim();
  return token || null;
}

export function readCrawlConfig(env: CrawlEnv = process.env): CrawlConfig {
  const token = normalizeApiToken(env.V2EX_API_TOKEN);
  return {
    apiBase: trimTrailingSlash(env.V2EX_API_BASE?.trim() || DEFAULT_API_BASE),
    memberBase: trimTrailingSlash(env.V2EX_MEMBER_BASE?.trim() || DEFAULT_MEMBER_BASE),
    apiToken: token,
    intervalMs: readInt(env, "V2EX_CRAWL_INTERVAL_SECONDS", DEFAULT_INTERVAL_SECONDS, 30, 3600) * 1000,
    batchSize: readInt(env, "V2EX_CRAWL_BATCH_SIZE", DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE),
    delayMs: readInt(env, "V2EX_CRAWL_DELAY_MS", DEFAULT_DELAY_MS, 500, 10_000),
    recheckUnboundMs:
      readInt(env, "V2EX_RECHECK_UNBOUND_DAYS", DEFAULT_RECHECK_UNBOUND_DAYS, 0, 365) *
      86_400_000,
    recheckBoundMs:
      readInt(env, "V2EX_RECHECK_BOUND_DAYS", DEFAULT_RECHECK_BOUND_DAYS, 0, 365) * 86_400_000,
  };
}

let localNextCrawlAttemptAtMs = 0;

/**
 * Isolate-local throttle for the automatic crawl piggybacked on `/api/market`.
 * Without this, every 30s poll would execute the D1 cooldown / backoff queries
 * even when no batch can run. With it, each isolate touches D1 for scheduling
 * at most once per `V2EX_CRAWL_INTERVAL_SECONDS` (the D1 `last_run_at` claim
 * still guards against concurrent isolates).
 */
export function shouldAttemptScheduledCrawl(
  nowMs: number = Date.now(),
  env: CrawlEnv = process.env,
): boolean {
  if (nowMs < localNextCrawlAttemptAtMs) return false;
  const cfg = readCrawlConfig(env);
  localNextCrawlAttemptAtMs = nowMs + cfg.intervalMs;
  return true;
}

/** Reset the isolate-local automatic crawl throttle (tests only). */
export function resetScheduledCrawlThrottle(): void {
  localNextCrawlAttemptAtMs = 0;
}

function shortError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200);
  return String(error).slice(0, 200);
}

function parseRetryAfterSeconds(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function memberPageHeaders(): HeadersInit {
  return {
    "User-Agent": BROWSER_USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  };
}

function apiHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "User-Agent": BROWSER_USER_AGENT,
  };
}

function emptyCounts(): CrawlResult["counts"] {
  return { bound: 0, unbound: 0, failed: 0 };
}

function backoffUntilIso(ms: number): string {
  return new Date(ms).toISOString();
}

async function writeBackoff(
  db: D1DatabaseLike,
  key: "member_backoff_until" | "api_backoff_until",
  untilMs: number,
  nowIso: string,
): Promise<void> {
  await setState(db, key, String(Math.floor(untilMs)), nowIso);
}

async function readBackoff(db: D1DatabaseLike, key: string): Promise<number> {
  const raw = await getState(db, key);
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

// ---------------------------------------------------------------------------
// Discovery via V2EX API 2.0 (topic author + last replier usernames)
// ---------------------------------------------------------------------------

async function discoverMembers(
  db: D1DatabaseLike,
  cfg: CrawlConfig,
  nowMs: number,
  nowIso: string,
  fetchImpl: typeof fetch,
): Promise<DiscoveryResult> {
  const skippedBase: DiscoveryResult = {
    source: null,
    page: 0,
    usernamesFound: 0,
    queued: 0,
  };

  if (!cfg.apiToken) {
    return { ...skippedBase, skipped: "missing-token" };
  }

  const apiBackoffUntil = await readBackoff(db, "api_backoff_until");
  if (apiBackoffUntil > nowMs) {
    return { ...skippedBase, skipped: "api-backoff" };
  }

  const turn = Number.parseInt((await getState(db, "discovery_turn")) ?? "0", 10) || 0;
  const source: DiscoverySource = turn % 2 === 0 ? "solana-node" : "latest";
  const pageKey = source === "solana-node" ? "solana_page" : "latest_page";
  const maxPage = source === "solana-node" ? SOLANA_NODE_MAX_PAGES : LATEST_MAX_PAGES;
  const storedPage = Number.parseInt((await getState(db, pageKey)) ?? "1", 10) || 1;
  const page = Math.min(maxPage, Math.max(1, storedPage));
  const url =
    source === "solana-node"
      ? `${cfg.apiBase}/nodes/solana/topics?p=${page}`
      : `${cfg.apiBase}/topics/latest?p=${page}`;

  const base: DiscoveryResult = { source, page, usernamesFound: 0, queued: 0 };

  let response: Response;
  try {
    response = await fetchImpl(url, { headers: apiHeaders(cfg.apiToken) });
  } catch (error) {
    const until = nowMs + 10 * 60 * 1000;
    await writeBackoff(db, "api_backoff_until", until, nowIso);
    return { ...base, skipped: "api-error", error: shortError(error) };
  }

  const remainingHeader = response.headers.get("x-rate-limit-remaining");
  const resetHeader = response.headers.get("x-rate-limit-reset");
  const remaining = remainingHeader === null ? NaN : Number(remainingHeader);
  const resetSeconds = resetHeader === null ? NaN : Number(resetHeader);
  const resetMs = Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1000 : null;

  if (response.status === 401 || response.status === 403 || response.status === 429) {
    const fallbackMs = response.status === 429 ? 15 * 60 * 1000 : 60 * 60 * 1000;
    const retryAfter = parseRetryAfterSeconds(response.headers.get("retry-after"));
    const until = Math.max(
      nowMs + 60 * 1000,
      retryAfter !== null
        ? nowMs + retryAfter * 1000
        : resetMs !== null && response.status === 429
          ? resetMs
          : nowMs + fallbackMs,
    );
    await writeBackoff(db, "api_backoff_until", until, nowIso);
    return { ...base, skipped: "api-error", error: `HTTP ${response.status}` };
  }

  if (!response.ok) {
    await writeBackoff(db, "api_backoff_until", nowMs + 10 * 60 * 1000, nowIso);
    return { ...base, skipped: "api-error", error: `HTTP ${response.status}` };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    await writeBackoff(db, "api_backoff_until", nowMs + 10 * 60 * 1000, nowIso);
    return { ...base, skipped: "api-error", error: `invalid JSON: ${shortError(error)}` };
  }

  const { usernames, topicCount } = parseTopicsPayload(payload);
  const priority = source === "solana-node" ? 10 : 1;
  const discoveredFrom = `${source}:p${page}`;
  const queued = await queueMembers(
    db,
    usernames.map((username) => ({ username, priority, source, discoveredFrom })),
    nowIso,
  );

  const nextPage = topicCount === 0 || page >= maxPage ? 1 : page + 1;
  await setState(db, pageKey, String(nextPage), nowIso);
  await setState(db, "discovery_turn", String(turn + 1), nowIso);

  // Respect the hourly quota advertised by V2EX: if it is running low, pause
  // discovery until the window resets instead of bumping into 429s.
  if (Number.isFinite(remaining) && remaining <= API_REMAINING_FLOOR) {
    const until = Math.max(resetMs ?? nowMs + 60 * 60 * 1000, nowMs + cfg.intervalMs);
    await writeBackoff(db, "api_backoff_until", until, nowIso);
  }

  return { source, page, usernamesFound: usernames.length, queued };
}

// ---------------------------------------------------------------------------
// Member page check
// ---------------------------------------------------------------------------

async function recordFailure(
  db: D1DatabaseLike,
  candidate: MemberCandidate,
  message: string,
  nowIso: string,
): Promise<MemberCheckResult> {
  const attempts = candidate.attempts + 1;
  const status: MemberStatus = attempts >= MAX_MEMBER_ATTEMPTS ? "failed" : "pending";
  await markMemberChecked(db, {
    username: candidate.username,
    status,
    walletAddress: candidate.walletAddress,
    lastError: message.slice(0, 300),
    attemptsIncrement: 1,
    nowIso,
  });
  return { username: candidate.username, status, error: message };
}

async function checkMember(
  db: D1DatabaseLike,
  candidate: MemberCandidate,
  cfg: CrawlConfig,
  nowMs: number,
  nowIso: string,
  fetchImpl: typeof fetch,
): Promise<MemberCheckResult> {
  const url = `${cfg.memberBase}/member/${encodeURIComponent(candidate.username)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: memberPageHeaders(), redirect: "follow" });
  } catch (error) {
    return recordFailure(db, candidate, `request failed: ${shortError(error)}`, nowIso);
  }

  if (response.status === 403 || response.status === 429 || response.status === 503) {
    const fallbackMs = response.status === 403 ? 60 * 60 * 1000 : response.status === 429 ? 30 * 60 * 1000 : 10 * 60 * 1000;
    const retryAfter = parseRetryAfterSeconds(response.headers.get("retry-after"));
    const backoffMs = retryAfter !== null ? Math.min(6 * 60 * 60 * 1000, Math.max(60 * 1000, retryAfter * 1000)) : fallbackMs;
    await writeBackoff(db, "member_backoff_until", nowMs + backoffMs, nowIso);
    await markMemberChecked(db, {
      username: candidate.username,
      status: "pending",
      walletAddress: candidate.walletAddress,
      lastError: `HTTP ${response.status}`,
      attemptsIncrement: 0,
      nowIso,
    });
    return {
      username: candidate.username,
      status: "pending",
      error: `HTTP ${response.status}`,
      blocked: { httpStatus: response.status, backoffMs },
    };
  }

  if (!response.ok) {
    return recordFailure(db, candidate, `HTTP ${response.status}`, nowIso);
  }

  let html: string;
  try {
    html = await response.text();
  } catch (error) {
    return recordFailure(db, candidate, `read failed: ${shortError(error)}`, nowIso);
  }

  const parsed = parseMemberPage(html, candidate.username);
  if (!parsed.recognized) {
    // A 200 without member page markers is likely an interstitial / challenge.
    const result = await recordFailure(db, candidate, "unrecognized member page", nowIso);
    const backoffMs = 10 * 60 * 1000;
    await writeBackoff(db, "member_backoff_until", nowMs + backoffMs, nowIso);
    return { ...result, blocked: { httpStatus: response.status, backoffMs } };
  }

  const canonicalUsername = parsed.canonicalUsername ?? candidate.username;

  if (parsed.walletAddress) {
    if (candidate.walletAddress && candidate.walletAddress !== parsed.walletAddress) {
      await deleteBoundWalletOwnedBy(db, candidate.walletAddress, [
        canonicalUsername,
        candidate.username,
      ]);
    }
    await upsertBoundWallet(db, {
      walletAddress: parsed.walletAddress,
      username: canonicalUsername,
      nowIso,
    });
    await markMemberChecked(db, {
      username: candidate.username,
      status: "bound",
      walletAddress: parsed.walletAddress,
      lastError: null,
      attemptsIncrement: 1,
      nowIso,
    });
    return {
      username: candidate.username,
      status: "bound",
      canonicalUsername,
      walletAddress: parsed.walletAddress,
    };
  }

  if (candidate.walletAddress) {
    await deleteBoundWalletOwnedBy(db, candidate.walletAddress, [
      canonicalUsername,
      candidate.username,
    ]);
  }
  await markMemberChecked(db, {
    username: candidate.username,
    status: "unbound",
    walletAddress: null,
    lastError: null,
    attemptsIncrement: 1,
    nowIso,
  });
  return { username: candidate.username, status: "unbound", canonicalUsername, walletAddress: null };
}

// ---------------------------------------------------------------------------
// Batch orchestration
// ---------------------------------------------------------------------------

export async function runCrawlBatch(
  db: D1DatabaseLike,
  options: CrawlOptions = {},
): Promise<CrawlResult> {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const cfg = readCrawlConfig(env);

  const memberBackoff = await readBackoff(db, "member_backoff_until");
  if (memberBackoff > nowMs) {
    return {
      ran: false,
      reason: "member-backoff",
      backoffUntil: new Date(memberBackoff).toISOString(),
      requeued: 0,
      checked: [],
      counts: emptyCounts(),
      pendingRemaining: await countPendingMembers(db),
    };
  }

  const claimed = await claimCrawlSlot(db, nowMs, cfg.intervalMs, nowIso);
  if (!claimed) {
    return {
      ran: false,
      reason: "cooldown",
      requeued: 0,
      checked: [],
      counts: emptyCounts(),
      pendingRemaining: await countPendingMembers(db),
    };
  }

  const result: CrawlResult = {
    ran: true,
    requeued: 0,
    checked: [],
    counts: emptyCounts(),
    pendingRemaining: 0,
  };

  // Re-check members whose binding result is stale: `unbound` users may have
  // bound a wallet since, and `bound` users may have changed/removed theirs.
  result.requeued = await requeueStaleMembers(
    db,
    {
      unboundCutoffIso:
        cfg.recheckUnboundMs > 0 ? new Date(nowMs - cfg.recheckUnboundMs).toISOString() : "",
      boundCutoffIso:
        cfg.recheckBoundMs > 0 ? new Date(nowMs - cfg.recheckBoundMs).toISOString() : "",
    },
    nowIso,
  );

  let pending = await countPendingMembers(db);
  if (pending < DISCOVER_PENDING_THRESHOLD) {
    result.discovery = await discoverMembers(db, cfg, nowMs, nowIso, fetchImpl);
    pending = await countPendingMembers(db);
  }

  const candidates = pending > 0 ? await pickMembersToCheck(db, cfg.batchSize) : [];
  for (let index = 0; index < candidates.length; index += 1) {
    if (index > 0) {
      const jitter = Math.floor(random() * 400);
      await sleep(cfg.delayMs + jitter);
    }
    const outcome = await checkMember(db, candidates[index], cfg, nowMs, nowIso, fetchImpl);
    result.checked.push(outcome);
    if (outcome.status === "bound") result.counts.bound += 1;
    else if (outcome.status === "unbound") result.counts.unbound += 1;
    else if (outcome.status === "failed") result.counts.failed += 1;
    if (outcome.blocked) break;
  }

  result.pendingRemaining = await countPendingMembers(db);
  const backoffAfter = await readBackoff(db, "member_backoff_until");
  if (backoffAfter > nowMs) result.backoffUntil = backoffUntilIso(backoffAfter);
  return result;
}
