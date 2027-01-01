import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { cached } from "./cache";
import {
  DEFAULT_HOLDER_BATCH_SIZE,
  HOLDER_LIMIT,
  HOLDER_RPC_CONCURRENCY,
  HOLDER_SNAPSHOT_CACHE_TTL_MS,
  dailySnapshotBoundarySec,
} from "./config";
import { fetchV2exTokenBalance } from "./solana-rpc";
import type { HolderLeaderboard, HolderRankEntry } from "./types";

/**
 * $V2EX holder leaderboard among V2EX bound wallets.
 *
 * Bound wallet mappings live in `v2ex_bound_wallets` (populated by the slow
 * V2EX crawler). Their token balances are refreshed by the Workers cron in
 * small rotating batches (`syncBoundWalletBalances`) through Solana RPC
 * `getAccountInfo` and cached in `v2ex_wallet_holdings`.
 *
 * Like the three trade boards, the holder board is a **daily 08:00 Beijing
 * time (= 00:00 UTC) snapshot**: once per boundary the top 100 bound wallets by
 * $V2EX balance are frozen in `market_holder_snapshots` (price-independent
 * token amounts only) and reused for the rest of the day. Requests read only
 * D1 and scale the stored token amounts with the current $V2EX / SOL prices,
 * so serving the board never touches the RPC. The home dashboard previews the
 * top 10 of that snapshot; the holder detail page lists all entries.
 */

export interface BoundWalletBalanceRow {
  address: string;
  username: string;
  /** UI token amount, or null when the balance has never been fetched. */
  tokenAmount: number | null;
  /** Last successful balance fetch (ISO 8601), or null. */
  fetchedAt: string | null;
  /** Last balance-check attempt (ISO 8601), or null when never attempted. */
  attemptedAt?: string | null;
}

/** One entry of the price-independent daily holder snapshot. */
export interface HolderRankSnapshotEntry {
  rank: number;
  address: string;
  username: string;
  tokenAmount: number;
}

/** Price-independent daily holder snapshot persisted in D1. */
export interface HolderSnapshot {
  /** 08:00 Beijing boundary this snapshot is cut at (ISO 8601). */
  asOf: string;
  limit: number;
  boundWalletCount: number;
  holderCount: number;
  totalTokenAmount: number;
  /** Latest successful balance refresh included in the snapshot (ISO 8601), or null. */
  balancesUpdatedAt: string | null;
  entries: HolderRankSnapshotEntry[];
}

interface BoundWalletBalanceQueryRow {
  wallet_address: string;
  username: string;
  token_amount: number | null;
  fetched_at: string | null;
  attempted_at: string | null;
}

/** Bound wallets joined with their cached $V2EX balance (one small D1 query). */
export async function loadBoundWalletBalances(
  db: D1DatabaseLike,
): Promise<BoundWalletBalanceRow[]> {
  const { results } = await db
    .prepare(
      `SELECT w.wallet_address AS wallet_address,
              w.username AS username,
              h.token_amount AS token_amount,
              h.fetched_at AS fetched_at,
              h.attempted_at AS attempted_at
       FROM v2ex_bound_wallets w
       LEFT JOIN v2ex_wallet_holdings h ON h.wallet_address = w.wallet_address`,
    )
    .all<BoundWalletBalanceQueryRow>();

  const rows: BoundWalletBalanceRow[] = [];
  for (const row of results ?? []) {
    if (!row?.wallet_address || !row.username) continue;
    const amount = row.token_amount == null ? null : Number(row.token_amount);
    rows.push({
      address: row.wallet_address,
      username: row.username,
      tokenAmount:
        amount !== null && Number.isFinite(amount) && amount >= 0 ? amount : null,
      fetchedAt:
        typeof row.fetched_at === "string" && row.fetched_at ? row.fetched_at : null,
      attemptedAt:
        typeof row.attempted_at === "string" && row.attempted_at ? row.attempted_at : null,
    });
  }
  return rows;
}

export interface BuildHolderSnapshotOptions {
  limit?: number;
}

/**
 * Pure aggregation: ranks bound wallets by $V2EX balance (descending, ties
 * broken by address) and freezes the top N token amounts into a snapshot.
 * Wallets whose balance has not been fetched yet are counted as bound wallets
 * but never appear on the board.
 */
export function buildHolderSnapshot(
  rows: BoundWalletBalanceRow[],
  asOf: string,
  options: BuildHolderSnapshotOptions = {},
): HolderSnapshot {
  const limit = Math.max(1, Math.floor(options.limit ?? HOLDER_LIMIT));

  const positive = rows.filter(
    (row): row is BoundWalletBalanceRow & { tokenAmount: number } =>
      row.tokenAmount !== null && row.tokenAmount > 0,
  );
  const sorted = [...positive].sort(
    (a, b) => b.tokenAmount - a.tokenAmount || a.address.localeCompare(b.address),
  );

  const entries: HolderRankSnapshotEntry[] = sorted
    .slice(0, limit)
    .map((row, index) => ({
      rank: index + 1,
      address: row.address,
      username: row.username,
      tokenAmount: row.tokenAmount,
    }));

  let totalTokenAmount = 0;
  for (const row of positive) totalTokenAmount += row.tokenAmount;

  let balancesUpdatedAt: string | null = null;
  let updatedMs = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (!row.fetchedAt) continue;
    const ms = Date.parse(row.fetchedAt);
    if (Number.isFinite(ms) && ms > updatedMs) {
      updatedMs = ms;
      balancesUpdatedAt = new Date(ms).toISOString();
    }
  }

  return {
    asOf,
    limit,
    boundWalletCount: rows.length,
    holderCount: positive.length,
    totalTokenAmount,
    balancesUpdatedAt,
    entries,
  };
}

/**
 * Converts a stored token-denominated holder snapshot into the public board
 * using the current $V2EX and SOL prices. Ranking stays fixed at the 08:00
 * settlement while USD / SOL values follow the market.
 */
export function scaleHolderSnapshot(
  snapshot: HolderSnapshot,
  priceUsd: number,
  priceSol: number | null,
): HolderLeaderboard {
  const safePriceUsd = Number.isFinite(priceUsd) && priceUsd > 0 ? priceUsd : 0;
  const safePriceSol =
    priceSol !== null && Number.isFinite(priceSol) && priceSol > 0 ? priceSol : null;

  const entries: HolderRankEntry[] = snapshot.entries.map((entry) => ({
    rank: entry.rank,
    address: entry.address,
    username: entry.username,
    tokenAmount: entry.tokenAmount,
    valueUsd: entry.tokenAmount * safePriceUsd,
    valueSol: safePriceSol === null ? null : entry.tokenAmount * safePriceSol,
  }));

  return {
    limit: snapshot.limit,
    asOf: snapshot.asOf,
    daily: true,
    boundWalletCount: snapshot.boundWalletCount,
    holderCount: snapshot.holderCount,
    totalTokenAmount: snapshot.totalTokenAmount,
    totalValueUsd: snapshot.totalTokenAmount * safePriceUsd,
    updatedAt: snapshot.balancesUpdatedAt,
    entries,
    source: "solana-rpc",
  };
}

// ---------------------------------------------------------------------------
// Daily 08:00 holder snapshot (D1)
// ---------------------------------------------------------------------------

const HOLDER_SNAPSHOT_CACHE = { ttlMs: HOLDER_SNAPSHOT_CACHE_TTL_MS, staleMs: 0 };

interface StoredHolderSnapshotRow {
  as_of: string;
  payload: string;
}

function parseHolderSnapshotPayload(
  raw: string,
  fallbackAsOf: string,
): HolderSnapshot | null {
  try {
    const value = JSON.parse(raw) as Partial<HolderSnapshot> | null;
    if (!value || typeof value !== "object") return null;
    if (!Array.isArray(value.entries)) return null;
    if (
      typeof value.boundWalletCount !== "number" ||
      typeof value.holderCount !== "number" ||
      typeof value.totalTokenAmount !== "number"
    ) {
      return null;
    }
    const entries: HolderRankSnapshotEntry[] = [];
    for (const item of value.entries) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Partial<HolderRankSnapshotEntry>;
      if (
        typeof entry.address !== "string" ||
        !entry.address ||
        typeof entry.username !== "string" ||
        !entry.username ||
        typeof entry.tokenAmount !== "number" ||
        !Number.isFinite(entry.tokenAmount) ||
        typeof entry.rank !== "number" ||
        !Number.isFinite(entry.rank)
      ) {
        continue;
      }
      entries.push({
        rank: entry.rank,
        address: entry.address,
        username: entry.username,
        tokenAmount: entry.tokenAmount,
      });
    }
    return {
      asOf: typeof value.asOf === "string" && value.asOf ? value.asOf : fallbackAsOf,
      limit:
        typeof value.limit === "number" && Number.isFinite(value.limit)
          ? value.limit
          : HOLDER_LIMIT,
      boundWalletCount: value.boundWalletCount,
      holderCount: value.holderCount,
      totalTokenAmount: value.totalTokenAmount,
      balancesUpdatedAt:
        typeof value.balancesUpdatedAt === "string" ? value.balancesUpdatedAt : null,
      entries,
    };
  } catch {
    return null;
  }
}

async function loadStoredHolderSnapshot(
  db: D1DatabaseLike,
  mint: string,
  boundaryIso: string,
): Promise<HolderSnapshot | null> {
  const row = await db
    .prepare("SELECT as_of, payload FROM market_holder_snapshots WHERE mint = ?1")
    .bind(mint)
    .first<StoredHolderSnapshotRow>();
  if (!row || row.as_of !== boundaryIso || typeof row.payload !== "string") return null;
  return parseHolderSnapshotPayload(row.payload, row.as_of);
}

async function saveHolderSnapshot(
  db: D1DatabaseLike,
  mint: string,
  snapshot: HolderSnapshot,
  computedAtIso: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO market_holder_snapshots (mint, as_of, computed_at, payload)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(mint) DO UPDATE SET
         as_of = excluded.as_of,
         computed_at = excluded.computed_at,
         payload = excluded.payload`,
    )
    .bind(mint, snapshot.asOf, computedAtIso, JSON.stringify(snapshot))
    .run();
}

function isHolderSnapshotReady(rows: BoundWalletBalanceRow[]): boolean {
  // Wait until every bound wallet has been checked at least once (success or
  // failure) before freezing the daily snapshot. On first deployment the
  // balance cache starts empty; settling immediately would lock an empty
  // board in place for the whole day. Once all wallets have an attempt, the
  // cron rotation keeps their cached balances fresh indefinitely.
  return rows.every(
    (row) => typeof row.attemptedAt === "string" && row.attemptedAt.length > 0,
  );
}

async function loadOrComputeHolderSnapshot(
  db: D1DatabaseLike,
  mint: string,
  asOf: string,
  nowMs: number,
): Promise<HolderSnapshot> {
  const stored = await loadStoredHolderSnapshot(db, mint, asOf);
  // A snapshot frozen before the board was widened (e.g. limit 10) cannot
  // serve the top-100 detail page, so rebuild it once from cached balances.
  if (stored && stored.limit >= HOLDER_LIMIT) return stored;

  const rows = await loadBoundWalletBalances(db);
  const snapshot = buildHolderSnapshot(rows, asOf);
  if (!isHolderSnapshotReady(rows)) return snapshot;

  try {
    await saveHolderSnapshot(db, mint, snapshot, new Date(nowMs).toISOString());
  } catch (error) {
    // A read-only/full D1 should not break the response: the board is still
    // valid for this request and the next request recomputes it.
    console.error("[market] failed to persist daily holder snapshot", error);
  }
  return snapshot;
}

/**
 * Returns the daily holder snapshot for the current 08:00 Beijing boundary,
 * computing and persisting it from the cached bound-wallet balances when
 * missing (cron settlement or the first request after the boundary).
 */
export async function ensureHolderSnapshot(
  db: D1DatabaseLike,
  mint: string,
  nowMs: number = Date.now(),
): Promise<HolderSnapshot> {
  const asOfSec = dailySnapshotBoundarySec(nowMs);
  const asOf = new Date(asOfSec * 1000).toISOString();
  const result = await cached(`holder-snapshot:${mint}:${asOf}`, HOLDER_SNAPSHOT_CACHE, () =>
    loadOrComputeHolderSnapshot(db, mint, asOf, nowMs),
  );
  return result.value;
}

/**
 * Loads (or lazily settles) the daily holder snapshot and converts it to USD
 * / SOL with the current prices. Never calls the RPC.
 */
export async function loadHolderLeaderboard(
  db: D1DatabaseLike,
  mint: string,
  priceUsd: number,
  priceSol: number | null,
  nowMs: number = Date.now(),
): Promise<HolderLeaderboard> {
  const snapshot = await ensureHolderSnapshot(db, mint, nowMs);
  return scaleHolderSnapshot(snapshot, priceUsd, priceSol);
}

// ---------------------------------------------------------------------------
// Background balance refresh (cron)
// ---------------------------------------------------------------------------

export interface HolderSyncOptions {
  nowMs?: number;
  rpcUrls?: string[];
  batchSize?: number;
  concurrency?: number;
  fetchImpl?: typeof fetch;
}

export interface HolderSyncResult {
  /** Bound wallets selected for a balance refresh this run. */
  attempted: number;
  /** Balances successfully fetched and persisted. */
  updated: number;
  /** Wallets whose fetch failed (kept stale, retried on later runs). */
  failed: number;
}

/** Pick the bound wallets that have gone longest without a balance attempt. */
export async function loadWalletsDueForBalanceCheck(
  db: D1DatabaseLike,
  limit: number,
): Promise<string[]> {
  const bounded = Math.max(1, Math.floor(limit));
  const { results } = await db
    .prepare(
      `SELECT w.wallet_address AS wallet_address
       FROM v2ex_bound_wallets w
       LEFT JOIN v2ex_wallet_holdings h ON h.wallet_address = w.wallet_address
       ORDER BY COALESCE(h.attempted_at, '') ASC, w.wallet_address ASC
       LIMIT ?1`,
    )
    .bind(bounded)
    .all<{ wallet_address: string }>();
  return (results ?? [])
    .map((row) => row?.wallet_address)
    .filter((address): address is string => typeof address === "string" && address.length > 0);
}

/** Persist a successful balance fetch. */
export async function saveWalletBalance(
  db: D1DatabaseLike,
  walletAddress: string,
  tokenAmount: number,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO v2ex_wallet_holdings
         (wallet_address, token_amount, fetched_at, attempted_at, updated_at)
       VALUES (?1, ?2, ?3, ?3, ?3)
       ON CONFLICT(wallet_address) DO UPDATE SET
         token_amount = excluded.token_amount,
         fetched_at = excluded.fetched_at,
         attempted_at = excluded.attempted_at,
         updated_at = excluded.updated_at`,
    )
    .bind(walletAddress, tokenAmount, nowIso)
    .run();
}

/**
 * Record a failed attempt without discarding the last known balance, so a
 * transient RPC failure neither blanks the board nor keeps the wallet stuck
 * at the head of the rotation.
 */
export async function markWalletBalanceAttemptFailed(
  db: D1DatabaseLike,
  walletAddress: string,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO v2ex_wallet_holdings
         (wallet_address, token_amount, fetched_at, attempted_at, updated_at)
       VALUES (?1, NULL, NULL, ?2, ?2)
       ON CONFLICT(wallet_address) DO UPDATE SET
         attempted_at = excluded.attempted_at,
         updated_at = excluded.updated_at`,
    )
    .bind(walletAddress, nowIso)
    .run();
}

/** Drop cached balances for wallets that are no longer bound to a V2EX user. */
export async function pruneOrphanHoldings(db: D1DatabaseLike): Promise<void> {
  await db
    .prepare(
      `DELETE FROM v2ex_wallet_holdings
       WHERE wallet_address NOT IN (SELECT wallet_address FROM v2ex_bound_wallets)`,
    )
    .run();
}

/**
 * One bounded refresh step: prune orphan balances, select up to `batchSize`
 * bound wallets that have gone longest without an attempt, fetch each
 * wallet's $V2EX balance with bounded concurrency and persist the result.
 * Per-wallet failures are counted, not thrown, so one bad wallet never blocks
 * the rest of the batch.
 */
export async function syncBoundWalletBalances(
  db: D1DatabaseLike,
  mint: string,
  options: HolderSyncOptions = {},
): Promise<HolderSyncResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await pruneOrphanHoldings(db);

  const batchSize = Math.max(1, Math.floor(options.batchSize ?? DEFAULT_HOLDER_BATCH_SIZE));
  const wallets = await loadWalletsDueForBalanceCheck(db, batchSize);
  if (wallets.length === 0) return { attempted: 0, updated: 0, failed: 0 };

  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? HOLDER_RPC_CONCURRENCY, wallets.length),
  );
  let cursor = 0;
  let updated = 0;
  let failed = 0;

  const worker = async (): Promise<void> => {
    while (cursor < wallets.length) {
      const wallet = wallets[cursor];
      cursor += 1;
      if (!wallet) continue;
      try {
        const amount = await fetchV2exTokenBalance(wallet, mint, {
          rpcUrls: options.rpcUrls,
          fetchImpl: options.fetchImpl,
        });
        await saveWalletBalance(db, wallet, amount, nowIso);
        updated += 1;
      } catch (error) {
        failed += 1;
        try {
          await markWalletBalanceAttemptFailed(db, wallet, nowIso);
        } catch (dbError) {
          console.error("[market] failed to record holder balance attempt", dbError);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { attempted: wallets.length, updated, failed };
}
