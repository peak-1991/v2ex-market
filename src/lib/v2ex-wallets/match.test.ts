import { describe, expect, it } from "vitest";
import type { Leaderboard, MarketSnapshot, TraderRankEntry } from "@/lib/market/types";
import { attachV2exUsernames } from "./match";

function entry(address: string, rank = 1, extra: Partial<TraderRankEntry> = {}): TraderRankEntry {
  return {
    rank,
    address,
    buyVolumeUsd: 10,
    sellVolumeUsd: 5,
    totalVolumeUsd: 15,
    netVolumeUsd: 5,
    buyCount: 1,
    sellCount: 1,
    tradeCount: 2,
    lastTradeAt: "2026-12-25T00:00:00.000Z",
    ...extra,
  };
}

function snapshotWith(byVolume: TraderRankEntry[], byBuy: TraderRankEntry[] = [], bySell: TraderRankEntry[] = []): MarketSnapshot {
  const leaderboard: Leaderboard = {
    windowKey: "24h",
    windowLabel: "近 24 小时",
    windowSeconds: 86_400,
    limit: 10,
    tradeCount: 2,
    walletCount: 3,
    totalVolumeUsd: 15,
    totalBuyVolumeUsd: 10,
    totalSellVolumeUsd: 5,
    coverageFrom: "2026-12-24T00:00:00.000Z",
    coverageTo: "2026-12-25T00:00:00.000Z",
    truncated: false,
    byVolume,
    byBuy,
    bySell,
    source: "geckoterminal",
  };
  return {
    token: {} as MarketSnapshot["token"],
    solana: null,
    leaderboard,
    holders: null,
    meta: {
      generatedAt: "2026-12-25T00:00:00.000Z",
      leaderboardRange: "24h",
      sources: {
        overview: "jupiter",
        solana: "kraken",
        solanaStats: "coinpaprika",
        leaderboard: "geckoterminal",
        holders: null,
      },
      warnings: [],
      mock: false,
    },
  };
}

describe("attachV2exUsernames", () => {
  it("annotates matching wallets across all three boards without mutating the input", () => {
    const walletA = "4DmZnXBzRzZpHmRhDSyGzZrMStPkw7DzpzwuC9X2w6AR";
    const walletB = "H5uYBn9MSrMTEz9deLDGBe9eczsfzXjZjX1xVcB6FJgU";
    const walletC = "BYS2b1FGbYAd12EBz6Ln88Kg81aQD3htyhzN8g8aN8R7";
    const a = entry(walletA, 1);
    const b = entry(walletB, 2);
    const c = entry(walletC, 1);
    const snapshot = snapshotWith([a, b], [a], [c]);

    const map = new Map([
      [walletA, "Livid"],
      [walletC, "crocoBaby"],
    ]);
    const enriched = attachV2exUsernames(snapshot, (address) => map.get(address));

    expect(enriched).not.toBe(snapshot);
    expect(enriched.leaderboard).not.toBe(snapshot.leaderboard);
    expect(enriched.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");
    expect(enriched.leaderboard?.byVolume[1]?.v2exUsername).toBeUndefined();
    expect(enriched.leaderboard?.byBuy[0]?.v2exUsername).toBe("Livid");
    expect(enriched.leaderboard?.bySell[0]?.v2exUsername).toBe("crocoBaby");

    // Original snapshot stays untouched so the cached object is never mutated.
    expect(snapshot.leaderboard?.byVolume[0]?.v2exUsername).toBeUndefined();
    expect(snapshot.leaderboard?.bySell[0]?.v2exUsername).toBeUndefined();
    // Unmatched entries keep their object identity.
    expect(enriched.leaderboard?.byVolume[1]).toBe(b);
    // Non-board leaderboard fields are preserved.
    expect(enriched.leaderboard?.totalVolumeUsd).toBe(15);
    expect(enriched.meta).toBe(snapshot.meta);
  });

  it("returns the exact same snapshot when nothing matches", () => {
    const snapshot = snapshotWith([entry("wallet-1")]);
    const enriched = attachV2exUsernames(snapshot, () => undefined);
    expect(enriched).toBe(snapshot);
  });

  it("keeps existing usernames (e.g. mock demo data) when the lookup misses", () => {
    const demo = entry("wallet-demo", 1, { v2exUsername: "demo_whale" });
    const snapshot = snapshotWith([demo]);
    const enriched = attachV2exUsernames(snapshot, () => undefined);
    expect(enriched).toBe(snapshot);
    expect(enriched.leaderboard?.byVolume[0]?.v2exUsername).toBe("demo_whale");
  });

  it("prefers a DB lookup username over a pre-existing one", () => {
    const demo = entry("wallet-demo", 1, { v2exUsername: "old_name" });
    const snapshot = snapshotWith([demo]);
    const enriched = attachV2exUsernames(snapshot, () => "new_name");
    expect(enriched.leaderboard?.byVolume[0]?.v2exUsername).toBe("new_name");
    expect(demo.v2exUsername).toBe("old_name");
  });

  it("handles a missing leaderboard", () => {
    const snapshot: MarketSnapshot = {
      token: {} as MarketSnapshot["token"],
      solana: null,
      leaderboard: null,
      holders: null,
      meta: {
        generatedAt: "2026-12-25T00:00:00.000Z",
        leaderboardRange: "24h",
        sources: {
          overview: "jupiter",
          solana: null,
          solanaStats: null,
          leaderboard: null,
          holders: null,
        },
        warnings: [],
        mock: false,
      },
    };
    expect(attachV2exUsernames(snapshot, () => "x")).toBe(snapshot);
  });
});
