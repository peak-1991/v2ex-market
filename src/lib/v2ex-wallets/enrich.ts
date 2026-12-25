import type { MarketSnapshot } from "@/lib/market/types";
import type { D1DatabaseLike } from "./d1";
import { attachV2exUsernames } from "./match";
import { loadBoundWalletMap } from "./store";

const BOUND_WALLET_CACHE_TTL_MS = 60_000;

let cache: { loadedAt: number; map: Map<string, string> } | null = null;

/** Drop the in-memory mapping cache (used after explicit crawls / in tests). */
export function clearBoundWalletCache(): void {
  cache = null;
}

/**
 * Best-effort enrichment: attach V2EX usernames to leaderboard wallets whose
 * address matches a bound-wallet mapping stored in D1. Any D1 failure falls
 * back to the plain snapshot so market data is never blocked by this feature.
 */
export async function enrichSnapshotWithV2exUsernames(
  snapshot: MarketSnapshot,
  db: D1DatabaseLike | null,
  nowMs: number = Date.now(),
): Promise<MarketSnapshot> {
  if (!db || !snapshot.leaderboard) return snapshot;
  try {
    if (!cache || nowMs - cache.loadedAt > BOUND_WALLET_CACHE_TTL_MS || nowMs < cache.loadedAt) {
      const map = await loadBoundWalletMap(db);
      cache = { loadedAt: nowMs, map };
    }
    return attachV2exUsernames(snapshot, (address) => cache?.map.get(address));
  } catch (error) {
    console.error("[v2ex-wallets] failed to enrich snapshot with usernames", error);
    return snapshot;
  }
}
