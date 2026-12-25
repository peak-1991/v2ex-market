import {
  LEADERBOARD_LIMIT,
  LEADERBOARD_TRADE_CAP,
  LEADERBOARD_WINDOW_LABEL,
  LEADERBOARD_WINDOW_SECONDS,
} from "./config";
import type { RawTrade } from "./geckoterminal";
import type {
  Leaderboard,
  LeaderboardRangeKey,
  ProviderId,
  TraderRankEntry,
} from "./types";

interface WalletAggregate {
  address: string;
  buyVolumeUsd: number;
  sellVolumeUsd: number;
  buyCount: number;
  sellCount: number;
  lastTradeMs: number;
}

export interface BuildLeaderboardOptions {
  limit?: number;
  windowKey?: LeaderboardRangeKey;
  windowSeconds?: number;
  windowLabel?: string;
  /** Daily snapshot boundary (ISO 8601) for daily-settled windows. */
  asOf?: string | null;
  /** True when the board comes from a daily 08:00 snapshot. */
  daily?: boolean;
  /** False when synced history does not cover the whole window yet. */
  complete?: boolean;
  /** Number of raw trades the upstream returned; reaching the cap means older trades may be missing. */
  tradeCap?: number;
  source?: ProviderId;
}

function toEntry(wallet: WalletAggregate, rank: number): TraderRankEntry {
  return {
    rank,
    address: wallet.address,
    buyVolumeUsd: wallet.buyVolumeUsd,
    sellVolumeUsd: wallet.sellVolumeUsd,
    totalVolumeUsd: wallet.buyVolumeUsd + wallet.sellVolumeUsd,
    netVolumeUsd: wallet.buyVolumeUsd - wallet.sellVolumeUsd,
    buyCount: wallet.buyCount,
    sellCount: wallet.sellCount,
    tradeCount: wallet.buyCount + wallet.sellCount,
    lastTradeAt: new Date(wallet.lastTradeMs).toISOString(),
  };
}

/**
 * Ranks wallets by `metric` (descending), skipping zero values so a "top buyers"
 * board never lists a wallet that only sold. Ties break on `tieBreak`, then address.
 */
function rankWallets(
  wallets: WalletAggregate[],
  limit: number,
  metric: (wallet: WalletAggregate) => number,
  tieBreak: (a: WalletAggregate, b: WalletAggregate) => number,
): TraderRankEntry[] {
  return wallets
    .filter((wallet) => metric(wallet) > 0)
    .sort(
      (a, b) =>
        metric(b) - metric(a) ||
        tieBreak(a, b) ||
        a.address.localeCompare(b.address),
    )
    .slice(0, limit)
    .map((wallet, index) => toEntry(wallet, index + 1));
}

/**
 * Aggregates raw pool trades by wallet address into three top-N boards:
 * total volume, buy volume and sell volume.
 */
export function buildLeaderboard(
  trades: RawTrade[],
  options: BuildLeaderboardOptions = {},
): Leaderboard {
  const limit = Math.max(1, Math.floor(options.limit ?? LEADERBOARD_LIMIT));
  const tradeCap = options.tradeCap ?? LEADERBOARD_TRADE_CAP;
  const wallets = new Map<string, WalletAggregate>();
  let validTradeCount = 0;
  let totalVolumeUsd = 0;
  let totalBuyVolumeUsd = 0;
  let totalSellVolumeUsd = 0;
  let fromMs = Number.POSITIVE_INFINITY;
  let toMs = Number.NEGATIVE_INFINITY;

  for (const trade of trades) {
    if (!trade.address || !Number.isFinite(trade.volumeUsd) || trade.volumeUsd < 0) continue;
    if (trade.kind !== "buy" && trade.kind !== "sell") continue;
    const ms = Date.parse(trade.timestamp);
    if (!Number.isFinite(ms)) continue;

    let wallet = wallets.get(trade.address);
    if (!wallet) {
      wallet = {
        address: trade.address,
        buyVolumeUsd: 0,
        sellVolumeUsd: 0,
        buyCount: 0,
        sellCount: 0,
        lastTradeMs: ms,
      };
      wallets.set(trade.address, wallet);
    }

    if (trade.kind === "buy") {
      wallet.buyVolumeUsd += trade.volumeUsd;
      wallet.buyCount += 1;
      totalBuyVolumeUsd += trade.volumeUsd;
    } else {
      wallet.sellVolumeUsd += trade.volumeUsd;
      wallet.sellCount += 1;
      totalSellVolumeUsd += trade.volumeUsd;
    }
    if (ms > wallet.lastTradeMs) wallet.lastTradeMs = ms;
    if (ms < fromMs) fromMs = ms;
    if (ms > toMs) toMs = ms;

    validTradeCount += 1;
    totalVolumeUsd += trade.volumeUsd;
  }

  const all = [...wallets.values()];

  const byVolume = rankWallets(
    all,
    limit,
    (wallet) => wallet.buyVolumeUsd + wallet.sellVolumeUsd,
    (a, b) => b.buyVolumeUsd - a.buyVolumeUsd || b.lastTradeMs - a.lastTradeMs,
  );
  const byBuy = rankWallets(
    all,
    limit,
    (wallet) => wallet.buyVolumeUsd,
    (a, b) => a.sellVolumeUsd - b.sellVolumeUsd || b.lastTradeMs - a.lastTradeMs,
  );
  const bySell = rankWallets(
    all,
    limit,
    (wallet) => wallet.sellVolumeUsd,
    (a, b) => a.buyVolumeUsd - b.buyVolumeUsd || b.lastTradeMs - a.lastTradeMs,
  );

  return {
    windowKey: options.windowKey ?? "24h",
    windowLabel: options.windowLabel ?? LEADERBOARD_WINDOW_LABEL,
    windowSeconds: options.windowSeconds ?? LEADERBOARD_WINDOW_SECONDS,
    ...(options.asOf !== undefined ? { asOf: options.asOf } : {}),
    ...(options.daily !== undefined ? { daily: options.daily } : {}),
    ...(options.complete !== undefined ? { complete: options.complete } : {}),
    limit,
    tradeCount: validTradeCount,
    walletCount: wallets.size,
    totalVolumeUsd,
    totalBuyVolumeUsd,
    totalSellVolumeUsd,
    coverageFrom: Number.isFinite(fromMs) ? new Date(fromMs).toISOString() : null,
    coverageTo: Number.isFinite(toMs) ? new Date(toMs).toISOString() : null,
    truncated: trades.length >= tradeCap,
    byVolume,
    byBuy,
    bySell,
    source: options.source ?? "geckoterminal",
  };
}
