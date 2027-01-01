import type { LeaderboardRangeKey } from "./types";

/** V2EX (V2EX) on Solana — verified against GeckoTerminal and Solscan. */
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
 * Fallback SOL 24h stats move slowly; a 5-minute cache keeps the CoinPaprika
 * call to at most 12 requests/hour per isolate.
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

export interface LeaderboardRangeConfig {
  key: LeaderboardRangeKey;
  /** Full label used in headings, badges and warnings. */
  label: string;
  /** Compact label for the window switcher. */
  shortLabel: string;
  seconds: number;
  /**
   * Every window is settled once a day at 08:00 Beijing time from the D1
   * trade history. Kept on the config so callers can label the board as a
   * daily snapshot.
   */
  daily: boolean;
}

export const LEADERBOARD_RANGES: readonly LeaderboardRangeConfig[] = [
  { key: "24h", label: "近 24 小时", shortLabel: "24 小时", seconds: 86_400, daily: true },
  { key: "7d", label: "近 7 天", shortLabel: "7 天", seconds: 7 * 86_400, daily: true },
  { key: "30d", label: "近 1 个月", shortLabel: "1 个月", seconds: 30 * 86_400, daily: true },
];
export const DEFAULT_LEADERBOARD_RANGE: LeaderboardRangeKey = "24h";

export function parseLeaderboardRange(value: string | null | undefined): LeaderboardRangeKey {
  const key = value?.trim().toLowerCase();
  const match = LEADERBOARD_RANGES.find((range) => range.key === key);
  return match ? match.key : DEFAULT_LEADERBOARD_RANGE;
}

export function getLeaderboardRange(key: string | null | undefined): LeaderboardRangeConfig {
  const normalized = parseLeaderboardRange(key);
  return LEADERBOARD_RANGES.find((range) => range.key === normalized) ?? LEADERBOARD_RANGES[0]!;
}

/**
 * Daily leaderboard snapshots settle at 08:00 Beijing time. Asia/Shanghai is
 * a fixed UTC+8 offset with no DST, so 08:00 Beijing is exactly 00:00 UTC and
 * the latest boundary is simply the current UTC midnight.
 */
export function dailySnapshotBoundarySec(nowMs: number): number {
  const nowSec = Math.floor(nowMs / 1000);
  return Math.floor(nowSec / 86_400) * 86_400;
}

/** How long a computed daily snapshot bundle is reused in isolate memory. */
export const LEADERBOARD_SNAPSHOT_CACHE_TTL_MS = 5 * 60_000;
/**
 * Raw trades and daily wallet aggregates are kept for 31 days: the 30-day
 * snapshot is cut at the last 08:00 boundary, so its window can reach back
 * almost 31 days from now. Older rows are pruned by every cron sync.
 */
export const TRADE_RETENTION_SECONDS = 31 * 24 * 60 * 60;

/**
 * Free public Solana JSON-RPC endpoints used for the primary leaderboard
 * source (direct on-chain sync). Requests fail over in order.
 *
 * Order is based on production probes from Cloudflare Workers egress:
 * - api.zan.top answers `getSignaturesForAddress` / `getTransaction` from
 *   Workers;
 * - publicnode often returns 429 for `getSignaturesForAddress` on shared
 *   Workers egress IPs (it still works from some IPs / locally);
 * - api.mainnet-beta.solana.com answers 403 "Your IP or provider is blocked"
 *   from Workers egress (it still works locally).
 * Keep the latter two as fallbacks for local runs and less-throttled IPs.
 */
export const DEFAULT_SOLANA_RPC_URLS = [
  "https://api.zan.top/solana-mainnet",
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];
/** Max signatures fetched per pool sync (also the hard cap for the window). */
export const RPC_SIGNATURE_FETCH_LIMIT = 1000;
/** Max transactions fetched per background sync; the rest are backfilled on later runs. */
export const DEFAULT_RPC_BATCH_SIZE = 25;
export const MAX_RPC_BATCH_SIZE = 40;
/** Bound wallets whose $V2EX balance is refreshed per cron tick. */
export const DEFAULT_HOLDER_BATCH_SIZE = 10;
export const MAX_HOLDER_BATCH_SIZE = 30;
/** Parallel bind-wallet balance RPC requests within one holder balance sync. */
export const HOLDER_RPC_CONCURRENCY = 3;
/** Max bound wallets kept on the $V2EX holder leaderboard snapshot. */
export const HOLDER_LIMIT = 100;
/** How many rows the home dashboard previews before linking to the full board. */
export const HOLDER_PREVIEW_LIMIT = 10;
/** Isolate cache for the settled daily holder snapshot. */
export const HOLDER_SNAPSHOT_CACHE_TTL_MS = 5 * 60_000;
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

function parseHolderBatchSize(raw: string | undefined): number {
  if (!raw) return DEFAULT_HOLDER_BATCH_SIZE;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_HOLDER_BATCH_SIZE;
  return Math.min(MAX_HOLDER_BATCH_SIZE, Math.max(1, parsed));
}

export interface RuntimeConfig {
  mint: string;
  pool: string;
  mock: boolean;
  rpcUrls: string[];
  rpcBatchSize: number;
  holderBatchSize: number;
}

/** Cloudflare Workers `env` (or any plain env object) for non-Next entry points. */
export type EnvSource = Record<string, unknown>;

function readEnv(env: EnvSource | undefined, key: string): string | undefined {
  const value = env?.[key];
  if (typeof value === "string") return value;
  return process.env[key];
}

export function getRuntimeConfig(env?: EnvSource): RuntimeConfig {
  return {
    mint: readEnv(env, "V2EX_MINT")?.trim() || DEFAULT_V2EX_MINT,
    pool: readEnv(env, "V2EX_POOL_ADDRESS")?.trim() || DEFAULT_V2EX_POOL,
    // Demo data is a local preview aid only and can never switch on in production.
    mock: readEnv(env, "MARKET_DATA_MODE") === "mock" && process.env.NODE_ENV !== "production",
    rpcUrls: parseRpcUrls(readEnv(env, "SOLANA_RPC_URLS")),
    rpcBatchSize: parseRpcBatchSize(readEnv(env, "SOLANA_RPC_BATCH_SIZE")),
    holderBatchSize: parseHolderBatchSize(readEnv(env, "SOLANA_HOLDER_BATCH_SIZE")),
  };
}
