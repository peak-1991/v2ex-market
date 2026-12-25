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

/**
 * Persist scanned signatures (trades and non-trade markers). Uses multi-row
 * `INSERT OR IGNORE` chunks (10 rows * 9 bound params = 90, under D1's 100
 * bound-parameter limit) so each sync is a single round-trip per chunk.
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
  return inserted;
}

export interface PruneTradeScansOptions {
  /** Non-trade scan markers older than this (unix seconds) are dropped. */
  scanBeforeSec: number;
  /** Trade rows older than this (unix seconds) are dropped. */
  tradeBeforeSec: number;
}

/**
 * Drop scanned rows that are no longer needed. Non-trade markers only guard
 * the live 24h sync window, while trade rows feed the daily long-range
 * snapshots (up to 365 days) and are kept much longer.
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
