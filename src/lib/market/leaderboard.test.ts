import { describe, expect, it } from "vitest";
import type { RawTrade } from "./geckoterminal";
import { buildLeaderboard } from "./leaderboard";

const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const WALLET_C = "HFdiWcFbiJvDBC3oWFwVBz8MNhc6MhAyCnQHTRUrzcCM";
const WALLET_D = "BHn39pR5ybYv7mx4oWUiysD24e79qUARXknpHgfTNyWX";

function iso(offsetSeconds: number): string {
  return new Date(Date.UTC(2026, 11, 25, 4, 0, 0) - offsetSeconds * 1000).toISOString();
}

function trade(
  address: string,
  kind: "buy" | "sell",
  volumeUsd: number,
  secondsAgo: number,
): RawTrade {
  return { address, kind, volumeUsd, timestamp: iso(secondsAgo), txHash: null };
}

const TRADES: RawTrade[] = [
  trade(WALLET_A, "buy", 1021.81, 3600),
  trade(WALLET_B, "buy", 962.14, 7200),
  trade(WALLET_B, "sell", 100, 1800),
  trade(WALLET_C, "sell", 318.4, 600),
  trade(WALLET_C, "buy", 42.1, 1200),
  trade(WALLET_D, "buy", 28.75, 300),
  trade(WALLET_D, "sell", 19.2, 300),
];

describe("buildLeaderboard", () => {
  it("aggregates volume, counts and the latest trade per wallet", () => {
    const board = buildLeaderboard(TRADES, { source: "geckoterminal" });

    expect(board.source).toBe("geckoterminal");
    expect(board.windowKey).toBe("24h");
    expect(board.windowLabel).toBe("近 24 小时");
    expect(board.windowSeconds).toBe(86_400);
    expect(board.limit).toBe(10);
    expect(board.tradeCount).toBe(TRADES.length);
    expect(board.walletCount).toBe(4);
    expect(board.totalVolumeUsd).toBeCloseTo(2492.4, 6);
    expect(board.totalBuyVolumeUsd).toBeCloseTo(2054.8, 6);
    expect(board.totalSellVolumeUsd).toBeCloseTo(437.6, 6);
    expect(board.coverageFrom).toBe(iso(7200));
    expect(board.coverageTo).toBe(iso(300));
    expect(board.truncated).toBe(false);

    const d = board.byVolume.find((entry) => entry.address === WALLET_D);
    expect(d).toMatchObject({
      buyVolumeUsd: 28.75,
      sellVolumeUsd: 19.2,
      totalVolumeUsd: 47.95,
      netVolumeUsd: 9.55,
      buyCount: 1,
      sellCount: 1,
      tradeCount: 2,
      lastTradeAt: iso(300),
    });
  });

  it("ranks the volume board by buy + sell volume with sequential ranks", () => {
    const board = buildLeaderboard(TRADES);
    expect(board.byVolume.map((entry) => entry.address)).toEqual([
      WALLET_B,
      WALLET_A,
      WALLET_C,
      WALLET_D,
    ]);
    expect(board.byVolume.map((entry) => entry.rank)).toEqual([1, 2, 3, 4]);
    expect(board.byVolume[0]?.totalVolumeUsd).toBeCloseTo(1062.14, 6);
    expect(board.byVolume[1]?.totalVolumeUsd).toBeCloseTo(1021.81, 6);
  });

  it("ranks buy and sell boards by their own side and skips zero values", () => {
    const board = buildLeaderboard(TRADES);

    expect(board.byBuy.map((entry) => entry.address)).toEqual([
      WALLET_A,
      WALLET_B,
      WALLET_C,
      WALLET_D,
    ]);
    expect(board.byBuy[0]?.buyVolumeUsd).toBeCloseTo(1021.81, 6);
    expect(board.byBuy.map((entry) => entry.rank)).toEqual([1, 2, 3, 4]);

    expect(board.bySell.map((entry) => entry.address)).toEqual([
      WALLET_C,
      WALLET_B,
      WALLET_D,
    ]);
    expect(board.bySell[0]?.sellVolumeUsd).toBeCloseTo(318.4, 6);
    expect(board.bySell.map((entry) => entry.rank)).toEqual([1, 2, 3]);
    // WALLET_A only bought, so it never appears on the sell board.
    expect(board.bySell.some((entry) => entry.address === WALLET_A)).toBe(false);
  });

  it("limits each board to the requested size", () => {
    const board = buildLeaderboard(TRADES, { limit: 2 });
    expect(board.limit).toBe(2);
    expect(board.byVolume).toHaveLength(2);
    expect(board.byBuy).toHaveLength(2);
    expect(board.bySell).toHaveLength(2);
    // Totals still cover every wallet, not just the top N.
    expect(board.walletCount).toBe(4);
    expect(board.totalVolumeUsd).toBeCloseTo(2492.4, 6);
  });

  it("breaks volume ties by buy volume, then most recent trade, then address", () => {
    const board = buildLeaderboard([
      trade(WALLET_A, "sell", 50, 100),
      trade(WALLET_B, "buy", 50, 100),
      trade(WALLET_C, "buy", 50, 50),
    ]);
    expect(board.byVolume.map((entry) => entry.address)).toEqual([
      WALLET_C,
      WALLET_B,
      WALLET_A,
    ]);
  });

  it("flags truncation when the raw trade list reaches the upstream cap", () => {
    const trades = Array.from({ length: 300 }, (_, index) =>
      trade(WALLET_A, "buy", 1, 100 + index),
    );
    const board = buildLeaderboard(trades);
    expect(board.truncated).toBe(true);
    expect(buildLeaderboard(trades.slice(0, 299)).truncated).toBe(false);
    expect(buildLeaderboard(trades, { tradeCap: 500 }).truncated).toBe(false);
  });

  it("returns empty boards and null coverage when there are no valid trades", () => {
    const board = buildLeaderboard([]);
    expect(board).toMatchObject({
      tradeCount: 0,
      walletCount: 0,
      totalVolumeUsd: 0,
      totalBuyVolumeUsd: 0,
      totalSellVolumeUsd: 0,
      coverageFrom: null,
      coverageTo: null,
      truncated: false,
    });
    expect(board.byVolume).toEqual([]);
    expect(board.byBuy).toEqual([]);
    expect(board.bySell).toEqual([]);
  });

  it("ignores invalid trades (non-finite volume, bad timestamp)", () => {
    const board = buildLeaderboard([
      trade(WALLET_A, "buy", 10, 100),
      { ...trade(WALLET_B, "buy", 5, 50), volumeUsd: Number.NaN },
      { ...trade(WALLET_C, "sell", 5, 50), timestamp: "not-a-date" },
    ]);
    expect(board.walletCount).toBe(1);
    expect(board.tradeCount).toBe(1);
    expect(board.totalVolumeUsd).toBe(10);
  });
});
