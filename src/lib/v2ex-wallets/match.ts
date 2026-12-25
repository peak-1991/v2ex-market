import type { Leaderboard, MarketSnapshot, TraderRankEntry } from "@/lib/market/types";

export type V2exUsernameLookup = (address: string) => string | undefined;

/**
 * Return a copy of the snapshot where leaderboard entries whose wallet
 * address matches a known bound-wallet mapping carry `v2exUsername`.
 *
 * Pure and non-mutating: the cached snapshot object is never modified, and
 * when nothing matches the original snapshot is returned unchanged.
 */
export function attachV2exUsernames(
  snapshot: MarketSnapshot,
  lookup: V2exUsernameLookup,
): MarketSnapshot {
  const board = snapshot.leaderboard;
  if (!board) return snapshot;

  const resolved = new Map<string, string | undefined>();
  const resolve = (address: string): string | undefined => {
    if (resolved.has(address)) return resolved.get(address);
    const found = lookup(address);
    const username = typeof found === "string" && found.trim() ? found.trim() : undefined;
    resolved.set(address, username);
    return username;
  };

  let anyChanged = false;
  const annotate = (entries: TraderRankEntry[]): TraderRankEntry[] => {
    let boardChanged = false;
    const next = entries.map((entry) => {
      const username = resolve(entry.address) ?? entry.v2exUsername ?? undefined;
      if (!username || username === entry.v2exUsername) return entry;
      boardChanged = true;
      return { ...entry, v2exUsername: username };
    });
    if (!boardChanged) return entries;
    anyChanged = true;
    return next;
  };

  const byVolume = annotate(board.byVolume);
  const byBuy = annotate(board.byBuy);
  const bySell = annotate(board.bySell);
  if (!anyChanged) return snapshot;

  const leaderboard: Leaderboard = { ...board, byVolume, byBuy, bySell };
  return { ...snapshot, leaderboard };
}
