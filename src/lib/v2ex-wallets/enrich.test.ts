import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Leaderboard, MarketSnapshot, TraderRankEntry } from "@/lib/market/types";
import type { D1DatabaseLike } from "./d1";
import { clearBoundWalletCache, enrichSnapshotWithV2exUsernames } from "./enrich";
import { upsertBoundWallet } from "./store";
import { createTestD1, type TestD1 } from "./testing";

const W1 = "4DmZnXBzRzZpHmRhDSyGzZrMStPkw7DzpzwuC9X2w6AR";
const W2 = "BYS2b1FGbYAd12EBz6Ln88Kg81aQD3htyhzN8g8aN8R7";
const W3 = "H5uYBn9MSrMTEz9deLDGBe9eczsfzXjZjX1xVcB6FJgU";

const T0 = Date.UTC(2026, 11, 25, 4, 0, 0);
const MINUTE = 60_000;

function entry(address: string, rank = 1): TraderRankEntry {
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
  };
}

function snapshotWith(
  byVolume: TraderRankEntry[],
  byBuy: TraderRankEntry[] = byVolume,
  bySell: TraderRankEntry[] = [],
): MarketSnapshot {
  const leaderboard: Leaderboard = {
    windowKey: "24h",
    windowLabel: "近 24 小时",
    windowSeconds: 86_400,
    limit: 10,
    tradeCount: 3,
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

interface CountingDb {
  db: D1DatabaseLike;
  queries: string[];
}

function countingDb(inner: TestD1): CountingDb {
  const queries: string[] = [];
  return {
    queries,
    db: {
      prepare(query: string) {
        queries.push(query);
        return inner.prepare(query);
      },
    },
  };
}

let database: TestD1 | null = null;

function openDb(): TestD1 {
  database = createTestD1();
  return database;
}

beforeEach(() => {
  clearBoundWalletCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  database?.close();
  database = null;
  clearBoundWalletCache();
});

describe("enrichSnapshotWithV2exUsernames — D1 read efficiency", () => {
  it("queries only the leaderboard wallets and caches each address for 5 minutes", async () => {
    const inner = openDb();
    await upsertBoundWallet(inner, { walletAddress: W1, username: "Livid", nowIso: "2026-12-01T00:00:00.000Z" });
    await upsertBoundWallet(inner, { walletAddress: W2, username: "crocoBaby", nowIso: "2026-12-01T00:00:00.000Z" });
    const { db, queries } = countingDb(inner);
    const snapshot = snapshotWith([entry(W1, 1), entry(W2, 2)], [entry(W2, 1)], [entry(W3, 1)]);

    const first = await enrichSnapshotWithV2exUsernames(snapshot, db, T0);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("WHERE wallet_address IN");
    expect(queries[0]).not.toMatch(/SELECT\s+wallet_address,\s*username\s+FROM\s+v2ex_bound_wallets\s*$/);
    expect(first.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");
    expect(first.leaderboard?.byVolume[1]?.v2exUsername).toBe("crocoBaby");
    expect(first.leaderboard?.byBuy[0]?.v2exUsername).toBe("crocoBaby");
    expect(first.leaderboard?.bySell[0]?.v2exUsername).toBeUndefined();
    // Input snapshot stays immutable.
    expect(snapshot.leaderboard?.byVolume[0]?.v2exUsername).toBeUndefined();

    // Polling every 30s within the TTL performs zero D1 queries.
    const cached = await enrichSnapshotWithV2exUsernames(snapshot, db, T0 + 4 * MINUTE);
    expect(queries).toHaveLength(1);
    expect(cached.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");
    expect(cached.leaderboard?.bySell[0]?.v2exUsername).toBeUndefined();

    // After 5 minutes the three addresses are refreshed; new mapping is picked up.
    await upsertBoundWallet(inner, { walletAddress: W3, username: "dave", nowIso: "2026-12-25T00:05:00.000Z" });
    const refreshed = await enrichSnapshotWithV2exUsernames(snapshot, db, T0 + 5 * MINUTE + 1);
    expect(queries).toHaveLength(2);
    expect(refreshed.leaderboard?.bySell[0]?.v2exUsername).toBe("dave");
  });

  it("removes a username when its mapping disappears after the cache expires", async () => {
    const inner = openDb();
    await upsertBoundWallet(inner, { walletAddress: W1, username: "Livid", nowIso: "2026-12-01T00:00:00.000Z" });
    const { db, queries } = countingDb(inner);
    const snapshot = snapshotWith([entry(W1)], [entry(W1)], []);

    const first = await enrichSnapshotWithV2exUsernames(snapshot, db, T0);
    expect(first.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");

    await inner.prepare("DELETE FROM v2ex_bound_wallets").run();
    const refreshed = await enrichSnapshotWithV2exUsernames(snapshot, db, T0 + 6 * MINUTE);
    expect(queries).toHaveLength(2);
    expect(refreshed.leaderboard?.byVolume[0]?.v2exUsername).toBeUndefined();
  });

  it("skips D1 for an empty/missing leaderboard or missing binding", async () => {
    const { db, queries } = countingDb(openDb());
    const snapshot = snapshotWith([], [], []);
    expect(await enrichSnapshotWithV2exUsernames(snapshot, db, T0)).toBe(snapshot);
    expect(queries).toHaveLength(0);

    const noBoard: MarketSnapshot = { ...snapshot, leaderboard: null };
    expect(await enrichSnapshotWithV2exUsernames(noBoard, db, T0)).toBe(noBoard);
    expect(await enrichSnapshotWithV2exUsernames(snapshot, null, T0)).toBe(snapshot);
    expect(queries).toHaveLength(0);
  });
});

describe("enrichSnapshotWithV2exUsernames — failure handling", () => {
  it("backs off failed lookups for 60s, then recovers", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: D1DatabaseLike = {
      prepare() {
        throw new Error("D1 unavailable");
      },
    };
    const snapshot = snapshotWith([entry(W1)], [entry(W1)], []);
    let calls = 0;
    const countedFailing: D1DatabaseLike = {
      prepare(query: string) {
        calls += 1;
        return failing.prepare(query);
      },
    };

    const first = await enrichSnapshotWithV2exUsernames(snapshot, countedFailing, T0);
    expect(first).toBe(snapshot);
    expect(calls).toBe(1);

    // Within the 60s failure backoff no further D1 query is attempted.
    await enrichSnapshotWithV2exUsernames(snapshot, countedFailing, T0 + 30_000);
    expect(calls).toBe(1);

    // After backoff, a working D1 is queried again and enrichment succeeds.
    const inner = openDb();
    await upsertBoundWallet(inner, { walletAddress: W1, username: "Livid", nowIso: "2026-12-01T00:00:00.000Z" });
    const healthy = countingDb(inner);
    const recovered = await enrichSnapshotWithV2exUsernames(snapshot, healthy.db, T0 + 61_000);
    expect(healthy.queries).toHaveLength(1);
    expect(recovered.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("keeps serving previously cached usernames if a refresh fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const inner = openDb();
    await upsertBoundWallet(inner, { walletAddress: W1, username: "Livid", nowIso: "2026-12-01T00:00:00.000Z" });
    const { db } = countingDb(inner);
    const snapshot = snapshotWith([entry(W1)], [entry(W1)], []);

    const first = await enrichSnapshotWithV2exUsernames(snapshot, db, T0);
    expect(first.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");

    const failing: D1DatabaseLike = {
      prepare() {
        throw new Error("D1 unavailable");
      },
    };
    const stale = await enrichSnapshotWithV2exUsernames(snapshot, failing, T0 + 6 * MINUTE);
    expect(stale.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");
    // Still served from the stale cache during the failure backoff window.
    const stillStale = await enrichSnapshotWithV2exUsernames(snapshot, failing, T0 + 6 * MINUTE + 30_000);
    expect(stillStale.leaderboard?.byVolume[0]?.v2exUsername).toBe("Livid");
  });

  it("clearBoundWalletCache forces the next call to query D1 again", async () => {
    const inner = openDb();
    await upsertBoundWallet(inner, { walletAddress: W1, username: "Livid", nowIso: "2026-12-01T00:00:00.000Z" });
    const { db, queries } = countingDb(inner);
    const snapshot = snapshotWith([entry(W1)], [entry(W1)], []);

    await enrichSnapshotWithV2exUsernames(snapshot, db, T0);
    await enrichSnapshotWithV2exUsernames(snapshot, db, T0 + 1000);
    expect(queries).toHaveLength(1);

    clearBoundWalletCache();
    await enrichSnapshotWithV2exUsernames(snapshot, db, T0 + 2000);
    expect(queries).toHaveLength(2);
  });
});
