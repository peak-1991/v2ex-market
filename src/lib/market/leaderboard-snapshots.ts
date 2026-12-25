import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { cached } from "./cache";
import { buildChainLeaderboard } from "./chain-leaderboard";
import {
  LEADERBOARD_RANGES,
  LEADERBOARD_SNAPSHOT_CACHE_TTL_MS,
  dailySnapshotBoundarySec,
  type LeaderboardRangeConfig,
} from "./config";
import {
  loadLeaderboardSnapshots,
  loadPoolTrades,
  loadScanHistoryStart,
  upsertLeaderboardSnapshots,
  type ScannedPoolTrade,
} from "./trade-store";
import type {
  Leaderboard,
  LeaderboardRangeKey,
  TraderRankEntry,
} from "./types";

/**
 * Daily long-range leaderboards (7d / 30d / 180d / 365d).
 *
 * The free upstreams cannot be polled daily per visitor without hitting 429s
 * and the public Solana RPC does not expose years of transaction history, so
 * longer windows are settled once a day at 08:00 Beijing time (= 00:00 UTC)
 * from the trades already incrementally synced into D1:
 *   1. On the first request after the 08:00 boundary, aggregate every daily
 *      window from D1 trades with `block_time <= boundary`, store the four
 *      boards in `market_leaderboard_snapshots` (SOL-denominated) and reuse
 *      them for the rest of the day.
 *   2. Requests read the stored snapshot for the current boundary; USD values
 *      are scaled with the current SOL price so totals follow the market
 *      without changing the ranking (every trade is SOL-denominated).
 *   3. If stored snapshots are missing (e.g. first request of the day in a
 *      fresh isolate) they are computed lazily and persisted; concurrent
 *      requests share the computation via `cached()`.
 */

const DAILY_SNAPSHOT_CACHE = {
  ttlMs: LEADERBOARD_SNAPSHOT_CACHE_TTL_MS,
  staleMs: 0,
};

export interface DailySnapshotsBundle {
  /** Boundary the snapshots are cut at (ISO 8601, 08:00 Beijing time). */
  asOf: string;
  asOfSec: number;
  /** SOL-denominated boards keyed by range (scale with the SOL price for USD). */
  snapshots: Partial<Record<LeaderboardRangeKey, Leaderboard>>;
}

function parseSnapshotPayload(raw: string): Leaderboard | null {
  try {
    const value = JSON.parse(raw) as Partial<Leaderboard> | null;
    if (!value || typeof value !== "object") return null;
    if (!Array.isArray(value.byVolume) || !Array.isArray(value.byBuy) || !Array.isArray(value.bySell)) {
      return null;
    }
    if (typeof value.tradeCount !== "number" || typeof value.walletCount !== "number") return null;
    return value as Leaderboard;
  } catch {
    return null;
  }
}

/**
 * Builds one SOL-denominated daily snapshot from D1 trades. Only trades with
 * `windowStart <= blockTime <= boundary` are counted, so the statistics stay
 * fixed at the 08:00 settlement even though new trades keep arriving in D1.
 */
export function buildDailySnapshot(
  trades: ScannedPoolTrade[],
  range: LeaderboardRangeConfig,
  asOfSec: number,
  historyFromSec: number | null,
): Leaderboard {
  const windowStartSec = asOfSec - range.seconds;
  const inWindow = trades.filter(
    (trade) => trade.blockTime >= windowStartSec && trade.blockTime <= asOfSec,
  );
  return buildChainLeaderboard(inWindow, 1, {
    windowKey: range.key,
    windowLabel: range.label,
    windowSeconds: range.seconds,
    asOf: new Date(asOfSec * 1000).toISOString(),
    daily: true,
    complete: historyFromSec !== null && historyFromSec <= windowStartSec,
  });
}

function dailyRanges(): LeaderboardRangeConfig[] {
  return LEADERBOARD_RANGES.filter((range) => range.daily);
}

async function loadOrComputeDailySnapshots(
  db: D1DatabaseLike,
  pool: string,
  asOfSec: number,
  asOfIso: string,
  nowMs: number,
): Promise<DailySnapshotsBundle> {
  const ranges = dailyRanges();
  const stored = await loadLeaderboardSnapshots(db, pool, asOfIso);
  const snapshots: Partial<Record<LeaderboardRangeKey, Leaderboard>> = {};
  for (const range of ranges) {
    const raw = stored.get(range.key);
    const parsed = raw ? parseSnapshotPayload(raw) : null;
    if (parsed) snapshots[range.key] = parsed;
  }
  if (ranges.every((range) => snapshots[range.key])) {
    return { asOf: asOfIso, asOfSec, snapshots };
  }

  const longestSeconds = ranges.reduce((max, range) => Math.max(max, range.seconds), 0);
  const trades = await loadPoolTrades(db, pool, asOfSec - longestSeconds, asOfSec);
  const historyFromSec = await loadScanHistoryStart(db, pool);
  const computedAt = new Date(nowMs).toISOString();
  const writes = [];

  for (const range of ranges) {
    if (snapshots[range.key]) continue;
    const board = buildDailySnapshot(trades, range, asOfSec, historyFromSec);
    snapshots[range.key] = board;
    writes.push({
      rangeKey: range.key,
      asOf: asOfIso,
      computedAt,
      payload: JSON.stringify(board),
    });
  }

  if (writes.length > 0) {
    try {
      await upsertLeaderboardSnapshots(db, pool, writes);
    } catch (error) {
      // A read-only/full D1 should not break the response: the board is
      // still valid for this request and the next request recomputes it.
      console.error("[market] failed to persist daily leaderboard snapshots", error);
    }
  }

  return { asOf: asOfIso, asOfSec, snapshots };
}

/**
 * Returns the daily snapshots for the current 08:00 Beijing boundary,
 * computing and persisting the missing ones from D1 trade history.
 */
export async function ensureDailySnapshots(
  db: D1DatabaseLike,
  pool: string,
  nowMs: number,
): Promise<DailySnapshotsBundle> {
  const asOfSec = dailySnapshotBoundarySec(nowMs);
  const asOfIso = new Date(asOfSec * 1000).toISOString();
  const result = await cached(
    `daily-snapshots:${pool}:${asOfIso}`,
    DAILY_SNAPSHOT_CACHE,
    () => loadOrComputeDailySnapshots(db, pool, asOfSec, asOfIso, nowMs),
  );
  return result.value;
}

/** Multiplies every USD field of a SOL-denominated board by `solPriceUsd`. */
export function scaleLeaderboardUsd(board: Leaderboard, solPriceUsd: number): Leaderboard {
  const scaleEntry = (entry: TraderRankEntry): TraderRankEntry => ({
    ...entry,
    buyVolumeUsd: entry.buyVolumeUsd * solPriceUsd,
    sellVolumeUsd: entry.sellVolumeUsd * solPriceUsd,
    totalVolumeUsd: entry.totalVolumeUsd * solPriceUsd,
    netVolumeUsd: entry.netVolumeUsd * solPriceUsd,
  });
  return {
    ...board,
    totalVolumeUsd: board.totalVolumeUsd * solPriceUsd,
    totalBuyVolumeUsd: board.totalBuyVolumeUsd * solPriceUsd,
    totalSellVolumeUsd: board.totalSellVolumeUsd * solPriceUsd,
    byVolume: board.byVolume.map(scaleEntry),
    byBuy: board.byBuy.map(scaleEntry),
    bySell: board.bySell.map(scaleEntry),
  };
}

/**
 * Loads (or lazily settles) the daily snapshot for a long-range window and
 * converts it to USD at the current SOL price. Returns null for unknown or
 * live (24h) range keys.
 */
export async function loadDailyLeaderboard(
  db: D1DatabaseLike,
  pool: string,
  rangeKey: LeaderboardRangeKey,
  solPriceUsd: number,
  nowMs: number,
): Promise<Leaderboard | null> {
  const range = LEADERBOARD_RANGES.find((item) => item.key === rangeKey);
  if (!range?.daily) return null;
  const bundle = await ensureDailySnapshots(db, pool, nowMs);
  const snapshot = bundle.snapshots[range.key];
  if (!snapshot) return null;
  return {
    ...scaleLeaderboardUsd(snapshot, solPriceUsd),
    windowKey: range.key,
    windowLabel: range.label,
    windowSeconds: range.seconds,
    asOf: bundle.asOf,
    daily: true,
    source: "solana-rpc",
    truncated: false,
  };
}
