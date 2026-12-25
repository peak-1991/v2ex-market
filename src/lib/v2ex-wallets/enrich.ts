import type { MarketSnapshot } from "@/lib/market/types";
import type { D1DatabaseLike } from "./d1";
import { attachV2exUsernames } from "./match";
import { lookupBoundWallets } from "./store";

/**
 * Bound-wallet lookups are cached per address for 5 minutes in isolate
 * memory. Combined with `WHERE wallet_address IN (...)` this keeps D1 reads
 * to at most the ~30 leaderboard wallets per 5 minutes per isolate, instead
 * of full-table scans on every poll. Mappings change rarely (rechecks run on
 * a days timescale), so 5 minutes of staleness is invisible to users.
 */
const BOUND_WALLET_CACHE_TTL_MS = 5 * 60_000;
/** After a failed D1 lookup, wait this long before trying again. */
const LOOKUP_FAILURE_BACKOFF_MS = 60_000;
const MAX_CACHE_ENTRIES = 600;

interface BoundWalletCacheEntry {
  username: string | null;
  expiresAt: number;
}

const boundWalletCache = new Map<string, BoundWalletCacheEntry>();
let lookupRetryAfterMs = 0;
let lookupFailed = false;

/** Drop the in-memory mapping cache (used after explicit crawls / in tests). */
export function clearBoundWalletCache(): void {
  boundWalletCache.clear();
  lookupRetryAfterMs = 0;
  lookupFailed = false;
}

function leaderboardAddresses(snapshot: MarketSnapshot): string[] {
  const board = snapshot.leaderboard;
  if (!board) return [];
  const addresses = new Set<string>();
  for (const entries of [board.byVolume, board.byBuy, board.bySell]) {
    for (const entry of entries ?? []) {
      if (entry?.address) addresses.add(entry.address);
    }
  }
  return Array.from(addresses);
}

function pruneCache(nowMs: number): void {
  if (boundWalletCache.size <= MAX_CACHE_ENTRIES) return;
  for (const [address, entry] of boundWalletCache) {
    if (entry.expiresAt <= nowMs) boundWalletCache.delete(address);
  }
  // Still oversized (pathological unique-address churn): drop oldest inserts.
  while (boundWalletCache.size > MAX_CACHE_ENTRIES) {
    const oldest = boundWalletCache.keys().next().value;
    if (oldest === undefined) break;
    boundWalletCache.delete(oldest);
  }
}

/**
 * Best-effort enrichment: attach V2EX usernames to leaderboard wallets whose
 * address matches a bound-wallet mapping stored in D1. Any D1 failure falls
 * back to the plain snapshot (or previously cached matches) so market data is
 * never blocked by this feature.
 */
export async function enrichSnapshotWithV2exUsernames(
  snapshot: MarketSnapshot,
  db: D1DatabaseLike | null,
  nowMs: number = Date.now(),
): Promise<MarketSnapshot> {
  if (!db || !snapshot.leaderboard) return snapshot;
  const addresses = leaderboardAddresses(snapshot);
  if (addresses.length === 0) return snapshot;

  const stale = addresses.filter((address) => {
    const entry = boundWalletCache.get(address);
    return !entry || entry.expiresAt <= nowMs;
  });

  if (stale.length > 0 && nowMs >= lookupRetryAfterMs) {
    try {
      const found = await lookupBoundWallets(db, stale);
      const expiresAt = nowMs + BOUND_WALLET_CACHE_TTL_MS;
      for (const address of stale) {
        boundWalletCache.set(address, { username: found.get(address) ?? null, expiresAt });
      }
      lookupRetryAfterMs = 0;
      lookupFailed = false;
      pruneCache(nowMs);
    } catch (error) {
      lookupRetryAfterMs = nowMs + LOOKUP_FAILURE_BACKOFF_MS;
      lookupFailed = true;
      console.error("[v2ex-wallets] failed to look up bound wallets", error);
    }
  }

  return attachV2exUsernames(snapshot, (address) => {
    const entry = boundWalletCache.get(address);
    if (!entry) return undefined;
    if (entry.expiresAt > nowMs || lookupFailed) return entry.username ?? undefined;
    return undefined;
  });
}
