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

/** Confirmed pool trades inside the time window, newest first. */
export async function loadPoolTrades(
  db: D1DatabaseLike,
  pool: string,
  sinceSec: number,
): Promise<ScannedPoolTrade[]> {
  const { results } = await db
    .prepare(
      `SELECT signature, block_time, wallet_address, side, base_amount, quote_amount_sol
       FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND is_trade = 1 AND block_time >= ?2
       ORDER BY block_time DESC`,
    )
    .bind(pool, sinceSec)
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

/** Drop scanned rows that have left the 24h window (plus a small buffer). */
export async function pruneTradeScans(
  db: D1DatabaseLike,
  pool: string,
  beforeSec: number,
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM market_pool_trade_scans
       WHERE pool_address = ?1 AND block_time < ?2`,
    )
    .bind(pool, beforeSec)
    .run();
}
