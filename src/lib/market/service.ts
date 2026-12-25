import type { D1DatabaseLike } from "../v2ex-wallets/d1";
import { formatDateTime } from "../format";
import { cached } from "./cache";
import {
  buildChainLeaderboard,
  loadChainTrades,
  type ChainTradesResult,
} from "./chain-leaderboard";
import {
  CACHE_STALE_MS,
  CACHE_TTL_MS,
  CHAIN_SYNC_CACHE_TTL_MS,
  LEADERBOARD_CACHE_TTL_MS,
  RPC_SIGNATURE_FETCH_LIMIT,
  SOL_STATS_CACHE_TTL_MS,
  getLeaderboardRange,
  getRuntimeConfig,
  type LeaderboardRangeConfig,
  type RuntimeConfig,
} from "./config";
import { fetchGtPoolOverview, fetchGtTrades, type RawTrade } from "./geckoterminal";
import { shortError } from "./http";
import { fetchJupiterOverview, fetchJupiterSol } from "./jupiter";
import { buildLeaderboard } from "./leaderboard";
import { loadDailyLeaderboard } from "./leaderboard-snapshots";
import { getMockSnapshot } from "./mock";
import {
  fetchCoinbaseSol,
  fetchCoinPaprikaSolStats,
  fetchKrakenSol,
  type SolanaMarketStats,
} from "./solana";
import type {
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
const LEADERBOARD_CACHE = { ttlMs: LEADERBOARD_CACHE_TTL_MS, staleMs: CACHE_STALE_MS };
const SOL_STATS_CACHE = { ttlMs: SOL_STATS_CACHE_TTL_MS, staleMs: CACHE_STALE_MS };
/**
 * Shares one chain sync across concurrent requests / poll bursts in an
 * isolate. The sync result is cheap to recompute, so no stale reuse is kept.
 */
const CHAIN_SYNC_CACHE = { ttlMs: CHAIN_SYNC_CACHE_TTL_MS, staleMs: 0 };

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

/**
 * GeckoTerminal leaderboard loader. Kept as the fallback when D1 / Solana RPC
 * is unavailable (and as the path for environments without a D1 binding).
 */
async function loadLeaderboardFromGeckoTerminal(
  cfg: RuntimeConfig,
): Promise<LoadedNullable<Leaderboard>> {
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

function unwrapLeaderboard(
  result: PromiseSettledResult<LoadedNullable<Leaderboard>>,
): LoadedNullable<Leaderboard> {
  return result.status === "fulfilled"
    ? result.value
    : {
        data: null,
        source: null,
        stale: false,
        warnings: [`龙虎榜数据暂不可用（${shortError(result.reason)}）。`],
      };
}

function assembleSnapshot(params: {
  overview: Loaded<TokenOverview>;
  solana: LoadedSolana;
  leaderboard: LoadedNullable<Leaderboard>;
  nowMs: number;
  range: LeaderboardRangeKey;
}): MarketSnapshot {
  const { overview, solana: solanaLoaded, leaderboard: leaderboardLoaded, nowMs, range } = params;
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
      leaderboardRange: range,
      sources,
      warnings: [...new Set(warnings)],
      mock: false,
    },
  };
}

type ChainOutcome =
  | { ok: true; value: ChainTradesResult }
  | { ok: false; error: unknown };

/**
 * Long-range (7d / 30d / 180d / 365d) leaderboard from D1 daily snapshots.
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
  chain: ChainOutcome,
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

  if (!chain.ok) {
    warnings.push(
      `链上 RPC 暂不可用，${range.label}龙虎榜来自 D1 每日 08:00 快照（${shortError(chain.error)}）。`,
    );
  } else {
    if (chain.value.syncError) {
      warnings.push(
        `链上 RPC 同步失败，${range.label}龙虎榜基于已缓存的链上成交（${chain.value.syncError}）。`,
      );
    }
    if (chain.value.remaining > 0) {
      warnings.push(
        `正在同步链上成交，剩余 ${chain.value.remaining} 笔待处理，${range.label}快照可能暂不完整。`,
      );
    }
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
 * Primary leaderboard path when D1 is bound: incremental on-chain sync via
 * free Solana JSON-RPC, cached in D1. The 24h board is live and falls back to
 * GeckoTerminal when the chain sync has no cached trades (e.g. RPC or
 * migration unavailable); longer windows are served from D1 daily 08:00
 * snapshots (see `leaderboard-snapshots.ts`).
 */
async function getSnapshotWithChainLeaderboard(
  cfg: RuntimeConfig,
  db: D1DatabaseLike,
  nowMs: number,
  range: LeaderboardRangeConfig,
): Promise<MarketSnapshot> {
  // Start the chain sync in parallel with the price requests; the USD
  // conversion only needs the SOL price once both settle. The short cache
  // shares one RPC sync across concurrent requests and poll bursts.
  const chainPromise = cached(`chain-sync:${cfg.pool}`, CHAIN_SYNC_CACHE, () =>
    loadChainTrades(db, cfg.pool, cfg.mint, {
      nowMs,
      rpcUrls: cfg.rpcUrls,
      maxTransactions: cfg.rpcBatchSize,
    }),
  ).then(
    (result): ChainOutcome => ({ ok: true, value: result.value }),
    (error: unknown): ChainOutcome => ({ ok: false, error }),
  );

  const [overviewResult, solanaResult] = await Promise.allSettled([
    loadOverview(cfg),
    loadSolana(),
  ]);
  const overview = requireOverview(overviewResult);
  const solanaLoaded = unwrapSolana(solanaResult);
  const chain = await chainPromise;

  const solPriceUsd =
    solanaLoaded.data?.priceUsd ??
    (overview.data.priceSol && overview.data.priceSol > 0
      ? overview.data.priceUsd / overview.data.priceSol
      : null);

  let leaderboardLoaded: LoadedNullable<Leaderboard>;

  if (range.daily) {
    leaderboardLoaded = await loadDailyRangeLeaderboard(
      cfg,
      db,
      range,
      nowMs,
      solPriceUsd,
      chain,
    );
  } else if (!chain.ok) {
    const fallback = await loadLeaderboardFromGeckoTerminal(cfg);
    leaderboardLoaded = {
      ...fallback,
      warnings: [
        `链上 RPC 暂不可用，龙虎榜已切换至 GeckoTerminal（${shortError(chain.error)}）。`,
        ...fallback.warnings,
      ],
    };
  } else if (solPriceUsd === null || !(solPriceUsd > 0)) {
    const fallback = await loadLeaderboardFromGeckoTerminal(cfg);
    leaderboardLoaded = {
      ...fallback,
      warnings: [
        "缺少 SOL 价格，无法折算链上龙虎榜 USD 成交额，已切换至 GeckoTerminal。",
        ...fallback.warnings,
      ],
    };
  } else {
    const chainResult = chain.value;
    const board = buildChainLeaderboard(chainResult.trades, solPriceUsd, {
      truncated: chainResult.truncated,
    });
    const warnings: string[] = [];
    if (chainResult.syncError) {
      warnings.push(
        `链上 RPC 同步失败，龙虎榜正在使用已缓存的链上成交（${chainResult.syncError}）。`,
      );
    }
    if (chainResult.remaining > 0) {
      warnings.push(
        `正在同步链上成交，剩余 ${chainResult.remaining} 笔待处理，龙虎榜可能暂不完整。`,
      );
    }
    if (board.truncated) {
      warnings.push(
        `近 24 小时主池签名数达到链上 RPC 上限（${RPC_SIGNATURE_FETCH_LIMIT} 条），龙虎榜仅统计最近 ${RPC_SIGNATURE_FETCH_LIMIT} 条签名涉及的成交。`,
      );
    }
    if (board.tradeCount === 0) {
      warnings.push("近 24 小时暂无捕获到的主池成交记录，龙虎榜暂无数据。");
    }
    leaderboardLoaded = {
      data: board,
      source: "solana-rpc",
      stale: false,
      warnings,
    };
  }

  return assembleSnapshot({
    overview,
    solana: solanaLoaded,
    leaderboard: leaderboardLoaded,
    nowMs,
    range: range.key,
  });
}

export interface MarketSnapshotOptions {
  nowMs?: number;
  /** D1 binding; when present the leaderboard uses incremental on-chain sync. */
  db?: D1DatabaseLike | null;
  /**
   * Leaderboard window. Defaults to the live 24h board; longer windows need
   * D1 daily snapshots (without D1 they stay null with a warning).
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

  if (options?.db) {
    return getSnapshotWithChainLeaderboard(cfg, options.db, nowMs, range);
  }

  if (range.daily) {
    const [overviewResult, solanaResult] = await Promise.allSettled([
      loadOverview(cfg),
      loadSolana(),
    ]);
    const overview = requireOverview(overviewResult);
    const solanaLoaded = unwrapSolana(solanaResult);
    const leaderboardLoaded: LoadedNullable<Leaderboard> = {
      data: null,
      source: null,
      stale: false,
      warnings: [
        `${range.label}龙虎榜需要 D1 保存的成交历史，当前环境未绑定 D1，仅支持近 24 小时榜单。`,
      ],
    };
    return assembleSnapshot({
      overview,
      solana: solanaLoaded,
      leaderboard: leaderboardLoaded,
      nowMs,
      range: range.key,
    });
  }

  const [overviewResult, solanaResult, leaderboardResult] = await Promise.allSettled([
    loadOverview(cfg),
    loadSolana(),
    loadLeaderboardFromGeckoTerminal(cfg),
  ]);

  const overview = requireOverview(overviewResult);
  const solanaLoaded = unwrapSolana(solanaResult);
  const leaderboardLoaded = unwrapLeaderboard(leaderboardResult);

  return assembleSnapshot({
    overview,
    solana: solanaLoaded,
    leaderboard: leaderboardLoaded,
    nowMs,
    range: range.key,
  });
}
