import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import {
  LEADERBOARD_WINDOW_SECONDS,
  RPC_SCAN_RETENTION_BUFFER_SECONDS,
  RPC_SIGNATURE_FETCH_LIMIT,
  TRADE_RETENTION_SECONDS,
} from "./config";
import type { RawTrade } from "./geckoterminal";
import { ProviderError, shortError } from "./http";
import { buildLeaderboard } from "./leaderboard";
import { fetchPoolSignatures, fetchPoolTransactions } from "./solana-rpc";
import {
  insertTradeScans,
  loadPoolTrades,
  loadScannedSignatures,
  pruneTradeScans,
  type ScannedPoolTrade,
} from "./trade-store";
import type { Leaderboard, LeaderboardRangeKey } from "./types";

export interface ChainSyncOptions {
  nowMs?: number;
  rpcUrls?: string[];
  maxTransactions?: number;
  concurrency?: number;
  fetchImpl?: typeof fetch;
}

export interface ChainSyncResult {
  /** Successful, non-failed signatures inside the 24h window. */
  signaturesInWindow: number;
  /** Signatures checked and persisted during this run. */
  scannedThisRun: number;
  /** Transactions whose details could not be fetched this run. */
  failedThisRun: number;
  /** In-window signatures still waiting to be checked (backfill / failures). */
  remaining: number;
  /** True when the signature list hit the RPC limit, so older trades may be missing. */
  truncated: boolean;
}

/**
 * One incremental sync step: list recent pool signatures, diff against D1,
 * fetch details for up to `maxTransactions` unseen signatures, persist the
 * parsed results and prune rows that left the window.
 */
export async function syncPoolTrades(
  db: D1DatabaseLike,
  pool: string,
  mint: string,
  options: ChainSyncOptions = {},
): Promise<ChainSyncResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const sinceSec = nowSec - LEADERBOARD_WINDOW_SECONDS;
  const rpcOptions = { rpcUrls: options.rpcUrls, fetchImpl: options.fetchImpl };

  // Prune before talking to the RPC so stale raw trades / daily aggregates are
  // cleaned up even when every RPC node is failing.
  await pruneTradeScans(db, pool, {
    scanBeforeSec: sinceSec - RPC_SCAN_RETENTION_BUFFER_SECONDS,
    tradeBeforeSec: nowSec - TRADE_RETENTION_SECONDS,
  });

  const signatures = await fetchPoolSignatures(pool, {
    ...rpcOptions,
    limit: RPC_SIGNATURE_FETCH_LIMIT,
  });
  const inWindow = signatures.filter(
    (entry) =>
      !entry.failed && entry.blockTime !== null && entry.blockTime >= sinceSec,
  );
  const scanned = await loadScannedSignatures(db, pool, sinceSec);
  const candidates = inWindow.filter((entry) => !scanned.has(entry.signature));

  const maxTransactions = Math.max(1, Math.floor(options.maxTransactions ?? 25));
  const batch = candidates.slice(0, maxTransactions);

  let scannedThisRun = 0;
  let failedThisRun = 0;
  if (batch.length > 0) {
    const result = await fetchPoolTransactions(batch, pool, mint, {
      ...rpcOptions,
      concurrency: options.concurrency,
    });
    failedThisRun = result.failures.length;
    scannedThisRun = result.scans.length;
    if (result.scans.length === 0 && result.failures.length > 0) {
      throw new ProviderError(
        "solana-rpc",
        `Solana RPC：${result.failures[0]?.error ?? "交易详情获取失败"}`,
      );
    }
    if (result.scans.length > 0) {
      await insertTradeScans(db, pool, result.scans, new Date(nowMs).toISOString());
    }
  }

  return {
    signaturesInWindow: inWindow.length,
    scannedThisRun,
    failedThisRun,
    remaining: candidates.length - scannedThisRun,
    truncated: signatures.length >= RPC_SIGNATURE_FETCH_LIMIT,
  };
}

export interface ChainTradesResult {
  trades: ScannedPoolTrade[];
  remaining: number;
  truncated: boolean;
  /** Non-null when the RPC sync failed but cached D1 trades are still served. */
  syncError: string | null;
}

/**
 * Syncs the chain trades then reads the 24h window from D1. If the RPC sync
 * fails but D1 already holds cached trades, those are returned with
 * `syncError`; with no cached trades the error is thrown so the service can
 * fall back to GeckoTerminal.
 */
export async function loadChainTrades(
  db: D1DatabaseLike,
  pool: string,
  mint: string,
  options: ChainSyncOptions = {},
): Promise<ChainTradesResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  let syncError: string | null = null;
  let remaining = 0;
  let truncated = false;

  try {
    const sync = await syncPoolTrades(db, pool, mint, options);
    remaining = sync.remaining;
    truncated = sync.truncated;
  } catch (error) {
    syncError = shortError(error);
  }

  const trades = await loadPoolTrades(db, pool, nowSec - LEADERBOARD_WINDOW_SECONDS);
  if (syncError && trades.length === 0) {
    throw new ProviderError("solana-rpc", `Solana RPC：${syncError}`);
  }
  return { trades, remaining, truncated, syncError };
}

export interface ChainLeaderboardOptions {
  truncated?: boolean;
  windowKey?: LeaderboardRangeKey;
  windowSeconds?: number;
  windowLabel?: string;
  asOf?: string | null;
  daily?: boolean;
  complete?: boolean;
}

/**
 * Converts on-chain SOL quote volumes to USD with the current SOL/USD price
 * and aggregates the three boards. A single price multiplier preserves the
 * ordering exactly (every trade is SOL-denominated); absolute USD values are
 * an approximation of the price at execution time. Passing `solPriceUsd = 1`
 * yields SOL-denominated boards, which is how daily snapshots are stored.
 */
export function buildChainLeaderboard(
  trades: ScannedPoolTrade[],
  solPriceUsd: number,
  options: ChainLeaderboardOptions = {},
): Leaderboard {
  const raw: RawTrade[] = trades.map((trade) => ({
    address: trade.wallet,
    kind: trade.side,
    volumeUsd: trade.quoteAmountSol * solPriceUsd,
    timestamp: new Date(trade.blockTime * 1000).toISOString(),
    txHash: trade.signature,
  }));
  const board = buildLeaderboard(raw, {
    source: "solana-rpc",
    tradeCap: Number.POSITIVE_INFINITY,
    windowKey: options.windowKey,
    windowSeconds: options.windowSeconds,
    windowLabel: options.windowLabel,
    asOf: options.asOf,
    daily: options.daily,
    complete: options.complete,
  });
  return { ...board, truncated: Boolean(options.truncated) };
}
