import {
  runCrawlBatch,
  type CrawlResult,
} from "../v2ex-wallets/crawler";
import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import type { ChainSyncResult } from "./chain-leaderboard";
import { runScheduledChainSync } from "./chain-sync";
import { getRuntimeConfig, type EnvSource } from "./config";
import { shortError } from "./http";
import {
  ensureDailySnapshots,
  type DailySnapshotsBundle,
} from "./leaderboard-snapshots";

export interface ScheduledEnv extends EnvSource {
  DB?: D1DatabaseLike;
}

export interface ScheduledMarketJobOptions {
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ScheduledMarketJobResult {
  sync: ChainSyncResult | null;
  snapshots: DailySnapshotsBundle | null;
  crawl: CrawlResult | null;
}

function stringEnv(env: EnvSource): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/**
 * Cloudflare Workers cron entry point (see `src/worker.ts` and `wrangler.jsonc`
 * `triggers.crons`). Runs every 5 minutes without any visitor traffic:
 *   1. one bounded incremental chain sync into D1 (also prunes stale rows);
 *   2. settle the current 08:00 Beijing daily snapshots from the accumulated
 *      daily wallet aggregates so the boards exist at the boundary even if
 *      nobody opens the page;
 *   3. run one slow V2EX crawl batch (its own D1 slot claim keeps the 3-minute
 *      interval), so wallet -> username mappings keep updating too.
 * Errors in each step are logged and swallowed; the next cron run retries.
 */
export async function runScheduledMarketJob(
  env: ScheduledEnv,
  options: ScheduledMarketJobOptions = {},
): Promise<ScheduledMarketJobResult> {
  const db = env.DB;
  if (!db) return { sync: null, snapshots: null, crawl: null };
  const cfg = getRuntimeConfig(env);
  if (cfg.mock) return { sync: null, snapshots: null, crawl: null };
  const nowMs = options.nowMs ?? Date.now();

  const sync = await runScheduledChainSync(db, {
    env,
    nowMs,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  let snapshots: DailySnapshotsBundle | null = null;
  try {
    snapshots = await ensureDailySnapshots(db, cfg.pool, nowMs);
  } catch (error) {
    console.error("[market] scheduled daily snapshot settlement failed", shortError(error));
  }

  let crawl: CrawlResult | null = null;
  try {
    crawl = await runCrawlBatch(db, { env: stringEnv(env), nowMs });
  } catch (error) {
    console.error("[market] scheduled V2EX crawl failed", shortError(error));
  }

  return { sync, snapshots, crawl };
}
