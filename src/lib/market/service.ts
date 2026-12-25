import { cached } from "./cache";
import {
  CACHE_STALE_MS,
  CACHE_TTL_MS,
  LEADERBOARD_CACHE_TTL_MS,
  getRuntimeConfig,
  type RuntimeConfig,
} from "./config";
import { fetchDexScreenerOverview } from "./dexscreener";
import { fetchGtPoolOverview, fetchGtTrades, type RawTrade } from "./geckoterminal";
import { shortError } from "./http";
import { buildLeaderboard } from "./leaderboard";
import { getMockSnapshot } from "./mock";
import { fetchCoinbaseSol, fetchKrakenSol } from "./solana";
import type {
  Leaderboard,
  MarketSnapshot,
  ProviderId,
  SnapshotSources,
  SolanaPrice,
  TokenOverview,
} from "./types";

const LIVE_CACHE = { ttlMs: CACHE_TTL_MS, staleMs: CACHE_STALE_MS };
const LEADERBOARD_CACHE = { ttlMs: LEADERBOARD_CACHE_TTL_MS, staleMs: CACHE_STALE_MS };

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

async function loadSolana(): Promise<LoadedNullable<SolanaPrice>> {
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
  const solanaLoaded: LoadedNullable<SolanaPrice> =
    solanaResult.status === "fulfilled"
      ? solanaResult.value
      : {
          data: null,
          source: null,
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
    solana: solana?.source ?? null,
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
