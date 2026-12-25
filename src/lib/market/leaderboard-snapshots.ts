import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { cached } from "./cache";
import {
  LEADERBOARD_RANGES,
  LEADERBOARD_SNAPSHOT_CACHE_TTL_MS,
  dailySnapshotBoundarySec,
  type LeaderboardRangeConfig,
} from "./config";
import { buildLeaderboardFromTotals } from "./leaderboard";
import {
  loadDailyWindowTotals,
  loadLeaderboardSnapshots,
  loadScanHistoryStart,
  upsertLeaderboardSnapshots,
  type DailyWalletTotals,
} from "./trade-store";
import type {
  Leaderboard,
  LeaderboardRangeKey,
  TraderRankEntry,
} from "./types";

/**
 * Daily leaderboards (24h / 7d / 30d).
 *
 * The free upstreams cannot be polled per visitor without hitting 429s and
 * public Solana RPCs do not expose long histories cheaply, so all windows are
 * settled once a day at 08:00 Beijing time (= 00:00 UTC) from the daily
 * per-wallet aggregates in `market_leaderboard_daily_stats`:
 *   1. The cron chain sync rolls only the UTC day(s) touched by each new batch
 *      into daily wallet aggregates; raw history for the whole window is never
 *      loaded at once.
 *   2. On the 08:00 boundary (cron settlement, or the first request after it)
 *      each window sums its UTC day buckets (`[boundary - range, boundary)`),
 *      stores the boards in `market_leaderboard_snapshots` (SOL-denominated)
 *      and reuses them for the rest of the day.
 *   3. Requests read the stored snapshot for the current boundary; USD values
 *      are scaled with the current SOL price so totals follow the market
 *      without changing the ranking (every trade is SOL-denominated).
 *   4. If stored snapshots are missing (e.g. first request of the day in a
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
 * Builds one SOL-denominated daily snapshot from pre-aggregated daily wallet
 * totals. Only UTC day buckets inside `[boundary - range, boundary)` are
 * loaded, so statistics stay fixed at the 08:00 settlement even though new
 * trades keep arriving in D1.
 */
export function buildDailySnapshot(
  totals: DailyWalletTotals[],
  range: LeaderboardRangeConfig,
  asOfSec: number,
  historyFromSec: number | null,
): Leaderboard {
  const windowStartSec = asOfSec - range.seconds;
  return buildLeaderboardFromTotals(
    totals.map((wallet) => ({
      address: wallet.address,
      buyVolumeUsd: wallet.buyVolumeSol,
      sellVolumeUsd: wallet.sellVolumeSol,
      buyCount: wallet.buyCount,
      sellCount: wallet.sellCount,
      firstTradeMs: wallet.firstTradeAt * 1000,
      lastTradeMs: wallet.lastTradeAt * 1000,
    })),
    {
      source: "solana-rpc",
      windowKey: range.key,
      windowLabel: range.label,
      windowSeconds: range.seconds,
      asOf: new Date(asOfSec * 1000).toISOString(),
      daily: true,
      complete: historyFromSec !== null && historyFromSec <= windowStartSec,
    },
  );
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

  const historyFromSec = await loadScanHistoryStart(db, pool);
  const computedAt = new Date(nowMs).toISOString();
  const writes = [];

  for (const range of ranges) {
    if (snapshots[range.key]) continue;
    const totals = await loadDailyWindowTotals(db, pool, asOfSec - range.seconds, asOfSec);
    const board = buildDailySnapshot(totals, range, asOfSec, historyFromSec);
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
 * computing and persisting any missing ones from the daily wallet aggregates.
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
 * Loads (or lazily settles) the daily snapshot for a window and converts it
 * to USD at the current SOL price. Returns null for unknown range keys.
 */
export async function loadDailyLeaderboard(
  db: D1DatabaseLike,
  pool: string,
  rangeKey: LeaderboardRangeKey,
  solPriceUsd: number,
  nowMs: number,
): Promise<Leaderboard | null> {
  const range = LEADERBOARD_RANGES.find((item) => item.key === rangeKey);
  if (!range) return null;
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
