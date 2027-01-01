import { afterEach, describe, expect, it, vi } from "vitest";
import { getRuntimeConfig, HOLDER_LIMIT } from "./config";
import { getMockSnapshot } from "./mock";
import type { TraderRankEntry } from "./types";

const NOW_MS = Date.UTC(2026, 11, 25, 4, 0, 0);
const NOW_SEC = Math.floor(NOW_MS / 1000);

function expectSorted(entries: TraderRankEntry[], metric: (entry: TraderRankEntry) => number) {
  for (let i = 0; i < entries.length; i += 1) {
    expect(entries[i]?.rank).toBe(i + 1);
    if (i > 0) {
      const previous = entries[i - 1];
      const current = entries[i];
      expect(metric(previous as TraderRankEntry)).toBeGreaterThanOrEqual(
        metric(current as TraderRankEntry),
      );
    }
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getMockSnapshot", () => {
  it("is deterministic for a fixed clock", () => {
    const first = getMockSnapshot(NOW_MS);
    const second = getMockSnapshot(NOW_MS);
    expect(second).toEqual(first);
    expect(first.meta.mock).toBe(true);
    expect(first.meta.generatedAt).toBe(new Date(NOW_MS).toISOString());
    expect(first.meta.sources).toEqual({
      overview: "mock",
      solana: "mock",
      solanaStats: "mock",
      leaderboard: "mock",
      holders: "mock",
    });
    expect(first.meta.warnings[0]).toContain("演示数据");
  });

  it("exposes current prices plus 24h change and market cap (no chart payload)", () => {
    const snapshot = getMockSnapshot(NOW_MS);
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.token.priceSol).toBeCloseTo(0.0017626 / 61.25, 12);
    expect(snapshot.token.change24hPct).toBe(5.42);
    expect(snapshot.token.marketCapUsd).toBe(1762635.18);
    expect(snapshot.solana).toEqual({
      priceUsd: 61.25,
      source: "mock",
      change24hPct: 2.73,
      marketCapUsd: 36_934_535_108.73,
    });
    expect("chart" in snapshot).toBe(false);
  });

  it("builds three top-10 boards with different leaders", () => {
    const snapshot = getMockSnapshot(NOW_MS);
    const board = snapshot.leaderboard;
    expect(board).not.toBeNull();
    if (!board) return;

    expect(board.source).toBe("mock");
    expect(board.limit).toBe(10);
    expect(board.windowKey).toBe("24h");
    expect(board.windowLabel).toBe("近 24 小时");
    expect(board.daily).toBe(true);
    expect(board.asOf).toBe("2026-12-25T00:00:00.000Z");
    expect(board.truncated).toBe(false);
    expect(board.walletCount).toBeGreaterThanOrEqual(30);
    expect(board.tradeCount).toBeGreaterThan(board.walletCount);
    expect(board.totalVolumeUsd).toBeGreaterThan(2000);
    expect(board.totalBuyVolumeUsd + board.totalSellVolumeUsd).toBeCloseTo(
      board.totalVolumeUsd,
      6,
    );

    expect(board.byVolume).toHaveLength(10);
    expect(board.byBuy).toHaveLength(10);
    expect(board.bySell).toHaveLength(10);

    expectSorted(board.byVolume, (entry) => entry.totalVolumeUsd);
    expectSorted(board.byBuy, (entry) => entry.buyVolumeUsd);
    expectSorted(board.bySell, (entry) => entry.sellVolumeUsd);

    // The buy board only lists buyers and the sell board only lists sellers.
    expect(board.byBuy.every((entry) => entry.buyVolumeUsd > 0)).toBe(true);
    expect(board.bySell.every((entry) => entry.sellVolumeUsd > 0)).toBe(true);

    // Distinct leaders make the three boards visibly different.
    expect(board.byBuy[0]?.buyVolumeUsd).toBeCloseTo(1021.81, 6);
    expect(board.byBuy[0]?.address).toBe(board.byVolume[0]?.address);
    expect(board.bySell[0]?.address).not.toBe(board.byBuy[0]?.address);
    expect(board.bySell[0]?.sellVolumeUsd).toBeCloseTo(318.4, 6);

    // Coverage stays inside the 24h window before "now".
    expect(board.coverageFrom).not.toBeNull();
    expect(board.coverageTo).not.toBeNull();
    const from = Date.parse(board.coverageFrom ?? "");
    const to = Date.parse(board.coverageTo ?? "");
    expect(from).toBeGreaterThanOrEqual((NOW_SEC - 86_400) * 1000);
    expect(to).toBeLessThanOrEqual(NOW_SEC * 1000);
    expect(to).toBeGreaterThan(from);
  });

  it("relabels the demo board for every daily window", () => {
    const snapshot = getMockSnapshot(NOW_MS, "30d");
    expect(snapshot.meta.leaderboardRange).toBe("30d");
    const board = snapshot.leaderboard;
    expect(board).not.toBeNull();
    if (!board) return;
    expect(board.source).toBe("mock");
    expect(board.windowKey).toBe("30d");
    expect(board.windowLabel).toBe("近 1 个月");
    expect(board.windowSeconds).toBe(30 * 86_400);
    expect(board.daily).toBe(true);
    expect(board.asOf).toBe("2026-12-25T00:00:00.000Z");
    expect(board.byVolume).toHaveLength(10);
  });

  it("builds a demo holder board among bound V2EX wallets", () => {
    const snapshot = getMockSnapshot(NOW_MS);
    const holders = snapshot.holders;
    expect(holders).not.toBeNull();
    if (!holders) return;
    expect(holders.source).toBe("mock");
    expect(holders.limit).toBe(HOLDER_LIMIT);
    expect(holders.asOf).toBe("2026-12-25T00:00:00.000Z");
    expect(holders.daily).toBe(true);
    expect(holders.entries).toHaveLength(HOLDER_LIMIT);
    expect(holders.boundWalletCount).toBe(HOLDER_LIMIT);
    expect(holders.holderCount).toBe(HOLDER_LIMIT);
    expect(holders.updatedAt).toBe(new Date(NOW_MS).toISOString());
    for (let i = 0; i < holders.entries.length; i += 1) {
      const entry = holders.entries[i]!;
      expect(entry.rank).toBe(i + 1);
      expect(entry.username).toBeTruthy();
      expect(entry.address).toHaveLength(44);
      expect(entry.tokenAmount).toBeGreaterThan(0);
      expect(entry.valueUsd).toBeCloseTo(entry.tokenAmount * snapshot.token.priceUsd, 8);
      expect(entry.valueSol).toBeCloseTo(entry.tokenAmount * (snapshot.token.priceSol ?? 0), 12);
      if (i > 0) {
        expect(holders.entries[i - 1]!.tokenAmount).toBeGreaterThanOrEqual(entry.tokenAmount);
      }
    }
    expect(holders.totalTokenAmount).toBeCloseTo(
      holders.entries.reduce((sum, entry) => sum + entry.tokenAmount, 0),
      6,
    );
    expect(holders.totalValueUsd).toBeCloseTo(
      holders.totalTokenAmount * snapshot.token.priceUsd,
      6,
    );
  });

  it("keeps token stats consistent with the leaderboard", () => {
    const snapshot = getMockSnapshot(NOW_MS);
    const board = snapshot.leaderboard;
    expect(board).not.toBeNull();
    if (!board) return;

    expect(snapshot.token.volume24hUsd).toBeCloseTo(board.totalVolumeUsd, 2);
    const totalTrades = (snapshot.token.txns24h?.buys ?? 0) + (snapshot.token.txns24h?.sells ?? 0);
    expect(totalTrades).toBe(board.tradeCount);
    expect(snapshot.token.txns24h?.uniqueTraders).toBe(board.walletCount);
    expect(snapshot.token.primaryPool.address).toBe(getRuntimeConfig().pool);
    expect(snapshot.token.mint).toBe(getRuntimeConfig().mint);
  });
});

describe("getRuntimeConfig", () => {
  it("enables mock mode only outside production", () => {
    vi.stubEnv("MARKET_DATA_MODE", "mock");
    vi.stubEnv("NODE_ENV", "development");
    expect(getRuntimeConfig().mock).toBe(true);

    vi.stubEnv("NODE_ENV", "production");
    expect(getRuntimeConfig().mock).toBe(false);
  });

  it("prefers environment overrides and trims values", () => {
    vi.stubEnv("MARKET_DATA_MODE", "");
    vi.stubEnv("V2EX_MINT", "  CustomMint  ");
    vi.stubEnv("V2EX_POOL_ADDRESS", "  CustomPool  ");
    expect(getRuntimeConfig()).toEqual({
      mint: "CustomMint",
      pool: "CustomPool",
      mock: false,
      rpcUrls: [
        "https://api.zan.top/solana-mainnet",
        "https://solana-rpc.publicnode.com",
        "https://api.mainnet-beta.solana.com",
      ],
      rpcBatchSize: 25,
      holderBatchSize: 10,
    });
  });

  it("reads Solana RPC overrides and clamps the batch size", () => {
    vi.stubEnv("MARKET_DATA_MODE", "");
    vi.stubEnv("SOLANA_RPC_URLS", " https://rpc-a.example , https://rpc-b.example , not-a-url ");
    vi.stubEnv("SOLANA_RPC_BATCH_SIZE", "999");
    vi.stubEnv("SOLANA_HOLDER_BATCH_SIZE", "999");
    const cfg = getRuntimeConfig();
    expect(cfg.rpcUrls).toEqual(["https://rpc-a.example", "https://rpc-b.example"]);
    expect(cfg.rpcBatchSize).toBe(40);
    expect(cfg.holderBatchSize).toBe(30);

    vi.stubEnv("SOLANA_RPC_URLS", "   ");
    vi.stubEnv("SOLANA_RPC_BATCH_SIZE", "0");
    vi.stubEnv("SOLANA_HOLDER_BATCH_SIZE", "0");
    const fallback = getRuntimeConfig();
    expect(fallback.rpcUrls).toEqual([
      "https://api.zan.top/solana-mainnet",
      "https://solana-rpc.publicnode.com",
      "https://api.mainnet-beta.solana.com",
    ]);
    expect(fallback.rpcBatchSize).toBe(1);
    expect(fallback.holderBatchSize).toBe(1);
  });
});
