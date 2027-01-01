export type ProviderId =
  | "jupiter"
  | "geckoterminal"
  | "kraken"
  | "coinbase"
  | "coinpaprika"
  | "solana-rpc"
  | "mock";

export interface TxnStats {
  buys: number;
  sells: number;
  buyers?: number | null;
  sellers?: number | null;
  uniqueTraders?: number | null;
}

export interface PoolSummary {
  address: string;
  dex: string;
  pairLabel: string;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  priceUsd: number | null;
  priceSol: number | null;
  createdAt: string | null;
  feePct: number | null;
}

export interface TokenOverview {
  mint: string;
  name: string;
  symbol: string;
  priceUsd: number;
  /** Price of one token in SOL, when available. */
  priceSol: number | null;
  change24hPct: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  txns24h: TxnStats | null;
  imageUrl: string | null;
  websites: { label: string; url: string }[];
  socials: { type: string; url: string }[];
  primaryPool: PoolSummary;
}

/** Spot price of SOL/USD from a centralised exchange. */
export interface SolanaSpotPrice {
  priceUsd: number;
  source: ProviderId;
}

/** SOL/USD spot price plus rolling 24h stats when available. */
export interface SolanaPrice extends SolanaSpotPrice {
  /** Rolling 24-hour price change in percent (null when unavailable). */
  change24hPct: number | null;
  /** Current market capitalization in USD (null when unavailable). */
  marketCapUsd: number | null;
}

/**
 * Leaderboard windows (`24h`, `7d`, `30d`). All of them are settled once a
 * day at 08:00 Beijing time from the daily D1 wallet aggregates.
 */
export type LeaderboardRangeKey = "24h" | "7d" | "30d";

/** One wallet aggregated over the leaderboard window. */
export interface TraderRankEntry {
  /** 1-based position inside the board this entry belongs to. */
  rank: number;
  address: string;
  buyVolumeUsd: number;
  sellVolumeUsd: number;
  /** buyVolumeUsd + sellVolumeUsd */
  totalVolumeUsd: number;
  /** buyVolumeUsd - sellVolumeUsd */
  netVolumeUsd: number;
  buyCount: number;
  sellCount: number;
  tradeCount: number;
  /** ISO 8601 timestamp of the wallet's most recent captured trade. */
  lastTradeAt: string;
  /**
   * V2EX username whose bound Solana wallet matches this address.
   * Present only when the D1 bound-wallet mapping contains the address.
   */
  v2exUsername?: string | null;
}

/**
 * Top wallets captured from recent main-pool trades, ranked three ways:
 * total volume, buy volume and sell volume.
 */
export interface Leaderboard {
  /** Which window this board covers. */
  windowKey: LeaderboardRangeKey;
  windowLabel: string;
  windowSeconds: number;
  /**
   * The 08:00 Beijing boundary this daily snapshot is cut at (ISO 8601).
   * Set on every real leaderboard; absent on the demo mock only if omitted.
   */
  asOf?: string | null;
  /** True when the board comes from a daily 08:00 snapshot (all windows). */
  daily?: boolean;
  /**
   * False when the synced D1 trade history does not reach back to the start
   * of the window yet (fresh deployment or missing history).
   */
  complete?: boolean;
  /** Maximum number of wallets kept per board (top 10 shown on the home page, top 100 on the detail page). */
  limit: number;
  /** Valid trades captured in the window. */
  tradeCount: number;
  /** Distinct wallets captured in the window. */
  walletCount: number;
  totalVolumeUsd: number;
  totalBuyVolumeUsd: number;
  totalSellVolumeUsd: number;
  coverageFrom: string | null;
  coverageTo: string | null;
  /**
   * True when the upstream trade list hit its cap (newest 300 trades), so
   * older trades inside the window may be missing.
   */
  truncated: boolean;
  byVolume: TraderRankEntry[];
  byBuy: TraderRankEntry[];
  bySell: TraderRankEntry[];
  source: ProviderId;
}

/**
 * One bound V2EX wallet on the $V2EX holder leaderboard.
 * Only wallets present in the D1 bound-wallet mapping are listed.
 */
export interface HolderRankEntry {
  /** 1-based position by current $V2EX balance. */
  rank: number;
  address: string;
  /** V2EX username the wallet is bound to. */
  username: string;
  /** Current $V2EX token balance (UI amount). */
  tokenAmount: number;
  /** Current USD value of the balance. */
  valueUsd: number;
  /** Current SOL value of the balance (null when the SOL price is unknown). */
  valueSol: number | null;
}

/** Top $V2EX holders among V2EX bound wallets (up to 100 on the detail page). */
export interface HolderLeaderboard {
  /** Maximum number of wallets kept on the board. */
  limit: number;
  /**
   * The 08:00 Beijing boundary this daily snapshot is cut at (ISO 8601).
   * Ranking and token amounts are fixed at settlement; USD / SOL values are
   * scaled with the current prices on read.
   */
  asOf: string;
  /** True when the board comes from the daily 08:00 snapshot. */
  daily: boolean;
  /** Wallets bound to a V2EX account in D1. */
  boundWalletCount: number;
  /** Bound wallets with a known positive $V2EX balance. */
  holderCount: number;
  /** Sum of $V2EX held by all bound wallets with a known balance. */
  totalTokenAmount: number;
  /** Current USD value of totalTokenAmount. */
  totalValueUsd: number;
  /** Most recent successful balance refresh included in this snapshot (ISO 8601), or null. */
  updatedAt: string | null;
  entries: HolderRankEntry[];
  source: ProviderId;
}

export interface SnapshotSources {
  overview: ProviderId;
  solana: ProviderId | null;
  /** Provider for SOL 24h change and market cap (may differ from spot price). */
  solanaStats: ProviderId | null;
  leaderboard: ProviderId | null;
  /** Provider for the bound-wallet $V2EX holdings board. */
  holders: ProviderId | null;
}

export interface MarketSnapshot {
  token: TokenOverview;
  solana: SolanaPrice | null;
  leaderboard: Leaderboard | null;
  /** Top $V2EX holders among V2EX-bound wallets, from D1 balance cache. */
  holders: HolderLeaderboard | null;
  meta: {
    generatedAt: string;
    /** Leaderboard window this snapshot was requested for. */
    leaderboardRange: LeaderboardRangeKey;
    sources: SnapshotSources;
    warnings: string[];
    mock: boolean;
  };
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    detail?: string;
    retryAfterSeconds?: number;
  };
}
