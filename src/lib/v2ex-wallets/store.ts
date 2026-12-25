import type { D1DatabaseLike } from "./d1";

export type MemberStatus = "pending" | "bound" | "unbound" | "failed";

export interface MemberCandidate {
  username: string;
  status: MemberStatus;
  walletAddress: string | null;
  attempts: number;
}

export interface QueueMemberInput {
  username: string;
  priority: number;
  source: string;
  discoveredFrom: string;
}

export interface BoundWalletInput {
  walletAddress: string;
  username: string;
  nowIso: string;
}

interface BoundWalletRow {
  wallet_address: string;
  username: string;
}

interface MemberRow {
  username: string;
  status: MemberStatus;
  wallet_address: string | null;
  attempts: number;
}

interface StateRow {
  value: string;
}

interface CountRow {
  total: number;
}

// ---------------------------------------------------------------------------
// Bound wallet mapping
// ---------------------------------------------------------------------------

/** Load the full wallet -> V2EX username map (diagnostics / tests only). */
export async function loadBoundWalletMap(db: D1DatabaseLike): Promise<Map<string, string>> {
  const { results } = await db
    .prepare("SELECT wallet_address, username FROM v2ex_bound_wallets")
    .all<BoundWalletRow>();
  const map = new Map<string, string>();
  for (const row of results ?? []) {
    if (row.wallet_address && row.username) map.set(row.wallet_address, row.username);
  }
  return map;
}

const LOOKUP_CHUNK_SIZE = 40;

/**
 * Look up only the wallet addresses present in a snapshot. Avoids full-table
 * scans so D1 rows read stay bounded by the (<= 30) leaderboard wallets.
 */
export async function lookupBoundWallets(
  db: D1DatabaseLike,
  addresses: string[],
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(addresses.filter((address) => typeof address === "string" && address.length > 0)));
  const map = new Map<string, string>();
  for (let offset = 0; offset < unique.length; offset += LOOKUP_CHUNK_SIZE) {
    const chunk = unique.slice(offset, offset + LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(", ");
    const { results } = await db
      .prepare(`SELECT wallet_address, username FROM v2ex_bound_wallets WHERE wallet_address IN (${placeholders})`)
      .bind(...chunk)
      .all<BoundWalletRow>();
    for (const row of results ?? []) {
      if (row.wallet_address && row.username) map.set(row.wallet_address, row.username);
    }
  }
  return map;
}

export async function upsertBoundWallet(db: D1DatabaseLike, input: BoundWalletInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO v2ex_bound_wallets
         (wallet_address, username, source, first_seen_at, verified_at, updated_at)
       VALUES (?1, ?2, 'member-page', ?3, ?3, ?3)
       ON CONFLICT(wallet_address) DO UPDATE SET
         username = excluded.username,
         source = excluded.source,
         verified_at = excluded.verified_at,
         updated_at = excluded.updated_at`,
    )
    .bind(input.walletAddress, input.username, input.nowIso)
    .run();
}

/**
 * Remove a stale mapping after a member changes or unbinds their wallet,
 * but only if the row still belongs to one of the given usernames
 * (case-insensitive). If the old wallet has since been bound by a different
 * member, that member's mapping is left untouched.
 */
export async function deleteBoundWalletOwnedBy(
  db: D1DatabaseLike,
  walletAddress: string,
  ownerUsernames: string[],
): Promise<void> {
  const seen = new Set<string>();
  for (const candidate of ownerUsernames) {
    const username = candidate.trim();
    const key = username.toLowerCase();
    if (!username || seen.has(key)) continue;
    seen.add(key);
    await db
      .prepare(
        "DELETE FROM v2ex_bound_wallets WHERE wallet_address = ?1 AND lower(username) = lower(?2)",
      )
      .bind(walletAddress, username)
      .run();
  }
}

// ---------------------------------------------------------------------------
// Crawl queue
// ---------------------------------------------------------------------------

const QUEUE_INSERT_CHUNK_ROWS = 15;

/**
 * Queue usernames for a slow member-page check. Existing rows are kept as-is.
 * Uses multi-row INSERT OR IGNORE chunks (15 rows * 5 bound params = 75, under
 * D1's 100 bound-parameter limit) to reduce D1 round-trips per discovery page.
 */
export async function queueMembers(
  db: D1DatabaseLike,
  members: QueueMemberInput[],
  nowIso: string,
): Promise<number> {
  let queued = 0;
  for (let offset = 0; offset < members.length; offset += QUEUE_INSERT_CHUNK_ROWS) {
    const chunk = members.slice(offset, offset + QUEUE_INSERT_CHUNK_ROWS);
    const params: unknown[] = [];
    const values: string[] = [];
    for (const member of chunk) {
      const base = params.length;
      values.push(
        `(?${base + 1}, 'pending', ?${base + 2}, ?${base + 3}, ?${base + 4}, 0, ?${base + 5}, ?${base + 5})`,
      );
      params.push(member.username, member.priority, member.source, member.discoveredFrom, nowIso);
    }
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO v2ex_wallet_crawl_members
           (username, status, priority, source, discovered_from, attempts, created_at, updated_at)
         VALUES ${values.join(", ")}`,
      )
      .bind(...params)
      .run();
    queued += result.meta?.changes ?? 0;
  }
  return queued;
}

export async function countPendingMembers(db: D1DatabaseLike): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS total FROM v2ex_wallet_crawl_members WHERE status = 'pending'")
    .first<CountRow>();
  return Number(row?.total ?? 0);
}

/** Pick the next batch: Solana-node users first, then oldest discovered. */
export async function pickMembersToCheck(
  db: D1DatabaseLike,
  limit: number,
): Promise<MemberCandidate[]> {
  const { results } = await db
    .prepare(
      `SELECT username, status, wallet_address, attempts
       FROM v2ex_wallet_crawl_members
       WHERE status = 'pending'
       ORDER BY priority DESC, created_at ASC, username ASC
       LIMIT ?1`,
    )
    .bind(limit)
    .all<MemberRow>();
  return (results ?? []).map((row) => ({
    username: row.username,
    status: row.status,
    walletAddress: row.wallet_address ?? null,
    attempts: Number(row.attempts ?? 0),
  }));
}

export interface MemberCheckUpdate {
  username: string;
  status: MemberStatus;
  walletAddress: string | null;
  lastError: string | null;
  attemptsIncrement: number;
  nowIso: string;
}

export async function markMemberChecked(
  db: D1DatabaseLike,
  update: MemberCheckUpdate,
): Promise<void> {
  await db
    .prepare(
      `UPDATE v2ex_wallet_crawl_members
       SET status = ?1,
           wallet_address = ?2,
           last_error = ?3,
           attempts = attempts + ?4,
           checked_at = ?5,
           updated_at = ?5
       WHERE username = ?6`,
    )
    .bind(
      update.status,
      update.walletAddress,
      update.lastError,
      update.attemptsIncrement,
      update.nowIso,
      update.username,
    )
    .run();
}

export interface StaleRequeueCutoffs {
  /** Recheck `unbound` members checked at or before this ISO timestamp. */
  unboundCutoffIso: string;
  /** Recheck `bound` members checked at or before this ISO timestamp. */
  boundCutoffIso: string;
}

/**
 * Move stale `unbound` / `bound` members back to `pending` so the slow crawl
 * notices bindings added later or wallets that were changed / removed.
 * Returns the number of rows requeued. Empty cutoffs disable that bucket.
 */
export async function requeueStaleMembers(
  db: D1DatabaseLike,
  cutoffs: StaleRequeueCutoffs,
  nowIso: string,
): Promise<number> {
  const result = await db
    .prepare(
      `UPDATE v2ex_wallet_crawl_members
       SET status = 'pending', attempts = 0, last_error = NULL, updated_at = ?1
       WHERE (status = 'unbound' AND ?2 <> '' AND checked_at IS NOT NULL AND checked_at <= ?2)
          OR (status = 'bound' AND ?3 <> '' AND checked_at IS NOT NULL AND checked_at <= ?3)`,
    )
    .bind(nowIso, cutoffs.unboundCutoffIso, cutoffs.boundCutoffIso)
    .run();
  return result.meta?.changes ?? 0;
}

// ---------------------------------------------------------------------------
// Throttle state
// ---------------------------------------------------------------------------

export async function getState(db: D1DatabaseLike, key: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM v2ex_crawl_state WHERE key = ?1")
    .bind(key)
    .first<StateRow>();
  return row?.value ?? null;
}

export async function setState(
  db: D1DatabaseLike,
  key: string,
  value: string,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO v2ex_crawl_state (key, value, updated_at)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, nowIso)
    .run();
}

/**
 * Atomically claim the current crawl slot. Succeeds only when the stored
 * `last_run_at` is older than `intervalMs`, so concurrent requests cannot
 * start two batches at once.
 */
export async function claimCrawlSlot(
  db: D1DatabaseLike,
  nowMs: number,
  intervalMs: number,
  nowIso: string,
): Promise<boolean> {
  const threshold = String(nowMs - intervalMs);
  const updated = await db
    .prepare(
      `UPDATE v2ex_crawl_state
       SET value = ?1, updated_at = ?2
       WHERE key = 'last_run_at' AND CAST(value AS INTEGER) <= ?3`,
    )
    .bind(String(nowMs), nowIso, threshold)
    .run();
  if ((updated.meta?.changes ?? 0) > 0) return true;

  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO v2ex_crawl_state (key, value, updated_at)
       VALUES ('last_run_at', ?1, ?2)`,
    )
    .bind(String(nowMs), nowIso)
    .run();
  return (inserted.meta?.changes ?? 0) > 0;
}
