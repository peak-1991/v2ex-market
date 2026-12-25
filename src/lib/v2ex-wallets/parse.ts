/**
 * Parsing helpers for V2EX member pages and API 2.0 topic responses.
 *
 * V2EX renders a member's bound Solana wallet inside an inline script:
 *   const address = "<base58>";
 * right before initTipModal(...). Pages without a bound wallet have no such
 * constant. All parsing here is pure string handling and easy to unit test.
 */

export interface ParsedMemberPage {
  /** True when the HTML looks like a real V2EX member page (not a challenge page). */
  recognized: boolean;
  /** Username taken from the canonical link / fallback, if the page was recognized. */
  canonicalUsername: string | null;
  /** Bound Solana wallet address, or null when the member has none bound. */
  walletAddress: string | null;
}

export interface ParsedTopics {
  usernames: string[];
  topicCount: number;
}

const WALLET_ADDRESS_RE = /const\s+address\s*=\s*["']([1-9A-HJ-NP-Za-km-z]{32,44})["']/;
const CANONICAL_MEMBER_RE =
  /<link\s+rel=["']canonical["']\s+href=["']https?:\/\/(?:www\.)?v2ex\.com\/member\/([^"'/?#]+)["']/i;
const MEMBER_TITLE_RE = /<title>\s*V2EX\s*›/i;

/** Basic sanity check for a V2EX username before putting it in a URL or SQL parameter. */
export function isPlausibleUsername(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const username = value.trim();
  if (username.length < 1 || username.length > 64) return false;
  return !/[\s/?#\\]/.test(username) && username === value.trim();
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Parse a `/member/{username}` HTML page for the bound wallet and canonical username. */
export function parseMemberPage(html: string, fallbackUsername?: string): ParsedMemberPage {
  const canonicalMatch = CANONICAL_MEMBER_RE.exec(html);
  const recognized = Boolean(canonicalMatch) || MEMBER_TITLE_RE.test(html);
  if (!recognized) {
    return { recognized: false, canonicalUsername: null, walletAddress: null };
  }

  let canonicalUsername: string | null = null;
  if (canonicalMatch?.[1]) {
    const decoded = safeDecode(canonicalMatch[1]).trim();
    if (isPlausibleUsername(decoded)) canonicalUsername = decoded;
  }
  if (!canonicalUsername && fallbackUsername && isPlausibleUsername(fallbackUsername)) {
    canonicalUsername = fallbackUsername.trim();
  }

  const walletMatch = WALLET_ADDRESS_RE.exec(html);
  return {
    recognized: true,
    canonicalUsername,
    walletAddress: walletMatch?.[1] ?? null,
  };
}

function collectTopicEntries(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    const result = (payload as { result?: unknown }).result;
    if (Array.isArray(result)) return result;
  }
  return [];
}

/**
 * Extract V2EX usernames mentioned by a list of topics: the topic author and
 * the last replier. Accepts either the API 2.0 `{ success, result: [...] }`
 * envelope or a bare array of topics.
 */
export function parseTopicsPayload(payload: unknown): ParsedTopics {
  const topics = collectTopicEntries(payload);
  const seen = new Set<string>();
  const usernames: string[] = [];

  const add = (candidate: unknown) => {
    if (!isPlausibleUsername(candidate)) return;
    const username = candidate.trim();
    if (seen.has(username)) return;
    seen.add(username);
    usernames.push(username);
  };

  for (const topic of topics) {
    if (!topic || typeof topic !== "object") continue;
    const record = topic as { member?: unknown; last_reply_by?: unknown };
    const member = record.member;
    if (member && typeof member === "object") {
      add((member as { username?: unknown }).username);
    } else if (typeof member === "string") {
      add(member);
    }
    add(record.last_reply_by);
  }

  return { usernames, topicCount: topics.length };
}

/** Extract usernames from API topics JSON (convenience wrapper). */
export function collectUsernamesFromTopics(payload: unknown): string[] {
  return parseTopicsPayload(payload).usernames;
}
