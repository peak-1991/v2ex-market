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
 * Leaderboard windows. `24h` is live (Solana RPC + D1 incremental sync);
 * the longer windows are settled once a day at 08:00 Beijing time from D1
 * trade history, so they stay within upstream rate limits.
 */
export type LeaderboardRangeKey = "24h" | "7d" | "30d" | "180d" | "365d";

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
   * For daily-settled windows: the 08:00 Beijing boundary this snapshot is
   * cut at (ISO 8601). Absent on the live 24h board.
   */
  asOf?: string | null;
  /** True when the board comes from a daily 08:00 snapshot (windows > 24h). */
  daily?: boolean;
  /**
   * False when the synced D1 trade history does not reach back to the start
   * of the window yet (fresh deployment or missing history).
   */
  complete?: boolean;
  /** Maximum number of wallets kept per board. */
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

export interface SnapshotSources {
  overview: ProviderId;
  solana: ProviderId | null;
  /** Provider for SOL 24h change and market cap (may differ from spot price). */
  solanaStats: ProviderId | null;
  leaderboard: ProviderId | null;
}

export interface MarketSnapshot {
  token: TokenOverview;
  solana: SolanaPrice | null;
  leaderboard: Leaderboard | null;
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
