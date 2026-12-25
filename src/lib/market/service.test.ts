import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMarketCache } from "./cache";
import { ProviderError } from "./http";
import type { RawTrade } from "./geckoterminal";
import type { SolanaSpotPrice, TokenOverview } from "./types";

vi.mock("./dexscreener", () => ({
  fetchDexScreenerOverview: vi.fn(),
}));

vi.mock("./geckoterminal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./geckoterminal")>();
  return { ...actual, fetchGtPoolOverview: vi.fn(), fetchGtTrades: vi.fn() };
});

vi.mock("./solana", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./solana")>();
  return {
    ...actual,
    fetchKrakenSol: vi.fn(),
    fetchCoinbaseSol: vi.fn(),
    fetchCoinGeckoSolStats: vi.fn(),
  };
});

import { fetchDexScreenerOverview } from "./dexscreener";
import { fetchGtPoolOverview, fetchGtTrades } from "./geckoterminal";
import { getMarketSnapshot, MarketDataError } from "./service";
import { fetchCoinbaseSol, fetchCoinGeckoSolStats, fetchKrakenSol } from "./solana";

const MINT = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const POOL = "PoolMain1111111111111111111111111111111111";
const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const WALLET_C = "HFdiWcFbiJvDBC3oWFwVBz8MNhc6MhAyCnQHTRUrzcCM";

// 2026-12-25T04:00:00Z
const NOW_SEC = 1_798_171_200;
const NOW_MS = NOW_SEC * 1000;

function ago(seconds: number): string {
  return new Date((NOW_SEC - seconds) * 1000).toISOString();
}

function makeTrades(): RawTrade[] {
  return [
    { address: WALLET_A, kind: "buy", volumeUsd: 1021.81, timestamp: ago(3600), txHash: "h1" },
    { address: WALLET_B, kind: "sell", volumeUsd: 318.4, timestamp: ago(7200), txHash: "h2" },
    { address: WALLET_C, kind: "buy", volumeUsd: 73.3, timestamp: ago(600), txHash: "h3" },
    { address: WALLET_C, kind: "sell", volumeUsd: 17.5, timestamp: ago(300), txHash: "h4" },
  ];
}

function makeOverview(overrides: Partial<TokenOverview> = {}): TokenOverview {
  return {
    mint: MINT,
    name: "V2EX",
    symbol: "V2EX",
    priceUsd: 0.0017626,
    priceSol: 0.0000288,
    change24hPct: 5.42,
    high24hUsd: null,
    low24hUsd: null,
    volume24hUsd: 2323.42,
    liquidityUsd: 131592.52,
    marketCapUsd: 1762635.18,
    fdvUsd: 1762635.18,
    txns24h: { buys: 20, sells: 20 },
    imageUrl: null,
    websites: [],
    socials: [],
    primaryPool: {
      address: POOL,
      dex: "PumpSwap",
      pairLabel: "V2EX / SOL",
      liquidityUsd: 131592.52,
      volume24hUsd: 2297.45,
      priceUsd: 0.0017626,
      priceSol: 0.0000288,
      createdAt: "2025-07-07T17:00:34.000Z",
      feePct: null,
    },
    ...overrides,
  };
}

const SOL_STATS = { change24hPct: 2.73, marketCapUsd: 36_934_535_108.73 };

function makeSol(overrides: Partial<SolanaSpotPrice> = {}): SolanaSpotPrice {
  return {
    priceUsd: 61.25,
    source: "kraken",
    ...overrides,
  };
}

function setupHappyPath() {
  vi.mocked(fetchDexScreenerOverview).mockResolvedValue(makeOverview());
  vi.mocked(fetchKrakenSol).mockResolvedValue(makeSol());
  vi.mocked(fetchCoinGeckoSolStats).mockResolvedValue(SOL_STATS);
  vi.mocked(fetchGtTrades).mockResolvedValue(makeTrades());
}

beforeEach(() => {
  clearMarketCache();
  vi.mocked(fetchDexScreenerOverview).mockReset();
  vi.mocked(fetchGtPoolOverview).mockReset();
  vi.mocked(fetchGtTrades).mockReset();
  vi.mocked(fetchKrakenSol).mockReset();
  vi.mocked(fetchCoinbaseSol).mockReset();
  vi.mocked(fetchCoinGeckoSolStats).mockReset();
  vi.stubEnv("MARKET_DATA_MODE", "");
  vi.stubEnv("V2EX_MINT", MINT);
  vi.stubEnv("V2EX_POOL_ADDRESS", POOL);
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearMarketCache();
});

describe("getMarketSnapshot — live assembly", () => {
  it("assembles token price, SOL price and the three leaderboards", async () => {
    setupHappyPath();
    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });

    expect(snapshot.meta).toMatchObject({ mock: false, warnings: [] });
    expect(snapshot.meta.generatedAt).toBe(new Date(NOW_MS).toISOString());
    expect(snapshot.meta.sources).toEqual({
      overview: "dexscreener",
      solana: "kraken",
      solanaStats: "coingecko",
      leaderboard: "geckoterminal",
    });
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.solana).toEqual({ priceUsd: 61.25, source: "kraken", ...SOL_STATS });
    expect(snapshot.token.primaryPool.address).toBe(POOL);

    const board = snapshot.leaderboard;
    expect(board).not.toBeNull();
    if (!board) return;

    expect(board.source).toBe("geckoterminal");
    expect(board.windowLabel).toBe("近 24 小时");
    expect(board.limit).toBe(10);
    expect(board.tradeCount).toBe(4);
    expect(board.walletCount).toBe(3);
    expect(board.totalVolumeUsd).toBeCloseTo(1431.01, 6);
    expect(board.totalBuyVolumeUsd).toBeCloseTo(1095.11, 6);
    expect(board.totalSellVolumeUsd).toBeCloseTo(335.9, 6);
    expect(board.coverageFrom).toBe(ago(7200));
    expect(board.coverageTo).toBe(ago(300));
    expect(board.truncated).toBe(false);

    expect(board.byVolume.map((entry) => entry.address)).toEqual([
      WALLET_A,
      WALLET_B,
      WALLET_C,
    ]);
    expect(board.byBuy.map((entry) => entry.address)).toEqual([WALLET_A, WALLET_C]);
    expect(board.bySell.map((entry) => entry.address)).toEqual([
      WALLET_B,
      WALLET_C,
    ]);
    expect(board.byVolume[0]?.rank).toBe(1);
    expect(board.bySell[0]?.rank).toBe(1);

    expect(fetchGtTrades).toHaveBeenCalledTimes(1);
    expect(fetchGtTrades).toHaveBeenCalledWith(POOL);
  });

  it("derives priceSol from the SOL price when the overview omits it", async () => {
    setupHappyPath();
    vi.mocked(fetchDexScreenerOverview).mockResolvedValue(makeOverview({ priceSol: null }));

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    const expected = 0.0017626 / 61.25;
    expect(snapshot.token.priceSol).toBeCloseTo(expected, 12);
    expect(snapshot.token.primaryPool.priceSol).toBeCloseTo(expected, 12);
  });

  it("falls back to Coinbase for SOL when Kraken fails", async () => {
    setupHappyPath();
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken 返回 HTTP 429"));
    vi.mocked(fetchCoinbaseSol).mockResolvedValue(makeSol({ source: "coinbase", priceUsd: 61.3 }));

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.solana).toEqual({ priceUsd: 61.3, source: "coinbase", ...SOL_STATS });
    expect(snapshot.meta.sources.solana).toBe("coinbase");
    expect(snapshot.meta.sources.solanaStats).toBe("coingecko");
    expect(snapshot.meta.warnings.some((w) => w.includes("已切换至 Coinbase"))).toBe(true);
  });

  it("still returns token price and leaderboard when both SOL sources fail", async () => {
    setupHappyPath();
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken 返回 HTTP 429"));
    vi.mocked(fetchCoinbaseSol).mockRejectedValue(
      new ProviderError("coinbase", "coinbase 返回 HTTP 503"),
    );

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.solana).toBeNull();
    expect(snapshot.meta.sources.solana).toBeNull();
    expect(snapshot.meta.sources.solanaStats).toBeNull();
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.leaderboard?.byVolume).toHaveLength(3);
    expect(snapshot.meta.warnings.some((w) => w.includes("SOL 价格暂不可用"))).toBe(true);
  });

  it("keeps the SOL price and warns when SOL stats fail", async () => {
    setupHappyPath();
    vi.mocked(fetchCoinGeckoSolStats).mockRejectedValue(
      new ProviderError("coingecko", "coingecko 返回 HTTP 429"),
    );

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.solana).toEqual({
      priceUsd: 61.25,
      source: "kraken",
      change24hPct: null,
      marketCapUsd: null,
    });
    expect(snapshot.meta.sources).toEqual({
      overview: "dexscreener",
      solana: "kraken",
      solanaStats: null,
      leaderboard: "geckoterminal",
    });
    expect(
      snapshot.meta.warnings.some((w) => w.includes("SOL 24 小时涨跌与市值暂不可用")),
    ).toBe(true);
    expect(snapshot.meta.warnings.some((w) => w.includes("SOL 价格暂不可用"))).toBe(false);
  });

  it("degrades the leaderboard independently when the trades endpoint fails", async () => {
    setupHappyPath();
    vi.mocked(fetchGtTrades).mockRejectedValue(
      new ProviderError("geckoterminal", "geckoterminal 返回 HTTP 429"),
    );

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.leaderboard).toBeNull();
    expect(snapshot.meta.sources.leaderboard).toBeNull();
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.solana?.priceUsd).toBe(61.25);
    expect(snapshot.meta.warnings.some((w) => w.includes("龙虎榜数据暂不可用"))).toBe(true);
  });

  it("returns an empty leaderboard with a warning when there are no trades in 24h", async () => {
    setupHappyPath();
    vi.mocked(fetchGtTrades).mockResolvedValue([]);

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.leaderboard).not.toBeNull();
    expect(snapshot.leaderboard?.walletCount).toBe(0);
    expect(snapshot.leaderboard?.byVolume).toEqual([]);
    expect(snapshot.leaderboard?.byBuy).toEqual([]);
    expect(snapshot.leaderboard?.bySell).toEqual([]);
    expect(snapshot.meta.sources.leaderboard).toBe("geckoterminal");
    expect(snapshot.meta.warnings.some((w) => w.includes("暂无捕获到的主池成交记录"))).toBe(true);
  });

  it("warns when the trade list hits the 300-trade cap", async () => {
    setupHappyPath();
    const trades = Array.from({ length: 300 }, (_, index) => ({
      address: WALLET_A,
      kind: "buy" as const,
      volumeUsd: 1,
      timestamp: ago(100 + index),
      txHash: null,
    }));
    vi.mocked(fetchGtTrades).mockResolvedValue(trades);

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.leaderboard?.truncated).toBe(true);
    expect(snapshot.leaderboard?.tradeCount).toBe(300);
    expect(snapshot.meta.warnings.some((w) => w.includes("300 笔"))).toBe(true);
  });
});

describe("getMarketSnapshot — overview fallbacks", () => {
  it("uses the GeckoTerminal overview when DexScreener fails", async () => {
    const gtOverview = makeOverview();
    vi.mocked(fetchDexScreenerOverview).mockRejectedValue(
      new ProviderError("dexscreener", "dexscreener 返回 HTTP 429"),
    );
    vi.mocked(fetchGtPoolOverview).mockResolvedValue(gtOverview);
    vi.mocked(fetchKrakenSol).mockResolvedValue(makeSol());
    vi.mocked(fetchCoinGeckoSolStats).mockResolvedValue(SOL_STATS);
    vi.mocked(fetchGtTrades).mockResolvedValue(makeTrades());

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.meta.sources).toEqual({
      overview: "geckoterminal",
      solana: "kraken",
      solanaStats: "coingecko",
      leaderboard: "geckoterminal",
    });
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.leaderboard?.walletCount).toBe(3);
    expect(snapshot.meta.warnings.some((w) => w.includes("DexScreener 暂不可用"))).toBe(true);
  });

  it("throws a MarketDataError when every overview source fails", async () => {
    vi.mocked(fetchDexScreenerOverview).mockRejectedValue(new ProviderError("dexscreener", "DS down"));
    vi.mocked(fetchGtPoolOverview).mockRejectedValue(new ProviderError("geckoterminal", "GT down"));
    vi.mocked(fetchKrakenSol).mockResolvedValue(makeSol());
    vi.mocked(fetchCoinGeckoSolStats).mockResolvedValue(SOL_STATS);
    vi.mocked(fetchGtTrades).mockResolvedValue(makeTrades());

    let caught: unknown;
    try {
      await getMarketSnapshot({ nowMs: NOW_MS });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MarketDataError);
    const marketError = caught as MarketDataError;
    expect(marketError.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(marketError.details).toHaveLength(2);
  });
});

describe("getMarketSnapshot — cache and mock mode", () => {
  it("serves stale cached data with warnings when upstreams start failing", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      const first = await getMarketSnapshot({ nowMs: NOW_MS });
      expect(first.meta.warnings).toEqual([]);

      // Beyond both the 45s price TTL and the 120s leaderboard TTL.
      vi.setSystemTime(NOW_MS + 180_000);
      vi.mocked(fetchDexScreenerOverview).mockRejectedValue(new Error("DS down"));
      vi.mocked(fetchKrakenSol).mockRejectedValue(new Error("Kraken down"));
      vi.mocked(fetchGtTrades).mockRejectedValue(new Error("GT down"));

      const second = await getMarketSnapshot({ nowMs: NOW_MS + 180_000 });
      expect(second.meta.sources).toEqual({
        overview: "dexscreener",
        solana: "kraken",
        solanaStats: "coingecko",
        leaderboard: "geckoterminal",
      });
      expect(second.meta.warnings).toContain("DexScreener 暂时不可用，代币价格正在使用缓存数据。");
      expect(second.meta.warnings).toContain("Kraken 暂时不可用，SOL 价格正在使用缓存数据。");
      expect(second.meta.warnings).toContain(
        "GeckoTerminal 暂时不可用，龙虎榜正在使用缓存数据。",
      );
      expect(second.token.priceUsd).toBe(0.0017626);
      expect(second.solana?.priceUsd).toBe(61.25);
      expect(second.solana?.marketCapUsd).toBe(SOL_STATS.marketCapUsd);
      expect(second.leaderboard?.byVolume).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caches the leaderboard longer than spot prices", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      await getMarketSnapshot({ nowMs: NOW_MS });
      expect(fetchDexScreenerOverview).toHaveBeenCalledTimes(1);
      expect(fetchGtTrades).toHaveBeenCalledTimes(1);

      // 60s later: prices refetch (45s TTL), trades still come from the 120s cache.
      vi.setSystemTime(NOW_MS + 60_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 60_000 });
      expect(fetchDexScreenerOverview).toHaveBeenCalledTimes(2);
      expect(fetchGtTrades).toHaveBeenCalledTimes(1);

      // 130s later: the leaderboard cache expires too.
      vi.setSystemTime(NOW_MS + 130_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 130_000 });
      expect(fetchGtTrades).toHaveBeenCalledTimes(2);
      expect(fetchCoinGeckoSolStats).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caches the slow-moving SOL stats longer than spot prices", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      await getMarketSnapshot({ nowMs: NOW_MS });
      expect(fetchCoinGeckoSolStats).toHaveBeenCalledTimes(1);

      vi.setSystemTime(NOW_MS + 60_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 60_000 });
      expect(fetchKrakenSol).toHaveBeenCalledTimes(2);
      expect(fetchCoinGeckoSolStats).toHaveBeenCalledTimes(1);

      vi.setSystemTime(NOW_MS + 5 * 60_000 + 1_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 5 * 60_000 + 1_000 });
      expect(fetchCoinGeckoSolStats).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("serves stale cached SOL stats with a warning when CoinGecko starts failing", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      const first = await getMarketSnapshot({ nowMs: NOW_MS });
      expect(first.solana?.marketCapUsd).toBe(SOL_STATS.marketCapUsd);

      vi.setSystemTime(NOW_MS + 6 * 60_000);
      vi.mocked(fetchCoinGeckoSolStats).mockRejectedValue(
        new ProviderError("coingecko", "coingecko 返回 HTTP 429"),
      );
      const second = await getMarketSnapshot({ nowMs: NOW_MS + 6 * 60_000 });
      expect(second.solana?.change24hPct).toBe(SOL_STATS.change24hPct);
      expect(second.solana?.marketCapUsd).toBe(SOL_STATS.marketCapUsd);
      expect(second.meta.sources.solanaStats).toBe("coingecko");
      expect(second.meta.warnings).toContain(
        "CoinGecko 暂时不可用，SOL 24 小时涨跌与市值正在使用缓存数据。",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns demo data in mock mode without touching any provider", async () => {
    vi.stubEnv("MARKET_DATA_MODE", "mock");
    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });

    expect(snapshot.meta.mock).toBe(true);
    expect(snapshot.meta.sources).toEqual({
      overview: "mock",
      solana: "mock",
      solanaStats: "mock",
      leaderboard: "mock",
    });
    expect(snapshot.leaderboard?.source).toBe("mock");
    expect(snapshot.leaderboard?.byVolume).toHaveLength(10);
    expect(fetchDexScreenerOverview).not.toHaveBeenCalled();
    expect(fetchGtPoolOverview).not.toHaveBeenCalled();
    expect(fetchGtTrades).not.toHaveBeenCalled();
    expect(fetchKrakenSol).not.toHaveBeenCalled();
    expect(fetchCoinbaseSol).not.toHaveBeenCalled();
    expect(fetchCoinGeckoSolStats).not.toHaveBeenCalled();
  });
});
