import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { clearMarketCache } from "./cache";
import type { ScannedPoolTrade } from "./trade-store";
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

vi.mock("./chain-leaderboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chain-leaderboard")>();
  return { ...actual, loadChainTrades: vi.fn() };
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

import { loadChainTrades } from "./chain-leaderboard";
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
  vi.mocked(loadChainTrades).mockReset();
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

const FAKE_DB = {} as D1DatabaseLike;

function makeChainTrades(): ScannedPoolTrade[] {
  return [
    {
      signature: "chain-1",
      blockTime: NOW_SEC - 3600,
      wallet: WALLET_A,
      side: "buy",
      baseAmount: 5000,
      quoteAmountSol: 10,
    },
    {
      signature: "chain-2",
      blockTime: NOW_SEC - 7200,
      wallet: WALLET_B,
      side: "sell",
      baseAmount: 2500,
      quoteAmountSol: 5,
    },
  ];
}

describe("getMarketSnapshot — on-chain leaderboard (D1)", () => {
  it("uses incremental Solana RPC trades converted with the SOL price when D1 is bound", async () => {
    setupHappyPath();
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 0,
      truncated: false,
      syncError: null,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });

    expect(snapshot.meta.warnings).toEqual([]);
    expect(snapshot.meta.sources).toEqual({
      overview: "dexscreener",
      solana: "kraken",
      solanaStats: "coingecko",
      leaderboard: "solana-rpc",
    });
    const board = snapshot.leaderboard;
    expect(board).not.toBeNull();
    expect(board?.source).toBe("solana-rpc");
    expect(board?.tradeCount).toBe(2);
    expect(board?.walletCount).toBe(2);
    expect(board?.totalVolumeUsd).toBeCloseTo(918.75, 6);
    expect(board?.totalBuyVolumeUsd).toBeCloseTo(612.5, 6);
    expect(board?.totalSellVolumeUsd).toBeCloseTo(306.25, 6);
    expect(board?.byVolume.map((entry) => entry.address)).toEqual([WALLET_A, WALLET_B]);
    expect(board?.coverageFrom).toBe(ago(7200));
    expect(board?.coverageTo).toBe(ago(3600));

    expect(fetchGtTrades).not.toHaveBeenCalled();
    expect(loadChainTrades).toHaveBeenCalledWith(
      FAKE_DB,
      POOL,
      MINT,
      expect.objectContaining({ nowMs: NOW_MS }),
    );
  });

  it("falls back to GeckoTerminal when the chain sync fails with no cached trades", async () => {
    setupHappyPath();
    vi.mocked(loadChainTrades).mockRejectedValue(
      new ProviderError("solana-rpc", "Solana RPC 请求失败"),
    );

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });

    expect(snapshot.meta.sources.leaderboard).toBe("geckoterminal");
    expect(snapshot.leaderboard?.source).toBe("geckoterminal");
    expect(fetchGtTrades).toHaveBeenCalledTimes(1);
    expect(
      snapshot.meta.warnings.some((w) => w.includes("链上 RPC 暂不可用，龙虎榜已切换至 GeckoTerminal")),
    ).toBe(true);
  });

  it("serves cached chain trades with a warning when a later RPC sync fails", async () => {
    setupHappyPath();
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 0,
      truncated: false,
      syncError: "Solana RPC 请求失败",
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });

    expect(snapshot.meta.sources.leaderboard).toBe("solana-rpc");
    expect(snapshot.leaderboard?.tradeCount).toBe(2);
    expect(
      snapshot.meta.warnings.some((w) => w.includes("链上 RPC 同步失败，龙虎榜正在使用已缓存的链上成交")),
    ).toBe(true);
    expect(fetchGtTrades).not.toHaveBeenCalled();
  });

  it("warns while the initial backfill is incomplete and when the signature cap is hit", async () => {
    setupHappyPath();
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 3,
      truncated: true,
      syncError: null,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });

    expect(snapshot.leaderboard?.truncated).toBe(true);
    expect(snapshot.meta.warnings.some((w) => w.includes("剩余 3 笔待处理"))).toBe(true);
    expect(snapshot.meta.warnings.some((w) => w.includes("1000 条"))).toBe(true);
  });

  it("returns an empty on-chain board with a warning when no trades are captured", async () => {
    setupHappyPath();
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: [],
      remaining: 0,
      truncated: false,
      syncError: null,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });

    expect(snapshot.leaderboard).not.toBeNull();
    expect(snapshot.leaderboard?.walletCount).toBe(0);
    expect(snapshot.meta.sources.leaderboard).toBe("solana-rpc");
    expect(snapshot.meta.warnings.some((w) => w.includes("暂无捕获到的主池成交记录"))).toBe(true);
  });

  it("derives the SOL/USD price from the token overview when SOL spot sources fail", async () => {
    setupHappyPath();
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken down"));
    vi.mocked(fetchCoinbaseSol).mockRejectedValue(new ProviderError("coinbase", "coinbase down"));
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 0,
      truncated: false,
      syncError: null,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });

    const solFromOverview = 0.0017626 / 0.0000288;
    expect(snapshot.solana).toBeNull();
    expect(snapshot.meta.sources.leaderboard).toBe("solana-rpc");
    expect(snapshot.leaderboard?.totalVolumeUsd).toBeCloseTo(15 * solFromOverview, 6);
  });
});
