import { cached } from "./cache";
import {
  CACHE_STALE_MS,
  CACHE_TTL_MS,
  LEADERBOARD_CACHE_TTL_MS,
  SOL_STATS_CACHE_TTL_MS,
  getRuntimeConfig,
  type RuntimeConfig,
} from "./config";
import { fetchDexScreenerOverview } from "./dexscreener";
import { fetchGtPoolOverview, fetchGtTrades, type RawTrade } from "./geckoterminal";
import { shortError } from "./http";
import { buildLeaderboard } from "./leaderboard";
import { getMockSnapshot } from "./mock";
import {
  fetchCoinbaseSol,
  fetchCoinGeckoSolStats,
  fetchKrakenSol,
  type SolanaMarketStats,
} from "./solana";
import type {
  Leaderboard,
  MarketSnapshot,
  ProviderId,
  SnapshotSources,
  SolanaPrice,
  SolanaSpotPrice,
  TokenOverview,
} from "./types";

const LIVE_CACHE = { ttlMs: CACHE_TTL_MS, staleMs: CACHE_STALE_MS };
const LEADERBOARD_CACHE = { ttlMs: LEADERBOARD_CACHE_TTL_MS, staleMs: CACHE_STALE_MS };
const SOL_STATS_CACHE = { ttlMs: SOL_STATS_CACHE_TTL_MS, staleMs: CACHE_STALE_MS };

export class MarketDataError extends Error {
  readonly code: string;
  readonly details: string[];

  constructor(
    message: string,
    options?: { code?: string; details?: string[]; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "MarketDataError";
    this.code = options?.code ?? "UPSTREAM_UNAVAILABLE";
    this.details = options?.details ?? [];
  }
}

interface Loaded<T> {
  data: T;
  source: ProviderId;
  stale: boolean;
  warnings: string[];
}

interface LoadedNullable<T> {
  data: T | null;
  source: ProviderId | null;
  stale: boolean;
  warnings: string[];
}

interface LoadedSolana extends LoadedNullable<SolanaPrice> {
  statsSource: ProviderId | null;
}

async function loadOverview(cfg: RuntimeConfig): Promise<Loaded<TokenOverview>> {
  const warnings: string[] = [];

  try {
    const result = await cached(`ds:overview:${cfg.mint}:${cfg.pool}`, LIVE_CACHE, () =>
      fetchDexScreenerOverview(cfg.mint, cfg.pool),
    );
    if (result.stale) {
      warnings.push("DexScreener 暂时不可用，代币价格正在使用缓存数据。");
    }
    return { data: result.value, source: "dexscreener", stale: result.stale, warnings };
  } catch (dsError) {
    warnings.push(`DexScreener 暂不可用，已切换至 GeckoTerminal 价格（${shortError(dsError)}）。`);

    try {
      const result = await cached(`gt:overview:${cfg.mint}:${cfg.pool}`, LIVE_CACHE, () =>
        fetchGtPoolOverview(cfg.mint, cfg.pool),
      );
      if (result.stale) {
        warnings.push("GeckoTerminal 暂时不可用，代币价格正在使用缓存数据。");
      }
      return {
        data: result.value,
        source: "geckoterminal",
        stale: result.stale,
        warnings,
      };
    } catch (gtError) {
      throw new MarketDataError("行情数据源均不可用", {
        details: [shortError(dsError), shortError(gtError)],
        cause: gtError,
      });
    }
  }
}

async function loadSolanaSpot(): Promise<{
  data: SolanaSpotPrice | null;
  source: ProviderId | null;
  stale: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];

  try {
    const result = await cached("sol:kraken", LIVE_CACHE, () => fetchKrakenSol());
    if (result.stale) {
      warnings.push("Kraken 暂时不可用，SOL 价格正在使用缓存数据。");
    }
    return { data: result.value, source: "kraken", stale: result.stale, warnings };
  } catch (krakenError) {
    warnings.push(`Kraken 暂不可用，SOL 价格已切换至 Coinbase（${shortError(krakenError)}）。`);

    try {
      const result = await cached("sol:coinbase", LIVE_CACHE, () => fetchCoinbaseSol());
      if (result.stale) {
        warnings.push("Coinbase 暂时不可用，SOL 价格正在使用缓存数据。");
      }
      return { data: result.value, source: "coinbase", stale: result.stale, warnings };
    } catch (coinbaseError) {
      warnings.push(
        `SOL 价格暂不可用（${shortError(krakenError)}；${shortError(coinbaseError)}）。`,
      );
      return { data: null, source: null, stale: false, warnings };
    }
  }
}

async function loadSolana(): Promise<LoadedSolana> {
  // Spot price and the slower-moving 24h stats are fetched independently so a
  // CoinGecko failure degrades only the stats, never the SOL price.
  const statsPromise = (async (): Promise<{
    data: SolanaMarketStats | null;
    stale: boolean;
    error: unknown;
  }> => {
    try {
      const result = await cached("sol:coingecko:stats", SOL_STATS_CACHE, () =>
        fetchCoinGeckoSolStats(),
      );
      return { data: result.value, stale: result.stale, error: null };
    } catch (error) {
      return { data: null, stale: false, error };
    }
  })();

  const spot = await loadSolanaSpot();
  const warnings = [...spot.warnings];
  const stats = await statsPromise;

  if (!spot.data) {
    return { data: null, source: null, statsSource: null, stale: false, warnings };
  }

  if (!stats.data) {
    warnings.push(`SOL 24 小时涨跌与市值暂不可用（${shortError(stats.error)}）。`);
  } else if (stats.stale) {
    warnings.push("CoinGecko 暂时不可用，SOL 24 小时涨跌与市值正在使用缓存数据。");
  }

  return {
    data: {
      ...spot.data,
      change24hPct: stats.data?.change24hPct ?? null,
      marketCapUsd: stats.data?.marketCapUsd ?? null,
    },
    source: spot.source,
    statsSource: stats.data ? "coingecko" : null,
    stale: spot.stale,
    warnings,
  };
}

async function loadLeaderboard(cfg: RuntimeConfig): Promise<LoadedNullable<Leaderboard>> {
  const warnings: string[] = [];

  try {
    const result = await cached<RawTrade[]>(`gt:trades:${cfg.pool}`, LEADERBOARD_CACHE, () =>
      fetchGtTrades(cfg.pool),
    );
    if (result.stale) {
      warnings.push("GeckoTerminal 暂时不可用，龙虎榜正在使用缓存数据。");
    }

    const board = buildLeaderboard(result.value, { source: "geckoterminal" });
    if (board.truncated) {
      warnings.push("近 24 小时成交笔数达到上游上限（300 笔），龙虎榜仅统计最近 300 笔交易。");
    }
    if (board.tradeCount === 0) {
      warnings.push("近 24 小时暂无捕获到的主池成交记录，龙虎榜暂无数据。");
    }
    return { data: board, source: "geckoterminal", stale: result.stale, warnings };
  } catch (error) {
    warnings.push(`龙虎榜数据暂不可用（${shortError(error)}）。`);
    return { data: null, source: null, stale: false, warnings };
  }
}

export async function getMarketSnapshot(options?: {
  nowMs?: number;
}): Promise<MarketSnapshot> {
  const cfg = getRuntimeConfig();
  const nowMs = options?.nowMs ?? Date.now();

  if (cfg.mock) return getMockSnapshot(nowMs);

  const [overviewResult, solanaResult, leaderboardResult] = await Promise.allSettled([
    loadOverview(cfg),
    loadSolana(),
    loadLeaderboard(cfg),
  ]);

  if (overviewResult.status === "rejected") {
    const reason: unknown = overviewResult.reason;
    if (reason instanceof MarketDataError) throw reason;
    throw new MarketDataError("行情数据暂时不可用，请稍后重试。", {
      details: [shortError(reason)],
      cause: reason,
    });
  }

  const overview = overviewResult.value;
  const solanaLoaded: LoadedSolana =
    solanaResult.status === "fulfilled"
      ? solanaResult.value
      : {
          data: null,
          source: null,
          statsSource: null,
          stale: false,
          warnings: [`SOL 价格暂不可用（${shortError(solanaResult.reason)}）。`],
        };
  const leaderboardLoaded: LoadedNullable<Leaderboard> =
    leaderboardResult.status === "fulfilled"
      ? leaderboardResult.value
      : {
          data: null,
          source: null,
          stale: false,
          warnings: [`龙虎榜数据暂不可用（${shortError(leaderboardResult.reason)}）。`],
        };

  const warnings = [
    ...overview.warnings,
    ...solanaLoaded.warnings,
    ...leaderboardLoaded.warnings,
  ];
  const token: TokenOverview = {
    ...overview.data,
    primaryPool: { ...overview.data.primaryPool },
  };
  const solana = solanaLoaded.data ? { ...solanaLoaded.data } : null;
  const leaderboard = leaderboardLoaded.data ? { ...leaderboardLoaded.data } : null;

  if (token.priceSol == null && solana && solana.priceUsd > 0) {
    token.priceSol = token.priceUsd / solana.priceUsd;
    token.primaryPool.priceSol = token.priceSol;
  }

  const sources: SnapshotSources = {
    overview: overview.source,
    solana: solanaLoaded.source,
    solanaStats: solanaLoaded.statsSource,
    leaderboard: leaderboard?.source ?? null,
  };

  return {
    token,
    solana,
    leaderboard,
    meta: {
      generatedAt: new Date(nowMs).toISOString(),
      sources,
      warnings: [...new Set(warnings)],
      mock: false,
    },
  };
}
