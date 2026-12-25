import { afterEach, describe, expect, it } from "vitest";
import { createTestD1 } from "../v2ex-wallets/testing";
import { clearMarketCache } from "./cache";
import {
  LEADERBOARD_RANGES,
  dailySnapshotBoundarySec,
  getLeaderboardRange,
  parseLeaderboardRange,
} from "./config";
import {
  ensureDailySnapshots,
  loadDailyLeaderboard,
} from "./leaderboard-snapshots";
import type { ParsedPoolScan } from "./solana-rpc";
import { insertTradeScans } from "./trade-store";

const POOL = "CtxHhwboVTtRf1kC4Zwfz8Zf8bNW78N2uuR3oZX5VFKb";
const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const WALLET_C = "HFdiWcFbiJvDBC3oWFwVBz8MNhc6MhAyCnQHTRUrzcCM";

const DAY = 86_400;
// 2026-12-25T00:00:00Z == 2026-12-25 08:00 北京时间.
const BOUNDARY_SEC = 1_798_156_800;
// 2026-12-25T10:00:00Z == 18:00 北京时间 (after the 08:00 boundary).
const NOW_MS = (BOUNDARY_SEC + 10 * 3600) * 1000;
const BOUNDARY_ISO = "2026-12-25T00:00:00.000Z";

function iso(sec: number): string {
  return new Date(sec * 1000).toISOString();
}

function trade(
  signature: string,
  blockTime: number,
  wallet: string,
  side: "buy" | "sell",
  quoteAmountSol: number,
): ParsedPoolScan {
  return {
    signature,
    blockTime,
    trade: {
      signature,
      blockTime,
      wallet,
      side,
      baseAmount: 100,
      quoteAmountSol,
    },
  };
}

function nonTrade(signature: string, blockTime: number): ParsedPoolScan {
  return { signature, blockTime, trade: null };
}

let cleanups: (() => void)[] = [];

function openDb() {
  const db = createTestD1();
  cleanups.push(() => db.close());
  return db;
}

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  clearMarketCache();
});

describe("dailySnapshotBoundarySec", () => {
  it("settles at 08:00 Beijing time (00:00 UTC) and picks the latest boundary", () => {
    expect(dailySnapshotBoundarySec(BOUNDARY_SEC * 1000)).toBe(BOUNDARY_SEC);
    expect(dailySnapshotBoundarySec((BOUNDARY_SEC - 1) * 1000)).toBe(BOUNDARY_SEC - DAY);
    expect(dailySnapshotBoundarySec((BOUNDARY_SEC + 86_399) * 1000)).toBe(BOUNDARY_SEC);
    expect(dailySnapshotBoundarySec(NOW_MS)).toBe(BOUNDARY_SEC);
    expect(iso(dailySnapshotBoundarySec(NOW_MS))).toBe(BOUNDARY_ISO);
  });
});

describe("leaderboard range config", () => {
  it("accepts known keys case-insensitively and defaults to 24h", () => {
    expect(parseLeaderboardRange("7D")).toBe("7d");
    expect(parseLeaderboardRange(" 365d ")).toBe("365d");
    expect(parseLeaderboardRange("30d")).toBe("30d");
    expect(parseLeaderboardRange("1y")).toBe("24h");
    expect(parseLeaderboardRange(null)).toBe("24h");
    expect(parseLeaderboardRange(undefined)).toBe("24h");
  });

  it("defines the five windows with their labels and daily flags", () => {
    expect(LEADERBOARD_RANGES.map((range) => [range.key, range.label, range.seconds])).toEqual([
      ["24h", "近 24 小时", 86_400],
      ["7d", "近 7 天", 7 * 86_400],
      ["30d", "近 1 个月", 30 * 86_400],
      ["180d", "近半年", 180 * 86_400],
      ["365d", "近一年", 365 * 86_400],
    ]);
    expect(getLeaderboardRange("7d")).toMatchObject({ key: "7d", daily: true });
    expect(getLeaderboardRange("24h")).toMatchObject({ key: "24h", daily: false });
    expect(getLeaderboardRange("nope")).toMatchObject({ key: "24h", daily: false });
  });
});

describe("ensureDailySnapshots", () => {
  it("builds SOL-denominated 7d/30d/180d/365d boards cut at the 08:00 boundary", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        nonTrade("scan-old", BOUNDARY_SEC - 400 * DAY),
        trade("t-after", BOUNDARY_SEC + 60, WALLET_A, "buy", 100),
        trade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2),
        trade("t-5d", BOUNDARY_SEC - 5 * DAY, WALLET_B, "sell", 3),
        trade("t-20d", BOUNDARY_SEC - 20 * DAY, WALLET_A, "buy", 4),
        trade("t-100d", BOUNDARY_SEC - 100 * DAY, WALLET_C, "sell", 5),
        trade("t-300d", BOUNDARY_SEC - 300 * DAY, WALLET_B, "buy", 6),
        trade("t-370d", BOUNDARY_SEC - 370 * DAY, WALLET_C, "buy", 7),
      ],
      iso(BOUNDARY_SEC + 10 * 3600),
    );

    const bundle = await ensureDailySnapshots(db, POOL, NOW_MS);
    expect(bundle.asOf).toBe(BOUNDARY_ISO);
    expect(bundle.asOfSec).toBe(BOUNDARY_SEC);
    expect(bundle.snapshots["24h"]).toBeUndefined();

    const {"7d": week, "30d": month, "180d": halfYear, "365d": year} = bundle.snapshots;
    expect(week).toBeDefined();
    expect(month).toBeDefined();
    expect(halfYear).toBeDefined();
    expect(year).toBeDefined();
    if (!week || !month || !halfYear || !year) return;

    expect(week).toMatchObject({
      source: "solana-rpc",
      windowKey: "7d",
      windowLabel: "近 7 天",
      windowSeconds: 7 * DAY,
      asOf: BOUNDARY_ISO,
      daily: true,
      complete: true,
      tradeCount: 2,
      walletCount: 2,
      totalVolumeUsd: 5,
      totalBuyVolumeUsd: 2,
      totalSellVolumeUsd: 3,
      coverageFrom: iso(BOUNDARY_SEC - 5 * DAY),
      coverageTo: iso(BOUNDARY_SEC - 3_600),
      truncated: false,
    });
    expect(week.byVolume.map((entry) => entry.address)).toEqual([WALLET_B, WALLET_A]);
    expect(week.byVolume[0]).toMatchObject({ totalVolumeUsd: 3, netVolumeUsd: -3 });

    expect(month).toMatchObject({
      windowKey: "30d",
      tradeCount: 3,
      totalVolumeUsd: 9,
      coverageFrom: iso(BOUNDARY_SEC - 20 * DAY),
      complete: true,
    });
    expect(month.byVolume.map((entry) => entry.address)).toEqual([WALLET_A, WALLET_B]);

    expect(halfYear).toMatchObject({
      windowKey: "180d",
      tradeCount: 4,
      totalVolumeUsd: 14,
      coverageFrom: iso(BOUNDARY_SEC - 100 * DAY),
      complete: true,
    });
    expect(halfYear.byVolume.map((entry) => entry.address)).toEqual([
      WALLET_A,
      WALLET_C,
      WALLET_B,
    ]);

    // t-370d is outside the 365-day window; t-after is after the boundary.
    expect(year).toMatchObject({
      windowKey: "365d",
      windowLabel: "近一年",
      windowSeconds: 365 * DAY,
      tradeCount: 5,
      totalVolumeUsd: 20,
      coverageFrom: iso(BOUNDARY_SEC - 300 * DAY),
      complete: true,
    });
    expect(year.byVolume.map((entry) => entry.address)).toEqual([
      WALLET_B,
      WALLET_A,
      WALLET_C,
    ]);

    const { results } = await db
      .prepare(
        "SELECT range_key, as_of FROM market_leaderboard_snapshots WHERE pool_address = ?1 ORDER BY range_key",
      )
      .bind(POOL)
      .all<{ range_key: string; as_of: string }>();
    expect(results).toEqual([
      { range_key: "180d", as_of: BOUNDARY_ISO },
      { range_key: "30d", as_of: BOUNDARY_ISO },
      { range_key: "365d", as_of: BOUNDARY_ISO },
      { range_key: "7d", as_of: BOUNDARY_ISO },
    ]);

    // Once persisted, the rest of the day's requests read the stored rows
    // without needing the trade rows at all.
    await db.prepare("DELETE FROM market_pool_trade_scans WHERE pool_address = ?1").bind(POOL).run();
    clearMarketCache();
    const second = await ensureDailySnapshots(db, POOL, NOW_MS);
    expect(second.snapshots).toEqual(bundle.snapshots);
  });

  it("flags incomplete history when synced trades do not reach the window start", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        trade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2),
        trade("t-3d", BOUNDARY_SEC - 3 * DAY, WALLET_B, "sell", 1),
      ],
      iso(BOUNDARY_SEC + 10 * 3600),
    );

    const bundle = await ensureDailySnapshots(db, POOL, NOW_MS);
    const week = bundle.snapshots["7d"];
    const year = bundle.snapshots["365d"];
    expect(week).toBeDefined();
    expect(year).toBeDefined();
    if (!week || !year) return;

    expect(week.complete).toBe(false);
    expect(week.coverageFrom).toBe(iso(BOUNDARY_SEC - 3 * DAY));
    expect(week.tradeCount).toBe(2);
    expect(year.complete).toBe(false);
    expect(year.tradeCount).toBe(2);
  });

  it("scales stored SOL amounts to USD at read time and ignores live ranges", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        trade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2),
        trade("t-3d", BOUNDARY_SEC - 3 * DAY, WALLET_B, "sell", 1),
      ],
      iso(BOUNDARY_SEC + 10 * 3600),
    );

    const week = await loadDailyLeaderboard(db, POOL, "7d", 50, NOW_MS);
    expect(week).not.toBeNull();
    if (!week) return;
    expect(week).toMatchObject({
      source: "solana-rpc",
      windowKey: "7d",
      windowLabel: "近 7 天",
      windowSeconds: 7 * DAY,
      asOf: BOUNDARY_ISO,
      daily: true,
      complete: false,
      tradeCount: 2,
      totalVolumeUsd: 150,
      totalBuyVolumeUsd: 100,
      totalSellVolumeUsd: 50,
    });
    expect(week.byVolume[0]).toMatchObject({
      address: WALLET_A,
      buyVolumeUsd: 100,
      sellVolumeUsd: 0,
      totalVolumeUsd: 100,
      netVolumeUsd: 100,
    });
    expect(week.byVolume[1]).toMatchObject({
      address: WALLET_B,
      sellVolumeUsd: 50,
      totalVolumeUsd: 50,
      netVolumeUsd: -50,
    });

    expect(await loadDailyLeaderboard(db, POOL, "24h", 50, NOW_MS)).toBeNull();

    // A different SOL price rescales the same persisted snapshot.
    clearMarketCache();
    const repriced = await loadDailyLeaderboard(db, POOL, "7d", 60, NOW_MS);
    expect(repriced?.totalVolumeUsd).toBeCloseTo(180, 6);
    expect(repriced?.byVolume[0]?.totalVolumeUsd).toBeCloseTo(120, 6);
  });

  it("recomputes missing ranges while keeping valid stored snapshots", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [trade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2)],
      iso(BOUNDARY_SEC + 10 * 3600),
    );
    const first = await ensureDailySnapshots(db, POOL, NOW_MS);
    const storedWeek = first.snapshots["7d"];
    expect(storedWeek).toBeDefined();
    if (!storedWeek) return;

    await db
      .prepare(
        "UPDATE market_leaderboard_snapshots SET payload = ?1 WHERE pool_address = ?2 AND range_key = '7d'",
      )
      .bind(JSON.stringify({ ...storedWeek, tradeCount: 42 }), POOL)
      .run();
    // Drop the other stored ranges so they have to be recomputed.
    await db
      .prepare(
        "DELETE FROM market_leaderboard_snapshots WHERE pool_address = ?1 AND range_key != '7d'",
      )
      .bind(POOL)
      .run();
    await db.prepare("DELETE FROM market_pool_trade_scans WHERE pool_address = ?1").bind(POOL).run();
    clearMarketCache();

    const second = await ensureDailySnapshots(db, POOL, NOW_MS);
    expect(second.snapshots["7d"]?.tradeCount).toBe(42);
    expect(second.snapshots["30d"]?.tradeCount).toBe(0);
    expect(second.snapshots["30d"]?.complete).toBe(false);
  });

  it("overwrites the previous day's snapshot at the next 08:00 boundary", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        trade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2),
        trade("t-6d12h", BOUNDARY_SEC - 6.5 * DAY, WALLET_B, "sell", 3),
      ],
      iso(BOUNDARY_SEC + 10 * 3600),
    );

    const first = await ensureDailySnapshots(db, POOL, NOW_MS);
    expect(first.snapshots["7d"]?.tradeCount).toBe(2);

    const nextBoundarySec = BOUNDARY_SEC + DAY;
    const nextIso = iso(nextBoundarySec);
    const next = await ensureDailySnapshots(db, POOL, (nextBoundarySec + 3_600) * 1000);
    expect(next.asOf).toBe(nextIso);
    // t-6d12h now sits just outside the shifted 7-day window.
    expect(next.snapshots["7d"]?.tradeCount).toBe(1);
    expect(next.snapshots["7d"]?.totalVolumeUsd).toBe(2);

    const { results } = await db
      .prepare(
        "SELECT DISTINCT as_of FROM market_leaderboard_snapshots WHERE pool_address = ?1",
      )
      .bind(POOL)
      .all<{ as_of: string }>();
    expect(results).toEqual([{ as_of: nextIso }]);
  });
});
