import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { createTestD1, type TestD1 } from "../v2ex-wallets/testing";
import { clearMarketCache } from "./cache";
import { dailySnapshotBoundarySec } from "./config";
import { insertTradeScans, type ScannedPoolTrade } from "./trade-store";
import { ProviderError } from "./http";
import type { RawTrade } from "./geckoterminal";
import type { SolanaSpotPrice, TokenOverview } from "./types";

vi.mock("./jupiter", () => ({
  fetchJupiterOverview: vi.fn(),
  fetchJupiterSol: vi.fn(),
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
    fetchCoinPaprikaSolStats: vi.fn(),
  };
});

import { loadChainTrades } from "./chain-leaderboard";
import { fetchGtPoolOverview, fetchGtTrades } from "./geckoterminal";
import { fetchJupiterOverview, fetchJupiterSol } from "./jupiter";
import { getMarketSnapshot, MarketDataError } from "./service";
import {
  fetchCoinbaseSol,
  fetchCoinPaprikaSolStats,
  fetchKrakenSol,
} from "./solana";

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
const JUPITER_SOL = { priceUsd: 61.25, ...SOL_STATS };

function makeSol(overrides: Partial<SolanaSpotPrice> = {}): SolanaSpotPrice {
  return {
    priceUsd: 61.25,
    source: "kraken",
    ...overrides,
  };
}

function setupHappyPath() {
  vi.mocked(fetchJupiterOverview).mockResolvedValue(makeOverview());
  vi.mocked(fetchJupiterSol).mockResolvedValue(JUPITER_SOL);
  vi.mocked(fetchGtTrades).mockResolvedValue(makeTrades());
}

beforeEach(() => {
  clearMarketCache();
  vi.mocked(fetchJupiterOverview).mockReset();
  vi.mocked(fetchGtPoolOverview).mockReset();
  vi.mocked(fetchGtTrades).mockReset();
  vi.mocked(loadChainTrades).mockReset();
  vi.mocked(fetchJupiterSol).mockReset();
  vi.mocked(fetchKrakenSol).mockReset();
  vi.mocked(fetchCoinbaseSol).mockReset();
  vi.mocked(fetchCoinPaprikaSolStats).mockReset();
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
      overview: "jupiter",
      solana: "jupiter",
      solanaStats: "jupiter",
      leaderboard: "geckoterminal",
    });
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.solana).toEqual({ priceUsd: 61.25, source: "jupiter", ...SOL_STATS });
    expect(snapshot.token.primaryPool.address).toBe(POOL);
    expect(fetchKrakenSol).not.toHaveBeenCalled();
    expect(fetchCoinbaseSol).not.toHaveBeenCalled();
    expect(fetchCoinPaprikaSolStats).not.toHaveBeenCalled();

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
    vi.mocked(fetchJupiterOverview).mockResolvedValue(makeOverview({ priceSol: null }));

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    const expected = 0.0017626 / 61.25;
    expect(snapshot.token.priceSol).toBeCloseTo(expected, 12);
    expect(snapshot.token.primaryPool.priceSol).toBeCloseTo(expected, 12);
  });

  it("falls back to Kraken and CoinPaprika when Jupiter SOL fails", async () => {
    setupHappyPath();
    vi.mocked(fetchJupiterSol).mockRejectedValue(
      new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
    );
    vi.mocked(fetchKrakenSol).mockResolvedValue(makeSol());
    vi.mocked(fetchCoinPaprikaSolStats).mockResolvedValue({
      change24hPct: 2.87,
      marketCapUsd: 37_180_876_401,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.solana).toEqual({
      priceUsd: 61.25,
      source: "kraken",
      change24hPct: 2.87,
      marketCapUsd: 37_180_876_401,
    });
    expect(snapshot.meta.sources.solana).toBe("kraken");
    expect(snapshot.meta.sources.solanaStats).toBe("coinpaprika");
    expect(snapshot.meta.warnings.some((w) => w.includes("Jupiter SOL 行情暂不可用"))).toBe(true);
  });

  it("falls back to Coinbase when Jupiter and Kraken fail", async () => {
    setupHappyPath();
    vi.mocked(fetchJupiterSol).mockRejectedValue(
      new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
    );
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken 返回 HTTP 429"));
    vi.mocked(fetchCoinbaseSol).mockResolvedValue(makeSol({ source: "coinbase", priceUsd: 61.3 }));
    vi.mocked(fetchCoinPaprikaSolStats).mockResolvedValue(SOL_STATS);

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.solana).toEqual({ priceUsd: 61.3, source: "coinbase", ...SOL_STATS });
    expect(snapshot.meta.sources.solana).toBe("coinbase");
    expect(snapshot.meta.sources.solanaStats).toBe("coinpaprika");
    expect(snapshot.meta.warnings.some((w) => w.includes("已切换至 Coinbase"))).toBe(true);
  });

  it("still returns token price and leaderboard when all SOL sources fail", async () => {
    setupHappyPath();
    vi.mocked(fetchJupiterSol).mockRejectedValue(
      new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
    );
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken 返回 HTTP 429"));
    vi.mocked(fetchCoinbaseSol).mockRejectedValue(
      new ProviderError("coinbase", "coinbase 返回 HTTP 503"),
    );
    vi.mocked(fetchCoinPaprikaSolStats).mockRejectedValue(
      new ProviderError("coinpaprika", "coinpaprika 返回 HTTP 503"),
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
    vi.mocked(fetchJupiterSol).mockRejectedValue(
      new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
    );
    vi.mocked(fetchKrakenSol).mockResolvedValue(makeSol());
    vi.mocked(fetchCoinPaprikaSolStats).mockRejectedValue(
      new ProviderError("coinpaprika", "coinpaprika 返回 HTTP 503"),
    );

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.solana).toEqual({
      priceUsd: 61.25,
      source: "kraken",
      change24hPct: null,
      marketCapUsd: null,
    });
    expect(snapshot.meta.sources).toEqual({
      overview: "jupiter",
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
  it("uses the GeckoTerminal overview when Jupiter fails", async () => {
    const gtOverview = makeOverview();
    vi.mocked(fetchJupiterOverview).mockRejectedValue(
      new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
    );
    vi.mocked(fetchGtPoolOverview).mockResolvedValue(gtOverview);
    vi.mocked(fetchJupiterSol).mockResolvedValue(JUPITER_SOL);
    vi.mocked(fetchGtTrades).mockResolvedValue(makeTrades());

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.meta.sources).toEqual({
      overview: "geckoterminal",
      solana: "jupiter",
      solanaStats: "jupiter",
      leaderboard: "geckoterminal",
    });
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.leaderboard?.walletCount).toBe(3);
    expect(snapshot.meta.warnings.some((w) => w.includes("Jupiter 暂不可用"))).toBe(true);
  });

  it("throws a MarketDataError when Jupiter and GeckoTerminal both fail", async () => {
    vi.mocked(fetchJupiterOverview).mockRejectedValue(new ProviderError("jupiter", "JUP down"));
    vi.mocked(fetchGtPoolOverview).mockRejectedValue(new ProviderError("geckoterminal", "GT down"));
    vi.mocked(fetchJupiterSol).mockResolvedValue(JUPITER_SOL);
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
      vi.mocked(fetchJupiterOverview).mockRejectedValue(new Error("Jupiter down"));
      vi.mocked(fetchJupiterSol).mockRejectedValue(new Error("Jupiter down"));
      vi.mocked(fetchGtTrades).mockRejectedValue(new Error("GT down"));

      const second = await getMarketSnapshot({ nowMs: NOW_MS + 180_000 });
      expect(second.meta.sources).toEqual({
        overview: "jupiter",
        solana: "jupiter",
        solanaStats: "jupiter",
        leaderboard: "geckoterminal",
      });
      expect(second.meta.warnings).toContain("Jupiter 暂时不可用，代币价格正在使用缓存数据。");
      expect(second.meta.warnings).toContain(
        "Jupiter 暂时不可用，SOL 价格与 24 小时指标正在使用缓存数据。",
      );
      expect(second.meta.warnings).toContain(
        "GeckoTerminal 暂时不可用，龙虎榜正在使用缓存数据。",
      );
      expect(second.token.priceUsd).toBe(0.0017626);
      expect(second.solana?.priceUsd).toBe(61.25);
      expect(second.solana?.marketCapUsd).toBe(SOL_STATS.marketCapUsd);
      expect(second.leaderboard?.byVolume).toHaveLength(3);
      expect(fetchKrakenSol).not.toHaveBeenCalled();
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
      expect(fetchJupiterOverview).toHaveBeenCalledTimes(1);
      expect(fetchGtTrades).toHaveBeenCalledTimes(1);

      // 60s later: prices refetch (45s TTL), trades still come from the 120s cache.
      vi.setSystemTime(NOW_MS + 60_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 60_000 });
      expect(fetchJupiterOverview).toHaveBeenCalledTimes(2);
      expect(fetchGtTrades).toHaveBeenCalledTimes(1);

      // 130s later: the leaderboard cache expires too.
      vi.setSystemTime(NOW_MS + 130_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 130_000 });
      expect(fetchGtTrades).toHaveBeenCalledTimes(2);
      expect(fetchJupiterSol).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caches fallback SOL stats longer than spot prices when Jupiter fails", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      vi.mocked(fetchJupiterSol).mockRejectedValue(
        new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
      );
      vi.mocked(fetchKrakenSol).mockResolvedValue(makeSol());
      vi.mocked(fetchCoinPaprikaSolStats).mockResolvedValue(SOL_STATS);

      await getMarketSnapshot({ nowMs: NOW_MS });
      expect(fetchKrakenSol).toHaveBeenCalledTimes(1);
      expect(fetchCoinPaprikaSolStats).toHaveBeenCalledTimes(1);

      vi.setSystemTime(NOW_MS + 60_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 60_000 });
      expect(fetchKrakenSol).toHaveBeenCalledTimes(2);
      expect(fetchCoinPaprikaSolStats).toHaveBeenCalledTimes(1);

      vi.setSystemTime(NOW_MS + 5 * 60_000 + 1_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 5 * 60_000 + 1_000 });
      expect(fetchCoinPaprikaSolStats).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("serves stale cached SOL data with a warning when Jupiter starts failing", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      const first = await getMarketSnapshot({ nowMs: NOW_MS });
      expect(first.solana?.marketCapUsd).toBe(SOL_STATS.marketCapUsd);

      vi.setSystemTime(NOW_MS + 180_000);
      vi.mocked(fetchJupiterSol).mockRejectedValue(
        new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
      );
      const second = await getMarketSnapshot({ nowMs: NOW_MS + 180_000 });
      expect(second.solana?.priceUsd).toBe(61.25);
      expect(second.solana?.change24hPct).toBe(SOL_STATS.change24hPct);
      expect(second.solana?.marketCapUsd).toBe(SOL_STATS.marketCapUsd);
      expect(second.meta.sources.solana).toBe("jupiter");
      expect(second.meta.sources.solanaStats).toBe("jupiter");
      expect(second.meta.warnings).toContain(
        "Jupiter 暂时不可用，SOL 价格与 24 小时指标正在使用缓存数据。",
      );
      expect(fetchKrakenSol).not.toHaveBeenCalled();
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
    expect(fetchJupiterOverview).not.toHaveBeenCalled();
    expect(fetchGtPoolOverview).not.toHaveBeenCalled();
    expect(fetchGtTrades).not.toHaveBeenCalled();
    expect(fetchKrakenSol).not.toHaveBeenCalled();
    expect(fetchCoinbaseSol).not.toHaveBeenCalled();
    expect(fetchJupiterSol).not.toHaveBeenCalled();
    expect(fetchCoinPaprikaSolStats).not.toHaveBeenCalled();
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
      overview: "jupiter",
      solana: "jupiter",
      solanaStats: "jupiter",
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
    vi.mocked(fetchJupiterSol).mockRejectedValue(new ProviderError("jupiter", "jupiter down"));
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken down"));
    vi.mocked(fetchCoinbaseSol).mockRejectedValue(new ProviderError("coinbase", "coinbase down"));
    vi.mocked(fetchCoinPaprikaSolStats).mockResolvedValue(SOL_STATS);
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

  it("shares one chain sync across requests inside the 15s cache window", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      vi.mocked(loadChainTrades).mockResolvedValue({
        trades: makeChainTrades(),
        remaining: 0,
        truncated: false,
        syncError: null,
      });

      await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });
      await getMarketSnapshot({ nowMs: NOW_MS, db: FAKE_DB });
      expect(loadChainTrades).toHaveBeenCalledTimes(1);

      vi.setSystemTime(NOW_MS + 16_000);
      await getMarketSnapshot({ nowMs: NOW_MS + 16_000, db: FAKE_DB });
      expect(loadChainTrades).toHaveBeenCalledTimes(2);
      // Price requests keep their own 45s cache independent of the chain sync cache.
      expect(fetchJupiterOverview).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("getMarketSnapshot — long-range daily leaderboards", () => {
  let database: TestD1 | null = null;
  const BOUNDARY_SEC = dailySnapshotBoundarySec(NOW_MS);
  const BOUNDARY_ISO = new Date(BOUNDARY_SEC * 1000).toISOString();

  function openDb(): TestD1 {
    database = createTestD1();
    return database;
  }

  function dayAgo(days: number): number {
    return BOUNDARY_SEC - days * 86_400;
  }

  function chainTrade(
    signature: string,
    blockTime: number,
    wallet: string,
    side: "buy" | "sell",
    quoteAmountSol: number,
  ) {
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

  afterEach(() => {
    database?.close();
    database = null;
  });

  it("serves a 7d board from the daily 08:00 snapshot built from D1 trades", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        { signature: "scan-old", blockTime: dayAgo(8), trade: null },
        chainTrade("t-1", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 10),
        chainTrade("t-2", dayAgo(3), WALLET_B, "sell", 4),
        chainTrade("t-after", BOUNDARY_SEC + 60, WALLET_C, "buy", 100),
      ],
      new Date(NOW_MS).toISOString(),
    );

    setupHappyPath();
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 0,
      truncated: false,
      syncError: null,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db, range: "7d" });

    expect(snapshot.meta.leaderboardRange).toBe("7d");
    expect(snapshot.meta.sources.leaderboard).toBe("solana-rpc");
    expect(snapshot.meta.warnings).toEqual([]);
    const board = snapshot.leaderboard;
    expect(board).not.toBeNull();
    if (!board) return;
    expect(board).toMatchObject({
      source: "solana-rpc",
      windowKey: "7d",
      windowLabel: "近 7 天",
      windowSeconds: 7 * 86_400,
      daily: true,
      complete: true,
      asOf: BOUNDARY_ISO,
      tradeCount: 2,
      walletCount: 2,
      limit: 10,
    });
    expect(board.totalVolumeUsd).toBeCloseTo(14 * 61.25, 6);
    expect(board.totalBuyVolumeUsd).toBeCloseTo(10 * 61.25, 6);
    expect(board.totalSellVolumeUsd).toBeCloseTo(4 * 61.25, 6);
    expect(board.byVolume.map((entry) => entry.address)).toEqual([WALLET_A, WALLET_B]);
    expect(board.coverageFrom).toBe(new Date(dayAgo(3) * 1000).toISOString());
    expect(board.coverageTo).toBe(new Date((BOUNDARY_SEC - 3_600) * 1000).toISOString());
    expect(fetchGtTrades).not.toHaveBeenCalled();
  });

  it("warns when synced D1 history does not cover the requested window", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [chainTrade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2)],
      new Date(NOW_MS).toISOString(),
    );
    setupHappyPath();
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 0,
      truncated: false,
      syncError: null,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db, range: "30d" });

    expect(snapshot.leaderboard?.windowKey).toBe("30d");
    expect(snapshot.leaderboard?.complete).toBe(false);
    expect(
      snapshot.meta.warnings.some(
        (warning) =>
          warning.includes("近 1 个月龙虎榜的链上成交历史仍在累积") &&
          warning.includes("已覆盖"),
      ),
    ).toBe(true);
  });

  it("keeps serving cached D1 history when the chain sync later fails", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      const db = openDb();
      await insertTradeScans(
        db,
        POOL,
        [chainTrade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2)],
        new Date(NOW_MS).toISOString(),
      );
      setupHappyPath();
      vi.mocked(loadChainTrades).mockResolvedValue({
        trades: makeChainTrades(),
        remaining: 0,
        truncated: false,
        syncError: null,
      });

      const first = await getMarketSnapshot({ nowMs: NOW_MS, db, range: "7d" });
      expect(first.meta.warnings.some((warning) => warning.includes("链上 RPC"))).toBe(false);

      // Expire the chain sync cache while keeping the daily snapshot cached.
      vi.setSystemTime(NOW_MS + 16_000);
      vi.mocked(loadChainTrades).mockRejectedValue(
        new ProviderError("solana-rpc", "Solana RPC 请求失败"),
      );
      const second = await getMarketSnapshot({ nowMs: NOW_MS + 16_000, db, range: "7d" });
      expect(second.leaderboard?.windowKey).toBe("7d");
      expect(second.leaderboard?.tradeCount).toBe(1);
      expect(
        second.meta.warnings.some((warning) =>
          warning.includes("链上 RPC 暂不可用，近 7 天龙虎榜来自 D1 每日 08:00 快照"),
        ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns an unavailable long-range board with a warning when D1 fails", async () => {
    setupHappyPath();
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 0,
      truncated: false,
      syncError: null,
    });
    const brokenDb = {
      prepare() {
        throw new Error("D1 down");
      },
    } as unknown as D1DatabaseLike;

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: brokenDb, range: "7d" });

    expect(snapshot.leaderboard).toBeNull();
    expect(snapshot.meta.sources.leaderboard).toBeNull();
    expect(
      snapshot.meta.warnings.some((warning) => warning.includes("近 7 天龙虎榜数据暂不可用")),
    ).toBe(true);
    expect(snapshot.token.priceUsd).toBe(0.0017626);
  });

  it("returns null with a warning for long ranges when D1 is not bound", async () => {
    setupHappyPath();

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, range: "365d" });

    expect(snapshot.meta.leaderboardRange).toBe("365d");
    expect(snapshot.leaderboard).toBeNull();
    expect(snapshot.meta.sources.leaderboard).toBeNull();
    expect(
      snapshot.meta.warnings.some(
        (warning) => warning.includes("近一年龙虎榜需要 D1") && warning.includes("未绑定 D1"),
      ),
    ).toBe(true);
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(fetchGtTrades).not.toHaveBeenCalled();
  });

  it("returns null with a warning when no SOL price is available for USD conversion", async () => {
    const db = openDb();
    setupHappyPath();
    vi.mocked(fetchJupiterOverview).mockResolvedValue(makeOverview({ priceSol: null }));
    vi.mocked(fetchJupiterSol).mockRejectedValue(new ProviderError("jupiter", "jupiter down"));
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken down"));
    vi.mocked(fetchCoinbaseSol).mockRejectedValue(new ProviderError("coinbase", "coinbase down"));
    vi.mocked(fetchCoinPaprikaSolStats).mockResolvedValue(SOL_STATS);
    vi.mocked(loadChainTrades).mockResolvedValue({
      trades: makeChainTrades(),
      remaining: 0,
      truncated: false,
      syncError: null,
    });

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db, range: "180d" });

    expect(snapshot.leaderboard).toBeNull();
    expect(snapshot.solana).toBeNull();
    expect(
      snapshot.meta.warnings.some((warning) =>
        warning.includes("缺少 SOL 价格，无法折算近半年龙虎榜"),
      ),
    ).toBe(true);
  });

  it("relabels the demo snapshot for the requested range in mock mode", async () => {
    vi.stubEnv("MARKET_DATA_MODE", "mock");

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, range: "180d" });

    expect(snapshot.meta.mock).toBe(true);
    expect(snapshot.meta.leaderboardRange).toBe("180d");
    expect(snapshot.leaderboard?.windowKey).toBe("180d");
    expect(snapshot.leaderboard?.windowLabel).toBe("近半年");
    expect(snapshot.leaderboard?.daily).toBe(true);
    expect(snapshot.leaderboard?.asOf).toBe(BOUNDARY_ISO);
    expect(fetchJupiterOverview).not.toHaveBeenCalled();
  });
});
