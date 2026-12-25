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

/**
 * GeckoTerminal's pool trades endpoint returns at most the newest 300 trades
 * (last 24h). It is now only the fallback for environments without D1.
 */
export const LEADERBOARD_TRADE_CAP = 300;
export const LEADERBOARD_WINDOW_SECONDS = 24 * 60 * 60;
export const LEADERBOARD_WINDOW_LABEL = "近 24 小时";
export const LEADERBOARD_LIMIT = 10;

/**
 * Free public Solana JSON-RPC endpoints used for the primary leaderboard
 * source (direct on-chain sync). Requests fail over in order.
 */
export const DEFAULT_SOLANA_RPC_URLS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];
/** Max signatures fetched per pool sync (also the hard cap for the window). */
export const RPC_SIGNATURE_FETCH_LIMIT = 1000;
/** Max transactions fetched per sync; the rest are backfilled on later polls. */
export const DEFAULT_RPC_BATCH_SIZE = 25;
export const MAX_RPC_BATCH_SIZE = 40;
/** Parallel getTransaction requests within one sync. */
export const RPC_TX_CONCURRENCY = 4;
export const RPC_REQUEST_TIMEOUT_MS = 10_000;
/** Scanned signatures are kept this long past the 24h window before pruning. */
export const RPC_SCAN_RETENTION_BUFFER_SECONDS = 3600;

function parseRpcUrls(raw: string | undefined): string[] {
  if (!raw) return [...DEFAULT_SOLANA_RPC_URLS];
  const urls = raw
    .split(/[,\s]+/)
    .map((value) => value.trim())
    .filter((value) => {
      if (!value) return false;
      try {
        const parsed = new URL(value);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
      } catch {
        return false;
      }
    });
  return urls.length > 0 ? urls : [...DEFAULT_SOLANA_RPC_URLS];
}

function parseRpcBatchSize(raw: string | undefined): number {
  if (!raw) return DEFAULT_RPC_BATCH_SIZE;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_RPC_BATCH_SIZE;
  return Math.min(MAX_RPC_BATCH_SIZE, Math.max(1, parsed));
}

export interface RuntimeConfig {
  mint: string;
  pool: string;
  mock: boolean;
  rpcUrls: string[];
  rpcBatchSize: number;
}

export function getRuntimeConfig(): RuntimeConfig {
  return {
    mint: process.env.V2EX_MINT?.trim() || DEFAULT_V2EX_MINT,
    pool: process.env.V2EX_POOL_ADDRESS?.trim() || DEFAULT_V2EX_POOL,
    // Demo data is a local preview aid only and can never switch on in production.
    mock: process.env.MARKET_DATA_MODE === "mock" && process.env.NODE_ENV !== "production",
    rpcUrls: parseRpcUrls(process.env.SOLANA_RPC_URLS),
    rpcBatchSize: parseRpcBatchSize(process.env.SOLANA_RPC_BATCH_SIZE),
  };
}
