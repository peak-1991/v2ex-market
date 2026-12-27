import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { formatDateTime } from "../format";
import { cached } from "./cache";
import {
  CACHE_STALE_MS,
  CACHE_TTL_MS,
  SOL_STATS_CACHE_TTL_MS,
  getLeaderboardRange,
  getRuntimeConfig,
  type LeaderboardRangeConfig,
  type RuntimeConfig,
} from "./config";
import { fetchGtPoolOverview } from "./geckoterminal";
import { loadHolderLeaderboard } from "./holders";
import { shortError } from "./http";
import { fetchJupiterOverview, fetchJupiterSol } from "./jupiter";
import { loadDailyLeaderboard } from "./leaderboard-snapshots";
import { getMockSnapshot } from "./mock";
import {
  fetchCoinbaseSol,
  fetchCoinPaprikaSolStats,
  fetchKrakenSol,
  type SolanaMarketStats,
} from "./solana";
import type {
  HolderLeaderboard,
  Leaderboard,
  LeaderboardRangeKey,
  MarketSnapshot,
  ProviderId,
  SnapshotSources,
  SolanaPrice,
  SolanaSpotPrice,
  TokenOverview,
} from "./types";

const LIVE_CACHE = { ttlMs: CACHE_TTL_MS, staleMs: CACHE_STALE_MS };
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
    const result = await cached(`jup:overview:${cfg.mint}:${cfg.pool}`, LIVE_CACHE, () =>
      fetchJupiterOverview(cfg.mint, cfg.pool),
    );
    if (result.stale) {
      warnings.push("Jupiter 暂时不可用，代币价格正在使用缓存数据。");
    }
    return { data: result.value, source: "jupiter", stale: result.stale, warnings };
  } catch (jupError) {
    warnings.push(`Jupiter 暂不可用，已切换至 GeckoTerminal 价格（${shortError(jupError)}）。`);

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
        details: [shortError(jupError), shortError(gtError)],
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

interface LoadedSolanaStats {
  data: SolanaMarketStats | null;
  source: ProviderId | null;
  stale: boolean;
  warnings: string[];
  error: unknown;
}

/**
 * Fallback SOL 24h stats loader, used only when Jupiter's SOL quote fails:
 * CoinPaprika.
 */
async function loadSolanaStats(): Promise<LoadedSolanaStats> {
  const warnings: string[] = [];

  try {
    const result = await cached("sol:coinpaprika:stats", SOL_STATS_CACHE, () =>
      fetchCoinPaprikaSolStats(),
    );
    if (result.stale) {
      warnings.push("CoinPaprika 暂时不可用，SOL 24 小时涨跌与市值正在使用缓存数据。");
    }
    return {
      data: result.value,
      source: "coinpaprika",
      stale: result.stale,
      warnings,
      error: null,
    };
  } catch (cpError) {
    return { data: null, source: null, stale: false, warnings, error: cpError };
  }
}

async function loadSolana(): Promise<LoadedSolana> {
  // Jupiter's token search returns the SOL/USD spot price together with its
  // 24h change and market cap, so one cached call covers all SOL market data.
  // Kraken/Coinbase and CoinPaprika are only fallbacks when Jupiter itself is
  // unavailable.
  const warnings: string[] = [];

  try {
    const result = await cached("sol:jupiter", LIVE_CACHE, () => fetchJupiterSol());
    if (result.stale) {
      warnings.push("Jupiter 暂时不可用，SOL 价格与 24 小时指标正在使用缓存数据。");
    }
    const value = result.value;
    return {
      data: {
        priceUsd: value.priceUsd,
        source: "jupiter",
        change24hPct: value.change24hPct,
        marketCapUsd: value.marketCapUsd,
      },
      source: "jupiter",
      statsSource: "jupiter",
      stale: result.stale,
      warnings,
    };
  } catch (jupError) {
    warnings.push(
      `Jupiter SOL 行情暂不可用，已切换至 Kraken / Coinbase 与 CoinPaprika（${shortError(jupError)}）。`,
    );
  }

  const statsPromise = loadSolanaStats();
  const spot = await loadSolanaSpot();
  warnings.push(...spot.warnings);
  const stats = await statsPromise;
  warnings.push(...stats.warnings);

  if (!spot.data) {
    return { data: null, source: null, statsSource: null, stale: false, warnings };
  }

  if (!stats.data) {
    warnings.push(`SOL 24 小时涨跌与市值暂不可用（${shortError(stats.error)}）。`);
  }

  return {
    data: {
      ...spot.data,
      change24hPct: stats.data?.change24hPct ?? null,
      marketCapUsd: stats.data?.marketCapUsd ?? null,
    },
    source: spot.source,
    statsSource: stats.data ? stats.source : null,
    stale: spot.stale,
    warnings,
  };
}

function requireOverview(
  result: PromiseSettledResult<Loaded<TokenOverview>>,
): Loaded<TokenOverview> {
  if (result.status === "rejected") {
    const reason: unknown = result.reason;
    if (reason instanceof MarketDataError) throw reason;
    throw new MarketDataError("行情数据暂时不可用，请稍后重试。", {
      details: [shortError(reason)],
      cause: reason,
    });
  }
  return result.value;
}

function unwrapSolana(result: PromiseSettledResult<LoadedSolana>): LoadedSolana {
  return result.status === "fulfilled"
    ? result.value
    : {
        data: null,
        source: null,
        statsSource: null,
        stale: false,
        warnings: [`SOL 价格暂不可用（${shortError(result.reason)}）。`],
      };
}

function assembleSnapshot(params: {
  overview: Loaded<TokenOverview>;
  solana: LoadedSolana;
  leaderboard: LoadedNullable<Leaderboard>;
  holders: LoadedNullable<HolderLeaderboard>;
  nowMs: number;
  range: LeaderboardRangeKey;
}): MarketSnapshot {
  const {
    overview,
    solana: solanaLoaded,
    leaderboard: leaderboardLoaded,
    holders: holdersLoaded,
    nowMs,
    range,
  } = params;
  const warnings = [
    ...overview.warnings,
    ...solanaLoaded.warnings,
    ...leaderboardLoaded.warnings,
    ...holdersLoaded.warnings,
  ];
  const token: TokenOverview = {
    ...overview.data,
    primaryPool: { ...overview.data.primaryPool },
  };
  const solana = solanaLoaded.data ? { ...solanaLoaded.data } : null;
  const leaderboard = leaderboardLoaded.data ? { ...leaderboardLoaded.data } : null;
  const holders = holdersLoaded.data
    ? {
        ...holdersLoaded.data,
        entries: holdersLoaded.data.entries.map((entry) => ({ ...entry })),
      }
    : null;

  if (token.priceSol == null && solana && solana.priceUsd > 0) {
    token.priceSol = token.priceUsd / solana.priceUsd;
    token.primaryPool.priceSol = token.priceSol;
  }

  const sources: SnapshotSources = {
    overview: overview.source,
    solana: solanaLoaded.source,
    solanaStats: solanaLoaded.statsSource,
    leaderboard: leaderboard?.source ?? null,
    holders: holders?.source ?? null,
  };

  return {
    token,
    solana,
    leaderboard,
    holders,
    meta: {
      generatedAt: new Date(nowMs).toISOString(),
      leaderboardRange: range,
      sources,
      warnings: [...new Set(warnings)],
      mock: false,
    },
  };
}

/**
 * Leaderboard for any window from D1 daily snapshots. No Solana RPC call is
 * made while serving a request: trades are synced into D1 by the background
 * chain sync (`chain-sync.ts`), and the snapshot is settled lazily at the
 * 08:00 Beijing boundary from those trades.
 *
 * The snapshot itself is SOL-denominated; USD values use the current SOL
 * price so ordering stays fixed at the 08:00 settlement while amounts follow
 * the market like the rest of the page.
 */
async function loadDailyRangeLeaderboard(
  cfg: RuntimeConfig,
  db: D1DatabaseLike,
  range: LeaderboardRangeConfig,
  nowMs: number,
  solPriceUsd: number | null,
): Promise<LoadedNullable<Leaderboard>> {
  const warnings: string[] = [];

  if (solPriceUsd === null || !(solPriceUsd > 0)) {
    return {
      data: null,
      source: null,
      stale: false,
      warnings: [`缺少 SOL 价格，无法折算${range.label}龙虎榜 USD 成交额，请稍后重试。`],
    };
  }

  let board: Leaderboard | null = null;
  try {
    board = await loadDailyLeaderboard(db, cfg.pool, range.key, solPriceUsd, nowMs);
  } catch (error) {
    warnings.push(`${range.label}龙虎榜数据暂不可用（${shortError(error)}）。`);
  }
  if (!board) {
    if (warnings.length === 0) warnings.push(`${range.label}龙虎榜快照暂不可用。`);
    return { data: null, source: null, stale: false, warnings };
  }

  if (board.complete === false) {
    warnings.push(
      `${range.label}龙虎榜的链上成交历史仍在累积${
        board.coverageFrom ? `（已覆盖 ${formatDateTime(board.coverageFrom)} 起）` : ""
      }，数据尚不完整。`,
    );
  }
  if (board.tradeCount === 0) {
    warnings.push(`${range.label}暂无捕获到的主池成交记录，龙虎榜暂无数据。`);
  }

  return { data: board, source: "solana-rpc", stale: false, warnings };
}

/**
 * $V2EX holder leaderboard for bound V2EX wallets. Reads only the D1 daily
 * 08:00 snapshot (computed from the balance cache refreshed by the background
 * cron); USD / SOL values use the current prices like the rest of the page.
 * Any D1 error degrades to null + warning without affecting prices or the
 * trade leaderboards.
 */
async function loadHolderBoard(
  cfg: RuntimeConfig,
  db: D1DatabaseLike,
  priceUsd: number,
  priceSol: number | null,
  nowMs: number,
): Promise<LoadedNullable<HolderLeaderboard>> {
  try {
    const board = await loadHolderLeaderboard(db, cfg.mint, priceUsd, priceSol, nowMs);
    return { data: board, source: "solana-rpc", stale: false, warnings: [] };
  } catch (error) {
    return {
      data: null,
      source: null,
      stale: false,
      warnings: [`V2EX 持有龙虎榜数据暂不可用（${shortError(error)}）。`],
    };
  }
}

export interface MarketSnapshotOptions {
  nowMs?: number;
  /** D1 binding; every leaderboard window is a daily 08:00 snapshot from D1. */
  db?: D1DatabaseLike | null;
  /**
   * Leaderboard window (24h / 7d / 30d). All windows are settled daily at
   * 08:00 Beijing time from the daily D1 aggregates; without D1 the
   * leaderboard stays null with a warning.
   */
  range?: LeaderboardRangeKey;
}

export async function getMarketSnapshot(
  options?: MarketSnapshotOptions,
): Promise<MarketSnapshot> {
  const cfg = getRuntimeConfig();
  const nowMs = options?.nowMs ?? Date.now();
  const range = getLeaderboardRange(options?.range);

  if (cfg.mock) return getMockSnapshot(nowMs, range.key);

  const [overviewResult, solanaResult] = await Promise.allSettled([
    loadOverview(cfg),
    loadSolana(),
  ]);
  const overview = requireOverview(overviewResult);
  const solanaLoaded = unwrapSolana(solanaResult);

  const solPriceUsd =
    solanaLoaded.data?.priceUsd ??
    (overview.data.priceSol && overview.data.priceSol > 0
      ? overview.data.priceUsd / overview.data.priceSol
      : null);

  const holderLeaderboardPromise: Promise<LoadedNullable<HolderLeaderboard>> = options?.db
    ? loadHolderBoard(
        cfg,
        options.db,
        overview.data.priceUsd,
        overview.data.priceSol ??
          (solPriceUsd && solPriceUsd > 0
            ? overview.data.priceUsd / solPriceUsd
            : null),
        nowMs,
      )
    : Promise.resolve({
        data: null,
        source: null,
        stale: false,
        warnings: [
          "V2EX 持有龙虎榜需要 D1 保存的绑定钱包余额，当前环境未绑定 D1，暂无榜单数据。",
        ],
      });

  const [leaderboardLoaded, holdersLoaded] = await Promise.all([
    options?.db
      ? loadDailyRangeLeaderboard(cfg, options.db, range, nowMs, solPriceUsd)
      : Promise.resolve<LoadedNullable<Leaderboard>>({
          data: null,
          source: null,
          stale: false,
          warnings: [
            `${range.label}龙虎榜需要 D1 保存的成交历史，当前环境未绑定 D1，暂无榜单数据。`,
          ],
        }),
    holderLeaderboardPromise,
  ]);

  return assembleSnapshot({
    overview,
    solana: solanaLoaded,
    leaderboard: leaderboardLoaded,
    holders: holdersLoaded,
    nowMs,
    range: range.key,
  });
}
