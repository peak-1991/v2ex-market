import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import type { ParsedPoolScan } from "./solana-rpc";

export interface ScannedPoolTrade {
  signature: string;
  blockTime: number;
  wallet: string;
  side: "buy" | "sell";
  baseAmount: number;
  quoteAmountSol: number;
}

interface SignatureRow {
  signature: string;
}

interface TradeRow {
  signature: string;
  block_time: number;
  wallet_address: string;
  side: string;
  base_amount: number;
  quote_amount_sol: number;
}

/** Signatures already checked by the RPC sync inside the time window. */
export async function loadScannedSignatures(
  db: D1DatabaseLike,
  pool: string,
  sinceSec: number,
): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT signature FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND block_time >= ?2`,
    )
    .bind(pool, sinceSec)
    .all<SignatureRow>();
  return new Set((results ?? []).map((row) => row.signature).filter(Boolean));
}

/**
 * Confirmed pool trades inside the time window, newest first. `untilSec`
 * bounds the window above (inclusive) for daily snapshots cut at 08:00.
 */
export async function loadPoolTrades(
  db: D1DatabaseLike,
  pool: string,
  sinceSec: number,
  untilSec?: number,
): Promise<ScannedPoolTrade[]> {
  const hasUntil = typeof untilSec === "number" && Number.isFinite(untilSec);
  const query = hasUntil
    ? `SELECT signature, block_time, wallet_address, side, base_amount, quote_amount_sol
       FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND is_trade = 1 AND block_time >= ?2 AND block_time <= ?3
       ORDER BY block_time DESC`
    : `SELECT signature, block_time, wallet_address, side, base_amount, quote_amount_sol
       FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND is_trade = 1 AND block_time >= ?2
       ORDER BY block_time DESC`;
  const { results } = await db
    .prepare(query)
    .bind(...(hasUntil ? [pool, sinceSec, untilSec] : [pool, sinceSec]))
    .all<TradeRow>();

  const trades: ScannedPoolTrade[] = [];
  for (const row of results ?? []) {
    const side = row.side === "buy" || row.side === "sell" ? row.side : null;
    const blockTime = Number(row.block_time);
    const baseAmount = Number(row.base_amount);
    const quoteAmountSol = Number(row.quote_amount_sol);
    if (!row.signature || !row.wallet_address || !side) continue;
    if (!Number.isFinite(blockTime) || !Number.isFinite(baseAmount) || !Number.isFinite(quoteAmountSol)) {
      continue;
    }
    trades.push({
      signature: row.signature,
      blockTime,
      wallet: row.wallet_address,
      side,
      baseAmount,
      quoteAmountSol,
    });
  }
  return trades;
}

const INSERT_CHUNK_ROWS = 10;
const DAY_SECONDS = 86_400;

function utcDayStart(blockTimeSec: number): number {
  return Math.floor(blockTimeSec / DAY_SECONDS) * DAY_SECONDS;
}

function tradeDays(scans: ParsedPoolScan[]): number[] {
  const days = new Set<number>();
  for (const scan of scans) {
    const blockTime = scan.trade?.blockTime;
    if (typeof blockTime === "number" && Number.isFinite(blockTime) && blockTime > 0) {
      days.add(utcDayStart(blockTime));
    }
  }
  return [...days];
}

/**
 * Rebuilds one UTC day of wallet aggregates from the raw trade table. The
 * operation is idempotent (`DELETE` + `INSERT ... SELECT`), so concurrent
 * isolates syncing the same day converge on the same totals.
 */
export async function rebuildDailyStatsForDay(
  db: D1DatabaseLike,
  pool: string,
  dayStartSec: number,
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM market_leaderboard_daily_stats
       WHERE pool_address = ?1 AND day_start = ?2`,
    )
    .bind(pool, dayStartSec)
    .run();
  await db
    .prepare(
      `INSERT INTO market_leaderboard_daily_stats
         (pool_address, day_start, wallet_address, buy_volume_sol, sell_volume_sol,
          buy_count, sell_count, first_trade_at, last_trade_at)
       SELECT
         ?1, ?2, wallet_address,
         SUM(CASE WHEN side = 'buy' THEN quote_amount_sol ELSE 0 END),
         SUM(CASE WHEN side = 'sell' THEN quote_amount_sol ELSE 0 END),
         SUM(CASE WHEN side = 'buy' THEN 1 ELSE 0 END),
         SUM(CASE WHEN side = 'sell' THEN 1 ELSE 0 END),
         MIN(block_time),
         MAX(block_time)
       FROM market_pool_trade_scans
       WHERE pool_address = ?1
         AND is_trade = 1
         AND block_time >= ?2
         AND block_time < ?3
         AND wallet_address IS NOT NULL
         AND wallet_address != ''
         AND side IN ('buy', 'sell')
       GROUP BY wallet_address`,
    )
    .bind(pool, dayStartSec, dayStartSec + DAY_SECONDS)
    .run();
}

/**
 * Persist scanned signatures (trades and non-trade markers). Uses multi-row
 * `INSERT OR IGNORE` chunks (10 rows * 9 bound params = 90, under D1's 100
 * bound-parameter limit) so each sync is a single round-trip per chunk.
 * After inserting, only the UTC day(s) touched by this batch are rolled into
 * the daily wallet aggregates — long-range boards never read raw history.
 */
export async function insertTradeScans(
  db: D1DatabaseLike,
  pool: string,
  scans: ParsedPoolScan[],
  nowIso: string,
): Promise<number> {
  let inserted = 0;
  for (let offset = 0; offset < scans.length; offset += INSERT_CHUNK_ROWS) {
    const chunk = scans.slice(offset, offset + INSERT_CHUNK_ROWS);
    const params: unknown[] = [];
    const values: string[] = [];
    for (const scan of chunk) {
      const trade = scan.trade;
      const base = params.length;
      values.push(
        `(?${base + 1}, ?${base + 2}, ?${base + 3}, ?${base + 4}, ?${base + 5}, ?${base + 6}, ?${base + 7}, ?${base + 8}, ?${base + 9})`,
      );
      params.push(
        pool,
        scan.signature,
        scan.blockTime ?? trade?.blockTime ?? 0,
        trade ? 1 : 0,
        trade?.wallet ?? null,
        trade?.side ?? null,
        trade?.baseAmount ?? null,
        trade?.quoteAmountSol ?? null,
        nowIso,
      );
    }
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO market_pool_trade_scans
           (pool_address, signature, block_time, is_trade, wallet_address, side, base_amount, quote_amount_sol, scanned_at)
         VALUES ${values.join(", ")}`,
      )
      .bind(...params)
      .run();
    inserted += result.meta?.changes ?? 0;
  }

  if (inserted > 0) {
    for (const dayStart of tradeDays(scans)) {
      await rebuildDailyStatsForDay(db, pool, dayStart);
    }
  }
  return inserted;
}

export interface DailyWalletTotals {
  address: string;
  buyVolumeSol: number;
  sellVolumeSol: number;
  buyCount: number;
  sellCount: number;
  firstTradeAt: number;
  lastTradeAt: number;
}

interface DailyStatsRow {
  wallet_address: string;
  buy_volume_sol: number;
  sell_volume_sol: number;
  buy_count: number;
  sell_count: number;
  first_trade_at: number;
  last_trade_at: number;
}

/**
 * Sums the pre-aggregated daily wallet rows across UTC days
 * `[fromDayStartSec, toDayStartExclusiveSec)`. This is the only input for
 * daily leaderboard snapshots, so multi-day windows never scan raw trades.
 */
export async function loadDailyWindowTotals(
  db: D1DatabaseLike,
  pool: string,
  fromDayStartSec: number,
  toDayStartExclusiveSec: number,
): Promise<DailyWalletTotals[]> {
  const { results } = await db
    .prepare(
      `SELECT
         wallet_address,
         SUM(buy_volume_sol) AS buy_volume_sol,
         SUM(sell_volume_sol) AS sell_volume_sol,
         SUM(buy_count) AS buy_count,
         SUM(sell_count) AS sell_count,
         MIN(first_trade_at) AS first_trade_at,
         MAX(last_trade_at) AS last_trade_at
       FROM market_leaderboard_daily_stats
       WHERE pool_address = ?1 AND day_start >= ?2 AND day_start < ?3
       GROUP BY wallet_address`,
    )
    .bind(pool, fromDayStartSec, toDayStartExclusiveSec)
    .all<DailyStatsRow>();

  const totals: DailyWalletTotals[] = [];
  for (const row of results ?? []) {
    const buyVolumeSol = Number(row.buy_volume_sol);
    const sellVolumeSol = Number(row.sell_volume_sol);
    const buyCount = Number(row.buy_count);
    const sellCount = Number(row.sell_count);
    const firstTradeAt = Number(row.first_trade_at);
    const lastTradeAt = Number(row.last_trade_at);
    if (!row.wallet_address) continue;
    if (
      !Number.isFinite(buyVolumeSol) ||
      !Number.isFinite(sellVolumeSol) ||
      !Number.isFinite(buyCount) ||
      !Number.isFinite(sellCount) ||
      !Number.isFinite(firstTradeAt) ||
      !Number.isFinite(lastTradeAt)
    ) {
      continue;
    }
    totals.push({
      address: row.wallet_address,
      buyVolumeSol,
      sellVolumeSol,
      buyCount,
      sellCount,
      firstTradeAt,
      lastTradeAt,
    });
  }
  return totals;
}

export interface PruneTradeScansOptions {
  /** Non-trade scan markers older than this (unix seconds) are dropped. */
  scanBeforeSec: number;
  /** Trade rows and daily aggregates older than this (unix seconds) are dropped. */
  tradeBeforeSec: number;
}

/**
 * Drop rows that are no longer needed. Non-trade markers guard the live 24h
 * sync window; raw trades and daily wallet aggregates only need to cover the
 * 30-day snapshot window (31 days with one day of buffer).
 */
export async function pruneTradeScans(
  db: D1DatabaseLike,
  pool: string,
  options: PruneTradeScansOptions,
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND is_trade = 0 AND block_time < ?2`,
    )
    .bind(pool, options.scanBeforeSec)
    .run();
  await db
    .prepare(
      `DELETE FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND is_trade = 1 AND block_time < ?2`,
    )
    .bind(pool, options.tradeBeforeSec)
    .run();
  await db
    .prepare(
      `DELETE FROM market_leaderboard_daily_stats
       WHERE pool_address = ?1 AND day_start < ?2`,
    )
    .bind(pool, options.tradeBeforeSec)
    .run();
  // Belt and suspenders: only the three supported windows may remain in D1.
  await db
    .prepare(
      `DELETE FROM market_leaderboard_snapshots
       WHERE pool_address = ?1 AND range_key NOT IN ('24h', '7d', '30d')`,
    )
    .bind(pool)
    .run();
}

/** Earliest retained block time for the pool (any row type), or null. */
export async function loadScanHistoryStart(
  db: D1DatabaseLike,
  pool: string,
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT MIN(block_time) AS min_block_time FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND block_time > 0`,
    )
    .bind(pool)
    .first<{ min_block_time: number | null }>();
  const value = Number(row?.min_block_time);
  return Number.isFinite(value) && value > 0 ? value : null;
}

interface LeaderboardSnapshotRow {
  range_key: string;
  payload: string;
}

/** Stored daily snapshot payloads for one 08:00 boundary, keyed by range. */
export async function loadLeaderboardSnapshots(
  db: D1DatabaseLike,
  pool: string,
  asOf: string,
): Promise<Map<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT range_key, payload FROM market_leaderboard_snapshots
       WHERE pool_address = ?1 AND as_of = ?2`,
    )
    .bind(pool, asOf)
    .all<LeaderboardSnapshotRow>();
  const out = new Map<string, string>();
  for (const row of results ?? []) {
    if (row.range_key && typeof row.payload === "string") {
      out.set(row.range_key, row.payload);
    }
  }
  return out;
}

export interface LeaderboardSnapshotWrite {
  rangeKey: string;
  asOf: string;
  computedAt: string;
  payload: string;
}

export async function upsertLeaderboardSnapshots(
  db: D1DatabaseLike,
  pool: string,
  rows: LeaderboardSnapshotWrite[],
): Promise<void> {
  for (const row of rows) {
    await db
      .prepare(
        `INSERT INTO market_leaderboard_snapshots
           (pool_address, range_key, as_of, computed_at, payload)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(pool_address, range_key) DO UPDATE SET
           as_of = excluded.as_of,
           computed_at = excluded.computed_at,
           payload = excluded.payload`,
      )
      .bind(pool, row.rangeKey, row.asOf, row.computedAt, row.payload)
      .run();
  }
}
