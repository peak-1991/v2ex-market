import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { syncPoolTrades, type ChainSyncResult } from "./chain-leaderboard";
import { getRuntimeConfig, type EnvSource } from "./config";
import { shortError } from "./http";

export interface ScheduledChainSyncOptions {
  nowMs?: number;
  rpcUrls?: string[];
  maxTransactions?: number;
  fetchImpl?: typeof fetch;
  /** Cloudflare Workers env (cron handler); defaults to `process.env` in Next. */
  env?: EnvSource;
}

/**
 * Runs one incrementally bounded chain sync step. Called by the Cloudflare
 * cron scheduled handler (not by user requests), so each run processes at most
 * one signature page plus `SOLANA_RPC_BATCH_SIZE` new transactions. Errors are
 * logged and swallowed so one failed run never stops the cron schedule.
 */
export async function runScheduledChainSync(
  db: D1DatabaseLike,
  options: ScheduledChainSyncOptions = {},
): Promise<ChainSyncResult | null> {
  const cfg = getRuntimeConfig(options.env);
  try {
    return await syncPoolTrades(db, cfg.pool, cfg.mint, {
      ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
      rpcUrls: options.rpcUrls ?? cfg.rpcUrls,
      maxTransactions: options.maxTransactions ?? cfg.rpcBatchSize,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  } catch (error) {
    console.error("[market] background chain sync failed", shortError(error));
    return null;
  }
}
