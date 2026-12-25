/** V2EX (V2EX) on Solana — verified against GeckoTerminal, DexScreener and Solscan. */
export const DEFAULT_V2EX_MINT = "9raUVuzeWUk53co63M4WXLWPWE4Xc6Lpn7RS9dnkpump";

/** Main V2EX / SOL pool on PumpSwap (highest liquidity). */
export const DEFAULT_V2EX_POOL = "CtxHhwboVTtRf1kC4Zwfz8Zf8bNW78N2uuR3oZX5VFKb";

/** Wrapped SOL mint. */
export const SOL_MINT = "So11111111111111111111111111111111111111112";

export const SOLANA_NETWORK = "solana";

/** Fresh-for window of the in-memory server cache. */
export const CACHE_TTL_MS = 45_000;
/** How long an expired entry may still be served if the upstream fails. */
export const CACHE_STALE_MS = 30 * 60_000;
/**
 * The leaderboard is aggregated from one GeckoTerminal request and changes
 * slowly, so it is cached a little longer than the spot price.
 */
export const LEADERBOARD_CACHE_TTL_MS = 120_000;
/**
 * SOL 24h change and market cap move slowly; a 5-minute cache keeps the
 * supplementary CoinGecko call to at most 12 requests/hour per isolate.
 */
export const SOL_STATS_CACHE_TTL_MS = 5 * 60_000;
export const REQUEST_TIMEOUT_MS = 8_000;
export const CLIENT_REFRESH_MS = 30_000;

/** GeckoTerminal's pool trades endpoint returns at most the newest 300 trades (last 24h). */
export const LEADERBOARD_TRADE_CAP = 300;
export const LEADERBOARD_WINDOW_SECONDS = 24 * 60 * 60;
export const LEADERBOARD_WINDOW_LABEL = "近 24 小时";
export const LEADERBOARD_LIMIT = 10;

export interface RuntimeConfig {
  mint: string;
  pool: string;
  mock: boolean;
}

export function getRuntimeConfig(): RuntimeConfig {
  return {
    mint: process.env.V2EX_MINT?.trim() || DEFAULT_V2EX_MINT,
    pool: process.env.V2EX_POOL_ADDRESS?.trim() || DEFAULT_V2EX_POOL,
    // Demo data is a local preview aid only and can never switch on in production.
    mock: process.env.MARKET_DATA_MODE === "mock" && process.env.NODE_ENV !== "production",
  };
}
