import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { getRuntimeConfig, type EnvSource } from "./config";
import { syncBoundWalletBalances, type HolderSyncResult } from "./holders";
import { shortError } from "./http";

export interface ScheduledHolderSyncOptions {
  nowMs?: number;
  rpcUrls?: string[];
  batchSize?: number;
  fetchImpl?: typeof fetch;
  /** Cloudflare Workers env (cron handler); defaults to `process.env` in Next. */
  env?: EnvSource;
}

/**
 * Runs one bounded refresh of bound-wallet $V2EX balances. Called by the
 * Cloudflare cron scheduled handler (not by user requests), mirroring the
 * chain sync: each tick refreshes at most `SOLANA_HOLDER_BATCH_SIZE` of the
 * stalest bound wallets. Errors are logged and swallowed so one failed run
 * never stops the cron schedule.
 */
export async function runScheduledHolderSync(
  db: D1DatabaseLike,
  options: ScheduledHolderSyncOptions = {},
): Promise<HolderSyncResult | null> {
  const cfg = getRuntimeConfig(options.env);
  try {
    return await syncBoundWalletBalances(db, cfg.mint, {
      ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
      rpcUrls: options.rpcUrls ?? cfg.rpcUrls,
      batchSize: options.batchSize ?? cfg.holderBatchSize,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  } catch (error) {
    console.error("[market] background holder balance sync failed", shortError(error));
    return null;
  }
}
