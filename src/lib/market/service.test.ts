import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { upsertBoundWallet } from "../v2ex-wallets/store";
import { createTestD1, type TestD1 } from "../v2ex-wallets/testing";
import { clearMarketCache } from "./cache";
import { dailySnapshotBoundarySec, HOLDER_LIMIT } from "./config";
import { ProviderError } from "./http";
import type { SolanaSpotPrice, TokenOverview } from "./types";
import { insertTradeScans } from "./trade-store";

vi.mock("./jupiter", () => ({
  fetchJupiterOverview: vi.fn(),
  fetchJupiterSol: vi.fn(),
}));

vi.mock("./geckoterminal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./geckoterminal")>();
  return { ...actual, fetchGtPoolOverview: vi.fn() };
});

vi.mock("./solana-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./solana-rpc")>();
  return { ...actual, fetchPoolSignatures: vi.fn(), fetchPoolTransactions: vi.fn() };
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

import { fetchGtPoolOverview } from "./geckoterminal";
import { saveWalletBalance } from "./holders";
import { fetchJupiterOverview, fetchJupiterSol } from "./jupiter";
import { getMarketSnapshot, MarketDataError } from "./service";
import {
  fetchCoinbaseSol,
  fetchCoinPaprikaSolStats,
  fetchKrakenSol,
} from "./solana";
import { fetchPoolSignatures, fetchPoolTransactions } from "./solana-rpc";

const MINT = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const POOL = "PoolMain1111111111111111111111111111111111";
const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const WALLET_C = "HFdiWcFbiJvDBC3oWFwVBz8MNhc6MhAyCnQHTRUrzcCM";

// 2026-12-25T04:00:00Z (12:00 Beijing time; boundary is 00:00 UTC).
const NOW_SEC = 1_798_171_200;
const NOW_MS = NOW_SEC * 1000;
const BOUNDARY_SEC = dailySnapshotBoundarySec(NOW_MS);
const BOUNDARY_ISO = new Date(BOUNDARY_SEC * 1000).toISOString();

function iso(sec: number): string {
  return new Date(sec * 1000).toISOString();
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
}

let database: TestD1 | null = null;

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

beforeEach(() => {
  clearMarketCache();
  vi.mocked(fetchJupiterOverview).mockReset();
  vi.mocked(fetchJupiterSol).mockReset();
  vi.mocked(fetchGtPoolOverview).mockReset();
  vi.mocked(fetchKrakenSol).mockReset();
  vi.mocked(fetchCoinbaseSol).mockReset();
  vi.mocked(fetchCoinPaprikaSolStats).mockReset();
  vi.mocked(fetchPoolSignatures).mockReset();
  vi.mocked(fetchPoolTransactions).mockReset();
  vi.stubEnv("MARKET_DATA_MODE", "");
  vi.stubEnv("V2EX_MINT", MINT);
  vi.stubEnv("V2EX_POOL_ADDRESS", POOL);
});

afterEach(() => {
  database?.close();
  database = null;
  vi.unstubAllEnvs();
  clearMarketCache();
});

describe("getMarketSnapshot — prices and degradation", () => {
  it("assembles token and SOL prices and reports the leaderboard needs D1 when no D1 is bound", async () => {
    setupHappyPath();
    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });

    expect(snapshot.meta).toMatchObject({
      mock: false,
      leaderboardRange: "24h",
      generatedAt: new Date(NOW_MS).toISOString(),
    });
    expect(snapshot.meta.sources).toEqual({
      overview: "jupiter",
      solana: "jupiter",
      solanaStats: "jupiter",
      leaderboard: null,
      holders: null,
    });
    expect(snapshot.leaderboard).toBeNull();
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.solana).toEqual({ priceUsd: 61.25, source: "jupiter", ...SOL_STATS });
    expect(snapshot.token.primaryPool.address).toBe(POOL);
    expect(fetchKrakenSol).not.toHaveBeenCalled();
    expect(fetchCoinbaseSol).not.toHaveBeenCalled();
    expect(fetchCoinPaprikaSolStats).not.toHaveBeenCalled();
    expect(fetchPoolSignatures).not.toHaveBeenCalled();
    expect(fetchPoolTransactions).not.toHaveBeenCalled();
    expect(
      snapshot.meta.warnings.some(
        (warning) =>
          warning.includes("近 24 小时龙虎榜需要 D1 保存的成交历史") &&
          warning.includes("未绑定 D1"),
      ),
    ).toBe(true);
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

  it("still returns token price when all SOL sources fail", async () => {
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
      leaderboard: null,
      holders: null,
    });
    expect(
      snapshot.meta.warnings.some((w) => w.includes("SOL 24 小时涨跌与市值暂不可用")),
    ).toBe(true);
    expect(snapshot.meta.warnings.some((w) => w.includes("SOL 价格暂不可用"))).toBe(false);
  });

  it("uses the GeckoTerminal overview when Jupiter fails", async () => {
    const gtOverview = makeOverview();
    vi.mocked(fetchJupiterOverview).mockRejectedValue(
      new ProviderError("jupiter", "jupiter 返回 HTTP 429"),
    );
    vi.mocked(fetchGtPoolOverview).mockResolvedValue(gtOverview);
    vi.mocked(fetchJupiterSol).mockResolvedValue(JUPITER_SOL);

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });
    expect(snapshot.meta.sources).toEqual({
      overview: "geckoterminal",
      solana: "jupiter",
      solanaStats: "jupiter",
      leaderboard: null,
      holders: null,
    });
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(snapshot.meta.warnings.some((w) => w.includes("Jupiter 暂不可用"))).toBe(true);
  });

  it("throws a MarketDataError when Jupiter and GeckoTerminal both fail", async () => {
    vi.mocked(fetchJupiterOverview).mockRejectedValue(new ProviderError("jupiter", "JUP down"));
    vi.mocked(fetchGtPoolOverview).mockRejectedValue(new ProviderError("geckoterminal", "GT down"));
    vi.mocked(fetchJupiterSol).mockResolvedValue(JUPITER_SOL);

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

  it("returns demo data in mock mode without touching any provider", async () => {
    vi.stubEnv("MARKET_DATA_MODE", "mock");
    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });

    expect(snapshot.meta.mock).toBe(true);
    expect(snapshot.meta.sources).toEqual({
      overview: "mock",
      solana: "mock",
      solanaStats: "mock",
      leaderboard: "mock",
      holders: "mock",
    });
    expect(snapshot.leaderboard?.source).toBe("mock");
    expect(snapshot.leaderboard?.daily).toBe(true);
    expect(snapshot.leaderboard?.byVolume).toHaveLength(10);
    expect(fetchJupiterOverview).not.toHaveBeenCalled();
    expect(fetchGtPoolOverview).not.toHaveBeenCalled();
    expect(fetchKrakenSol).not.toHaveBeenCalled();
    expect(fetchCoinbaseSol).not.toHaveBeenCalled();
    expect(fetchJupiterSol).not.toHaveBeenCalled();
    expect(fetchCoinPaprikaSolStats).not.toHaveBeenCalled();
    expect(fetchPoolSignatures).not.toHaveBeenCalled();
  });
});

describe("getMarketSnapshot — cache", () => {
  it("serves stale cached price data with warnings when upstreams start failing", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      setupHappyPath();
      const first = await getMarketSnapshot({ nowMs: NOW_MS });
      expect(first.token.priceUsd).toBe(0.0017626);

      // Beyond the 45s price TTL.
      vi.setSystemTime(NOW_MS + 180_000);
      vi.mocked(fetchJupiterOverview).mockRejectedValue(new Error("Jupiter down"));
      vi.mocked(fetchJupiterSol).mockRejectedValue(new Error("Jupiter down"));

      const second = await getMarketSnapshot({ nowMs: NOW_MS + 180_000 });
      expect(second.meta.sources).toEqual({
        overview: "jupiter",
        solana: "jupiter",
        solanaStats: "jupiter",
        leaderboard: null,
        holders: null,
      });
      expect(second.meta.warnings).toContain("Jupiter 暂时不可用，代币价格正在使用缓存数据。");
      expect(second.meta.warnings).toContain(
        "Jupiter 暂时不可用，SOL 价格与 24 小时指标正在使用缓存数据。",
      );
      expect(second.token.priceUsd).toBe(0.0017626);
      expect(second.solana?.priceUsd).toBe(61.25);
      expect(second.solana?.marketCapUsd).toBe(SOL_STATS.marketCapUsd);
      expect(fetchKrakenSol).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the persisted daily snapshot for the rest of the 08:00 day", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW_MS);
      const db = openDb();
      await insertTradeScans(
        db,
        POOL,
        [chainTrade("t-1", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 10)],
        iso(NOW_MS),
      );
      setupHappyPath();

      const first = await getMarketSnapshot({ nowMs: NOW_MS, db });
      expect(first.leaderboard?.tradeCount).toBe(1);

      // New trades keep arriving in D1 during the day, but the 08:00 snapshot
      // is settled once and reused even after the isolate cache expires.
      await insertTradeScans(
        db,
        POOL,
        [chainTrade("t-2", BOUNDARY_SEC - 1_800, WALLET_B, "sell", 5)],
        iso(NOW_MS + 60_000),
      );
      vi.setSystemTime(NOW_MS + 6 * 60_000);

      const second = await getMarketSnapshot({ nowMs: NOW_MS + 6 * 60_000, db });
      expect(second.leaderboard?.tradeCount).toBe(1);
      expect(second.leaderboard?.totalVolumeUsd).toBeCloseTo(10 * 61.25, 6);
      expect(second.leaderboard?.asOf).toBe(BOUNDARY_ISO);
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
});

describe("getMarketSnapshot — daily 08:00 leaderboards from D1", () => {
  it("serves the 24h board from the daily snapshot scaled by the current SOL price without calling RPC", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        chainTrade("t-old", dayAgo(2), WALLET_C, "buy", 1),
        chainTrade("t-1", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 10),
        chainTrade("t-2", BOUNDARY_SEC - 7_200, WALLET_B, "sell", 5),
        chainTrade("t-after", BOUNDARY_SEC + 60, WALLET_C, "buy", 100),
      ],
      iso(NOW_MS),
    );
    setupHappyPath();

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db });
    expect(snapshot.meta.leaderboardRange).toBe("24h");
    expect(snapshot.meta.warnings).toEqual([]);
    expect(snapshot.meta.sources).toEqual({
      overview: "jupiter",
      solana: "jupiter",
      solanaStats: "jupiter",
      leaderboard: "solana-rpc",
      holders: "solana-rpc",
    });

    const board = snapshot.leaderboard;
    expect(board).not.toBeNull();
    if (!board) return;
    expect(board).toMatchObject({
      source: "solana-rpc",
      windowKey: "24h",
      windowLabel: "近 24 小时",
      windowSeconds: 86_400,
      daily: true,
      complete: true,
      asOf: BOUNDARY_ISO,
      tradeCount: 2,
      walletCount: 2,
      limit: 10,
      truncated: false,
    });
    expect(board.totalVolumeUsd).toBeCloseTo(15 * 61.25, 6);
    expect(board.totalBuyVolumeUsd).toBeCloseTo(10 * 61.25, 6);
    expect(board.totalSellVolumeUsd).toBeCloseTo(5 * 61.25, 6);
    expect(board.byVolume.map((entry) => entry.address)).toEqual([WALLET_A, WALLET_B]);
    expect(board.coverageFrom).toBe(iso(BOUNDARY_SEC - 7_200));
    expect(board.coverageTo).toBe(iso(BOUNDARY_SEC - 3_600));

    // API requests never touch the RPC: trades come from D1 only.
    expect(fetchPoolSignatures).not.toHaveBeenCalled();
    expect(fetchPoolTransactions).not.toHaveBeenCalled();
    expect(fetchGtPoolOverview).not.toHaveBeenCalled();

    const { results } = await db
      .prepare(
        "SELECT range_key, as_of FROM market_leaderboard_snapshots WHERE pool_address = ?1 ORDER BY range_key",
      )
      .bind(POOL)
      .all<{ range_key: string; as_of: string }>();
    expect(results).toEqual([
      { range_key: "24h", as_of: BOUNDARY_ISO },
      { range_key: "30d", as_of: BOUNDARY_ISO },
      { range_key: "7d", as_of: BOUNDARY_ISO },
    ]);
  });

  it("serves every window from its own daily snapshot with independent windows", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        chainTrade("t-1", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 10),
        chainTrade("t-5d", dayAgo(5), WALLET_B, "sell", 3),
        chainTrade("t-20d", dayAgo(20), WALLET_A, "buy", 4),
      ],
      iso(NOW_MS),
    );
    setupHappyPath();

    const expected = [
      ["24h", 1, 10],
      ["7d", 2, 13],
      ["30d", 3, 17],
    ] as const;
    for (const [range, tradeCount, solVolume] of expected) {
      const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db, range });
      const board = snapshot.leaderboard;
      expect(board, range).not.toBeNull();
      if (!board) continue;
      expect(board.windowKey).toBe(range);
      expect(board.asOf).toBe(BOUNDARY_ISO);
      expect(board.daily).toBe(true);
      expect(board.tradeCount, range).toBe(tradeCount);
      expect(board.totalVolumeUsd, range).toBeCloseTo(solVolume * 61.25, 6);
      expect(fetchPoolSignatures).not.toHaveBeenCalled();
    }

    // The 08:00 snapshot only knows history back to the oldest D1 row, so the
    // 30-day window flags itself as incomplete until a full month has accrued.
    const month = await getMarketSnapshot({ nowMs: NOW_MS, db, range: "30d" });
    expect(month.leaderboard?.complete).toBe(false);
    expect(
      month.meta.warnings.some((warning) =>
        warning.includes("近 1 个月龙虎榜的链上成交历史仍在累积"),
      ),
    ).toBe(true);
  });

  it("warns when D1 trade history does not cover the requested window", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [chainTrade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2)],
      iso(NOW_MS),
    );
    setupHappyPath();

    const month = await getMarketSnapshot({ nowMs: NOW_MS, db, range: "30d" });
    expect(month.leaderboard?.windowKey).toBe("30d");
    expect(month.leaderboard?.complete).toBe(false);
    expect(month.leaderboard?.tradeCount).toBe(1);
    expect(
      month.meta.warnings.some(
        (warning) =>
          warning.includes("近 1 个月龙虎榜的链上成交历史仍在累积") &&
          warning.includes("已覆盖"),
      ),
    ).toBe(true);

    const day = await getMarketSnapshot({ nowMs: NOW_MS, db });
    expect(day.leaderboard?.complete).toBe(false);
    expect(
      day.meta.warnings.some((warning) =>
        warning.includes("近 24 小时龙虎榜的链上成交历史仍在累积"),
      ),
    ).toBe(true);
  });

  it("returns an unavailable board with a warning when D1 fails", async () => {
    setupHappyPath();
    const brokenDb = {
      prepare() {
        throw new Error("D1 down");
      },
    } as unknown as D1DatabaseLike;

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db: brokenDb, range: "7d" });

    expect(snapshot.leaderboard).toBeNull();
    expect(snapshot.meta.sources.leaderboard).toBeNull();
    expect(snapshot.holders).toBeNull();
    expect(snapshot.meta.sources.holders).toBeNull();
    expect(
      snapshot.meta.warnings.some((warning) => warning.includes("近 7 天龙虎榜数据暂不可用")),
    ).toBe(true);
    expect(
      snapshot.meta.warnings.some((warning) => warning.includes("V2EX 持有龙虎榜数据暂不可用")),
    ).toBe(true);
    expect(snapshot.token.priceUsd).toBe(0.0017626);
    expect(fetchPoolSignatures).not.toHaveBeenCalled();
  });

  it("returns null with a warning when D1 is not bound", async () => {
    setupHappyPath();

    for (const range of ["24h", "30d"] as const) {
      const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, range });
      expect(snapshot.meta.leaderboardRange).toBe(range);
      expect(snapshot.leaderboard).toBeNull();
      expect(snapshot.meta.sources.leaderboard).toBeNull();
      expect(
        snapshot.meta.warnings.some(
          (warning) => warning.includes("龙虎榜需要 D1") && warning.includes("未绑定 D1"),
        ),
      ).toBe(true);
      expect(snapshot.token.priceUsd).toBe(0.0017626);
      expect(fetchPoolSignatures).not.toHaveBeenCalled();
    }
  });

  it("returns null with a warning when no SOL price is available for USD conversion", async () => {
    const db = openDb();
    setupHappyPath();
    vi.mocked(fetchJupiterOverview).mockResolvedValue(makeOverview({ priceSol: null }));
    vi.mocked(fetchJupiterSol).mockRejectedValue(new ProviderError("jupiter", "jupiter down"));
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken down"));
    vi.mocked(fetchCoinbaseSol).mockRejectedValue(new ProviderError("coinbase", "coinbase down"));
    vi.mocked(fetchCoinPaprikaSolStats).mockResolvedValue(SOL_STATS);

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db, range: "30d" });

    expect(snapshot.leaderboard).toBeNull();
    expect(snapshot.solana).toBeNull();
    expect(
      snapshot.meta.warnings.some((warning) =>
        warning.includes("缺少 SOL 价格，无法折算近 1 个月龙虎榜"),
      ),
    ).toBe(true);
  });

  it("returns an empty board with warnings when no trades were captured", async () => {
    const db = openDb();
    setupHappyPath();

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db });

    expect(snapshot.leaderboard).not.toBeNull();
    expect(snapshot.leaderboard?.walletCount).toBe(0);
    expect(snapshot.leaderboard?.tradeCount).toBe(0);
    expect(snapshot.leaderboard?.complete).toBe(false);
    expect(snapshot.leaderboard?.byVolume).toEqual([]);
    expect(snapshot.leaderboard?.byBuy).toEqual([]);
    expect(snapshot.leaderboard?.bySell).toEqual([]);
    expect(snapshot.meta.sources.leaderboard).toBe("solana-rpc");
    expect(snapshot.meta.warnings.some((w) => w.includes("暂无捕获到的主池成交记录"))).toBe(true);
    expect(
      snapshot.meta.warnings.some((w) => w.includes("近 24 小时龙虎榜的链上成交历史仍在累积")),
    ).toBe(true);
  });

  it("derives the SOL/USD price from the token overview when SOL spot sources fail", async () => {
    const db = openDb();
    await insertTradeScans(
      db,
      POOL,
      [
        chainTrade("t-1", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 10),
        chainTrade("t-2", BOUNDARY_SEC - 7_200, WALLET_B, "sell", 5),
      ],
      iso(NOW_MS),
    );
    setupHappyPath();
    vi.mocked(fetchJupiterSol).mockRejectedValue(new ProviderError("jupiter", "jupiter down"));
    vi.mocked(fetchKrakenSol).mockRejectedValue(new ProviderError("kraken", "kraken down"));
    vi.mocked(fetchCoinbaseSol).mockRejectedValue(new ProviderError("coinbase", "coinbase down"));
    vi.mocked(fetchCoinPaprikaSolStats).mockResolvedValue(SOL_STATS);

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db });

    const solFromOverview = 0.0017626 / 0.0000288;
    expect(snapshot.solana).toBeNull();
    expect(snapshot.meta.sources.leaderboard).toBe("solana-rpc");
    expect(snapshot.leaderboard?.totalVolumeUsd).toBeCloseTo(15 * solFromOverview, 6);
  });

  it("relabels the demo snapshot for the requested range in mock mode", async () => {
    vi.stubEnv("MARKET_DATA_MODE", "mock");

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, range: "30d" });

    expect(snapshot.meta.mock).toBe(true);
    expect(snapshot.meta.leaderboardRange).toBe("30d");
    expect(snapshot.leaderboard?.windowKey).toBe("30d");
    expect(snapshot.leaderboard?.windowLabel).toBe("近 1 个月");
    expect(snapshot.leaderboard?.daily).toBe(true);
    expect(snapshot.leaderboard?.asOf).toBe(BOUNDARY_ISO);
    expect(fetchJupiterOverview).not.toHaveBeenCalled();
  });
});

describe("getMarketSnapshot — V2EX holder leaderboard from D1", () => {
  it("builds the top-100 bound-wallet holder board scaled by current prices without RPC", async () => {
    const db = openDb();
    for (const [wallet, username] of [
      [WALLET_A, "alice"],
      [WALLET_B, "bob"],
      [WALLET_C, "carol"],
    ] as const) {
      await upsertBoundWallet(db, {
        walletAddress: wallet,
        username,
        nowIso: "2026-12-01T00:00:00.000Z",
      });
    }
    await saveWalletBalance(db, WALLET_A, 1_000, iso(NOW_MS / 1000 - 120));
    await saveWalletBalance(db, WALLET_B, 4_000, iso(NOW_MS / 1000 - 60));
    await saveWalletBalance(db, WALLET_C, 0, iso(NOW_MS / 1000 - 30));
    setupHappyPath();

    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS, db });

    expect(snapshot.meta.sources.holders).toBe("solana-rpc");
    const holders = snapshot.holders;
    expect(holders).not.toBeNull();
    if (!holders) return;
    expect(holders).toMatchObject({
      limit: HOLDER_LIMIT,
      asOf: BOUNDARY_ISO,
      daily: true,
      boundWalletCount: 3,
      holderCount: 2,
      totalTokenAmount: 5_000,
      updatedAt: iso(NOW_MS / 1000 - 30),
      source: "solana-rpc",
    });
    expect(holders.entries.map((entry) => [entry.rank, entry.username, entry.address])).toEqual([
      [1, "bob", WALLET_B],
      [2, "alice", WALLET_A],
    ]);
    expect(holders.entries[0]?.valueUsd).toBeCloseTo(4_000 * 0.0017626, 9);
    expect(holders.entries[0]?.valueSol).toBeCloseTo(4_000 * 0.0000288, 12);
    expect(holders.totalValueUsd).toBeCloseTo(5_000 * 0.0017626, 9);
    expect(fetchPoolSignatures).not.toHaveBeenCalled();
    expect(fetchPoolTransactions).not.toHaveBeenCalled();
  });

  it("returns null holders with a warning when D1 is not bound", async () => {
    setupHappyPath();
    const snapshot = await getMarketSnapshot({ nowMs: NOW_MS });

    expect(snapshot.holders).toBeNull();
    expect(snapshot.meta.sources.holders).toBeNull();
    expect(
      snapshot.meta.warnings.some(
        (warning) =>
          warning.includes("V2EX 持有龙虎榜需要 D1") && warning.includes("未绑定 D1"),
      ),
    ).toBe(true);
    expect(snapshot.token.priceUsd).toBe(0.0017626);
  });
});
