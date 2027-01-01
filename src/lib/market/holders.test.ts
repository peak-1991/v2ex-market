import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upsertBoundWallet } from "../v2ex-wallets/store";
import { createTestD1, type TestD1 } from "../v2ex-wallets/testing";
import { clearMarketCache } from "./cache";
import { HOLDER_LIMIT } from "./config";
import { clearRpcNodeCooldowns, deriveAssociatedTokenAddress } from "./solana-rpc";
import {
  buildHolderSnapshot,
  ensureHolderSnapshot,
  loadBoundWalletBalances,
  loadHolderLeaderboard,
  markWalletBalanceAttemptFailed,
  saveWalletBalance,
  scaleHolderSnapshot,
  syncBoundWalletBalances,
  type BoundWalletBalanceRow,
  type HolderSnapshot,
} from "./holders";
import { runScheduledHolderSync } from "./holder-sync";

const MINT = "9raUVuzeWUk53co63M4WXLWPWE4Xc6Lpn7RS9dnkpump";
const PRICE_USD = 0.0017626;
const PRICE_SOL = 0.0000288;
// 2026-12-25T10:00:00Z (18:00 Beijing time; boundary is 00:00 UTC).
const NOW_MS = Date.UTC(2026, 11, 25, 10, 0, 0);
const NOW_ISO = new Date(NOW_MS).toISOString();
const BOUNDARY_ISO = "2026-12-25T00:00:00.000Z";
const NEXT_BOUNDARY_ISO = "2026-12-26T00:00:00.000Z";

// Dummy base58-safe addresses (sorted A < B < C) so ATA derivation works.
const WALLET_A = "A".repeat(44);
const WALLET_B = "B".repeat(44);
const WALLET_C = "C".repeat(44);

let database: TestD1 | null = null;

function openDb(): TestD1 {
  database = createTestD1();
  return database;
}

function row(
  address: string,
  username: string,
  tokenAmount: number | null,
  fetchedAt: string | null = "2026-12-25T09:55:00.000Z",
): BoundWalletBalanceRow {
  return { address, username, tokenAmount, fetchedAt };
}

function accountInfo(uiAmount: number) {
  return {
    context: { slot: 1 },
    value: {
      data: {
        parsed: {
          info: {
            mint: MINT,
            tokenAmount: {
              amount: String(Math.round(uiAmount * 1_000_000)),
              decimals: 6,
              uiAmount,
              uiAmountString: String(uiAmount),
            },
          },
        },
      },
    },
  };
}

function rpcFetch(balances: Record<string, number>) {
  let atas: Promise<Map<string, string>> | null = null;
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      method: string;
      params: [string, { encoding?: string }];
    };
    if (body.method !== "getAccountInfo") {
      return Response.json({ jsonrpc: "2.0", id: 1, result: null });
    }
    if (!atas) {
      atas = Promise.all(
        Object.keys(balances).map(async (owner) => {
          const ata = await deriveAssociatedTokenAddress(owner, MINT);
          return [ata, owner] as const;
        }),
      ).then((entries) => new Map(entries));
    }
    const owner = (await atas).get(body.params[0]);
    if (!owner || !(owner in balances)) {
      return Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: null } });
    }
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: accountInfo(balances[owner]!),
    });
  });
}

beforeEach(() => {
  clearMarketCache();
});

afterEach(() => {
  database?.close();
  database = null;
  clearMarketCache();
  clearRpcNodeCooldowns();
  vi.restoreAllMocks();
});

describe("buildHolderSnapshot", () => {
  it("ranks positive balances into a price-independent snapshot", () => {
    const rows: BoundWalletBalanceRow[] = [
      row("wallet-b", "bob", 1_500),
      row("wallet-a", "alice", 500),
      row("wallet-c", "carol", 3_200),
      row("wallet-d", "dave", 0),
      row("wallet-e", "erin", null, null),
    ];

    const snapshot = buildHolderSnapshot(rows, BOUNDARY_ISO);

    expect(snapshot.asOf).toBe(BOUNDARY_ISO);
    expect(snapshot.limit).toBe(HOLDER_LIMIT);
    expect(snapshot.boundWalletCount).toBe(5);
    expect(snapshot.holderCount).toBe(3);
    expect(snapshot.entries).toEqual([
      { rank: 1, address: "wallet-c", username: "carol", tokenAmount: 3_200 },
      { rank: 2, address: "wallet-b", username: "bob", tokenAmount: 1_500 },
      { rank: 3, address: "wallet-a", username: "alice", tokenAmount: 500 },
    ]);
    expect(snapshot.totalTokenAmount).toBe(5_200);
    expect(snapshot.balancesUpdatedAt).toBe("2026-12-25T09:55:00.000Z");
    expect("valueUsd" in (snapshot.entries[0] ?? {})).toBe(false);
  });

  it("keeps only the top limit and breaks ties by address", () => {
    const rows = Array.from({ length: 105 }, (_, index) =>
      row(`wallet-${String(index).padStart(3, "0")}`, `user${index}`, 100, null),
    );
    rows.push(row("wallet-low", "low", 1, null));

    const snapshot = buildHolderSnapshot(rows, BOUNDARY_ISO);

    expect(snapshot.entries).toHaveLength(HOLDER_LIMIT);
    expect(snapshot.entries.map((entry) => entry.address)).toEqual(
      rows.slice(0, HOLDER_LIMIT).map((item) => item.address),
    );
    expect(snapshot.holderCount).toBe(106);
    expect(snapshot.balancesUpdatedAt).toBeNull();
  });

  it("supports an explicit smaller limit for callers that only need a preview", () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      row(`wallet-${String(index).padStart(2, "0")}`, `user${index}`, 100, null),
    );

    const snapshot = buildHolderSnapshot(rows, BOUNDARY_ISO, { limit: 10 });

    expect(snapshot.limit).toBe(10);
    expect(snapshot.entries).toHaveLength(10);
    expect(snapshot.holderCount).toBe(12);
  });

  it("handles an empty bound wallet table", () => {
    const snapshot = buildHolderSnapshot([], BOUNDARY_ISO);
    expect(snapshot).toEqual({
      asOf: BOUNDARY_ISO,
      limit: HOLDER_LIMIT,
      boundWalletCount: 0,
      holderCount: 0,
      totalTokenAmount: 0,
      balancesUpdatedAt: null,
      entries: [],
    });
  });
});

describe("scaleHolderSnapshot", () => {
  const snapshot: HolderSnapshot = {
    asOf: BOUNDARY_ISO,
    limit: HOLDER_LIMIT,
    boundWalletCount: 2,
    holderCount: 2,
    totalTokenAmount: 3_000,
    balancesUpdatedAt: "2026-12-25T09:55:00.000Z",
    entries: [
      { rank: 1, address: "wallet-b", username: "bob", tokenAmount: 2_000 },
      { rank: 2, address: "wallet-a", username: "alice", tokenAmount: 1_000 },
    ],
  };

  it("converts token amounts with the current USD and SOL prices", () => {
    const board = scaleHolderSnapshot(snapshot, PRICE_USD, PRICE_SOL);

    expect(board).toMatchObject({
      limit: HOLDER_LIMIT,
      asOf: BOUNDARY_ISO,
      daily: true,
      boundWalletCount: 2,
      holderCount: 2,
      totalTokenAmount: 3_000,
      updatedAt: "2026-12-25T09:55:00.000Z",
      source: "solana-rpc",
    });
    expect(board.totalValueUsd).toBeCloseTo(3_000 * PRICE_USD, 9);
    expect(board.entries[0]).toMatchObject({
      rank: 1,
      username: "bob",
      address: "wallet-b",
      tokenAmount: 2_000,
      valueUsd: 2_000 * PRICE_USD,
      valueSol: 2_000 * PRICE_SOL,
    });
  });

  it("leaves SOL values null when no SOL price is available", () => {
    const board = scaleHolderSnapshot(snapshot, 1, null);
    expect(board.entries.every((entry) => entry.valueSol === null)).toBe(true);
    expect(board.entries[0]?.valueUsd).toBe(2_000);
    expect(board.totalValueUsd).toBe(3_000);
  });
});

describe("D1 holder storage and daily snapshot", () => {
  it("joins bound wallets with cached balances and ignores unknown balances", async () => {
    const db = openDb();
    await upsertBoundWallet(db, {
      walletAddress: "wallet-a",
      username: "alice",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await upsertBoundWallet(db, {
      walletAddress: "wallet-b",
      username: "bob",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await upsertBoundWallet(db, {
      walletAddress: "wallet-c",
      username: "carol",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await saveWalletBalance(db, "wallet-a", 500, "2026-12-25T09:50:00.000Z");
    await saveWalletBalance(db, "wallet-b", 1_500, "2026-12-25T09:55:00.000Z");
    await markWalletBalanceAttemptFailed(db, "wallet-c", "2026-12-25T09:56:00.000Z");
    await saveWalletBalance(db, "orphan-wallet", 9_999, "2026-12-25T09:57:00.000Z");

    const rows = await loadBoundWalletBalances(db);
    expect(rows).toEqual([
      {
        address: "wallet-a",
        username: "alice",
        tokenAmount: 500,
        fetchedAt: "2026-12-25T09:50:00.000Z",
        attemptedAt: "2026-12-25T09:50:00.000Z",
      },
      {
        address: "wallet-b",
        username: "bob",
        tokenAmount: 1_500,
        fetchedAt: "2026-12-25T09:55:00.000Z",
        attemptedAt: "2026-12-25T09:55:00.000Z",
      },
      {
        address: "wallet-c",
        username: "carol",
        tokenAmount: null,
        fetchedAt: null,
        attemptedAt: "2026-12-25T09:56:00.000Z",
      },
    ]);
  });

  it("does not freeze a daily snapshot until every bound wallet has been attempted", async () => {
    const db = openDb();
    await upsertBoundWallet(db, {
      walletAddress: "wallet-a",
      username: "alice",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await upsertBoundWallet(db, {
      walletAddress: "wallet-b",
      username: "bob",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await saveWalletBalance(db, "wallet-a", 500, "2026-12-25T09:50:00.000Z");

    const partial = await ensureHolderSnapshot(db, MINT, NOW_MS);
    expect(partial.entries).toEqual([
      { rank: 1, address: "wallet-a", username: "alice", tokenAmount: 500 },
    ]);
    const before = await db
      .prepare("SELECT as_of FROM market_holder_snapshots WHERE mint = ?1")
      .bind(MINT)
      .first<{ as_of: string }>();
    expect(before).toBeNull();

    // Once the last unaudited wallet has been checked (even with a failed
    // check), the snapshot can be settled and frozen.
    await markWalletBalanceAttemptFailed(db, "wallet-b", "2026-12-25T09:56:00.000Z");
    clearMarketCache();
    const settled = await ensureHolderSnapshot(db, MINT, NOW_MS + 60_000);
    expect(settled.entries.map((entry) => entry.username)).toEqual(["alice"]);
    const after = await db
      .prepare("SELECT as_of FROM market_holder_snapshots WHERE mint = ?1")
      .bind(MINT)
      .first<{ as_of: string }>();
    expect(after).toEqual({ as_of: BOUNDARY_ISO });
  });

  it("settles and persists the 08:00 snapshot, then reuses it all day with current prices", async () => {
    const db = openDb();
    for (const [address, username, amount, fetchedAt] of [
      ["wallet-a", "alice", 500, "2026-12-25T09:50:00.000Z"],
      ["wallet-b", "bob", 1_500, "2026-12-25T09:55:00.000Z"],
      ["wallet-c", "carol", null, null],
    ] as const) {
      await upsertBoundWallet(db, {
        walletAddress: address,
        username,
        nowIso: "2026-12-01T00:00:00.000Z",
      });
      if (amount !== null) await saveWalletBalance(db, address, amount, fetchedAt);
      else await markWalletBalanceAttemptFailed(db, address, "2026-12-25T09:56:00.000Z");
    }

    const board = await loadHolderLeaderboard(db, MINT, PRICE_USD, PRICE_SOL, NOW_MS);
    expect(board).toMatchObject({
      limit: HOLDER_LIMIT,
      asOf: BOUNDARY_ISO,
      daily: true,
      boundWalletCount: 3,
      holderCount: 2,
      totalTokenAmount: 2_000,
      updatedAt: "2026-12-25T09:55:00.000Z",
      source: "solana-rpc",
    });
    expect(board.entries.map((entry) => [entry.rank, entry.username])).toEqual([
      [1, "bob"],
      [2, "alice"],
    ]);
    expect(board.totalValueUsd).toBeCloseTo(2_000 * PRICE_USD, 9);

    const stored = await db
      .prepare(
        "SELECT as_of, computed_at, payload FROM market_holder_snapshots WHERE mint = ?1",
      )
      .bind(MINT)
      .first<{ as_of: string; computed_at: string; payload: string }>();
    expect(stored?.as_of).toBe(BOUNDARY_ISO);
    expect(stored?.computed_at).toBe(NOW_ISO);
    const payload = JSON.parse(stored?.payload ?? "{}") as HolderSnapshot;
    expect(payload.entries.map((entry) => entry.username)).toEqual(["bob", "alice"]);
    expect(payload.totalTokenAmount).toBe(2_000);

    // Later the same day balances change; the frozen snapshot stays in place
    // while USD / SOL values follow the new prices.
    await saveWalletBalance(db, "wallet-a", 9_000, "2026-12-25T11:00:00.000Z");
    await saveWalletBalance(db, "wallet-b", 10, "2026-12-25T11:00:00.000Z");
    clearMarketCache();

    const sameDay = await loadHolderLeaderboard(
      db,
      MINT,
      PRICE_USD * 2,
      PRICE_SOL * 2,
      NOW_MS + 2 * 3_600_000,
    );
    expect(sameDay.asOf).toBe(BOUNDARY_ISO);
    expect(sameDay.entries.map((entry) => [entry.rank, entry.username, entry.tokenAmount])).toEqual([
      [1, "bob", 1_500],
      [2, "alice", 500],
    ]);
    expect(sameDay.totalTokenAmount).toBe(2_000);
    expect(sameDay.updatedAt).toBe("2026-12-25T09:55:00.000Z");
    expect(sameDay.entries[0]?.valueUsd).toBeCloseTo(1_500 * PRICE_USD * 2, 9);
    expect(sameDay.entries[0]?.valueSol).toBeCloseTo(1_500 * PRICE_SOL * 2, 12);

    // The persisted row was not overwritten by the read.
    const afterSameDay = await db
      .prepare("SELECT computed_at FROM market_holder_snapshots WHERE mint = ?1")
      .bind(MINT)
      .first<{ computed_at: string }>();
    expect(afterSameDay?.computed_at).toBe(NOW_ISO);

    // After the next 08:00 boundary a fresh snapshot is settled from the
    // latest cached balances.
    clearMarketCache();
    const nextDayMs = Date.UTC(2026, 11, 26, 0, 0, 5);
    const nextDay = await loadHolderLeaderboard(db, MINT, PRICE_USD, PRICE_SOL, nextDayMs);
    expect(nextDay.asOf).toBe(NEXT_BOUNDARY_ISO);
    expect(nextDay.entries.map((entry) => [entry.rank, entry.username, entry.tokenAmount])).toEqual([
      [1, "alice", 9_000],
      [2, "bob", 10],
    ]);
    expect(nextDay.totalTokenAmount).toBe(9_010);
    expect(nextDay.updatedAt).toBe("2026-12-25T11:00:00.000Z");

    const nextStored = await db
      .prepare("SELECT as_of, computed_at FROM market_holder_snapshots WHERE mint = ?1")
      .bind(MINT)
      .first<{ as_of: string; computed_at: string }>();
    expect(nextStored).toEqual({
      as_of: NEXT_BOUNDARY_ISO,
      computed_at: new Date(nextDayMs).toISOString(),
    });
  });

  it("caches the rendered daily snapshot briefly in isolate memory", async () => {
    const inner = openDb();
    await upsertBoundWallet(inner, {
      walletAddress: "wallet-a",
      username: "alice",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await saveWalletBalance(inner, "wallet-a", 100, "2026-12-25T09:00:00.000Z");
    const queries: string[] = [];
    const db = {
      prepare(query: string) {
        queries.push(query);
        return inner.prepare(query);
      },
    };

    const first = await loadHolderLeaderboard(db, MINT, PRICE_USD, PRICE_SOL, NOW_MS);
    expect(queries.some((query) => query.includes("market_holder_snapshots"))).toBe(true);
    expect(queries.some((query) => query.includes("v2ex_bound_wallets"))).toBe(true);
    const queryCount = queries.length;

    const second = await loadHolderLeaderboard(db, MINT, PRICE_USD * 3, PRICE_SOL * 3, NOW_MS + 60_000);
    expect(queries).toHaveLength(queryCount);
    // Same frozen token amounts, re-scaled at read.
    expect(second.entries.map((entry) => entry.tokenAmount)).toEqual(
      first.entries.map((entry) => entry.tokenAmount),
    );
    expect(second.totalValueUsd).not.toBe(first.totalValueUsd);
  });

  it("ensureHolderSnapshot returns the stored snapshot without re-reading balances", async () => {
    const db = openDb();
    await upsertBoundWallet(db, {
      walletAddress: "wallet-a",
      username: "alice",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await saveWalletBalance(db, "wallet-a", 321, "2026-12-25T09:00:00.000Z");

    const first = await ensureHolderSnapshot(db, MINT, NOW_MS);
    expect(first.entries).toEqual([
      { rank: 1, address: "wallet-a", username: "alice", tokenAmount: 321 },
    ]);

    await saveWalletBalance(db, "wallet-a", 999, "2026-12-25T10:30:00.000Z");
    clearMarketCache();
    const second = await ensureHolderSnapshot(db, MINT, NOW_MS + 30 * 60_000);
    expect(second.entries[0]?.tokenAmount).toBe(321);
    expect(second.balancesUpdatedAt).toBe("2026-12-25T09:00:00.000Z");
  });

  it("rebuilds a stored snapshot that was frozen with the older top-10 limit", async () => {
    const db = openDb();
    for (const [address, username, amount] of [
      ["wallet-a", "alice", 500],
      ["wallet-b", "bob", 1_500],
    ] as const) {
      await upsertBoundWallet(db, {
        walletAddress: address,
        username,
        nowIso: "2026-12-01T00:00:00.000Z",
      });
      await saveWalletBalance(db, address, amount, "2026-12-25T09:55:00.000Z");
    }

    const legacySnapshot: HolderSnapshot = {
      asOf: BOUNDARY_ISO,
      limit: 10,
      boundWalletCount: 2,
      holderCount: 2,
      totalTokenAmount: 2_000,
      balancesUpdatedAt: "2026-12-25T09:55:00.000Z",
      entries: [{ rank: 1, address: "wallet-b", username: "bob", tokenAmount: 1_500 }],
    };
    await db
      .prepare(
        `INSERT INTO market_holder_snapshots (mint, as_of, computed_at, payload)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(MINT, BOUNDARY_ISO, NOW_ISO, JSON.stringify(legacySnapshot))
      .run();

    const board = await loadHolderLeaderboard(db, MINT, PRICE_USD, PRICE_SOL, NOW_MS);
    expect(board.limit).toBe(HOLDER_LIMIT);
    expect(board.entries.map((entry) => entry.username)).toEqual(["bob", "alice"]);

    const upgraded = await db
      .prepare("SELECT payload FROM market_holder_snapshots WHERE mint = ?1")
      .bind(MINT)
      .first<{ payload: string }>();
    const payload = JSON.parse(upgraded?.payload ?? "{}") as HolderSnapshot;
    expect(payload.limit).toBe(HOLDER_LIMIT);
    expect(payload.entries).toHaveLength(2);
  });
});

describe("syncBoundWalletBalances", () => {
  it("refreshes the stalest bound wallets from their ATA and prunes orphans", async () => {
    const db = openDb();
    for (const [wallet, username] of [
      [WALLET_A, "alice"],
      [WALLET_B, "bob"],
      [WALLET_C, "carol"],
    ] as const) {
      await upsertBoundWallet(db, {
        walletAddress: wallet,
        username,
        nowIso: "2026-12-01T00:00:00.000Z",
      });
    }
    await saveWalletBalance(db, "orphan-wallet", 9_999, "2026-12-25T09:00:00.000Z");

    const ataA = await deriveAssociatedTokenAddress(WALLET_A, MINT);
    const ataB = await deriveAssociatedTokenAddress(WALLET_B, MINT);
    const ataC = await deriveAssociatedTokenAddress(WALLET_C, MINT);

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        method: string;
        params: [string, { encoding?: string; commitment?: string }];
      };
      expect(body.method).toBe("getAccountInfo");
      expect(body.params[1]).toEqual({ encoding: "jsonParsed", commitment: "finalized" });
      if (body.params[0] === ataA) return Response.json({ jsonrpc: "2.0", id: 1, result: accountInfo(100) });
      return Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: null } });
    });

    const first = await syncBoundWalletBalances(db, MINT, {
      nowMs: NOW_MS,
      rpcUrls: ["https://rpc.test"],
      batchSize: 2,
      concurrency: 2,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(first).toEqual({ attempted: 2, updated: 2, failed: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // Wallets are selected in ascending address order when none was attempted yet
    // (concurrency may interleave the two RPC calls).
    const firstBatch = fetchImpl.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)).params[0] as string,
    );
    expect(firstBatch).toHaveLength(2);
    expect(new Set(firstBatch)).toEqual(new Set([ataA, ataB]));

    const { results: rows } = await db
      .prepare(
        "SELECT wallet_address, token_amount, fetched_at, attempted_at FROM v2ex_wallet_holdings ORDER BY wallet_address",
      )
      .all<{
        wallet_address: string;
        token_amount: number | null;
        fetched_at: string | null;
        attempted_at: string;
      }>();
    expect(rows).toEqual([
      {
        wallet_address: WALLET_A,
        token_amount: 100,
        fetched_at: NOW_ISO,
        attempted_at: NOW_ISO,
      },
      {
        wallet_address: WALLET_B,
        token_amount: 0,
        fetched_at: NOW_ISO,
        attempted_at: NOW_ISO,
      },
    ]);

    // The next run picks the wallet that has never been attempted.
    const second = await syncBoundWalletBalances(db, MINT, {
      nowMs: NOW_MS + 60_000,
      rpcUrls: ["https://rpc.test"],
      batchSize: 1,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(second).toEqual({ attempted: 1, updated: 1, failed: 0 });
    const allCalls = fetchImpl.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)).params[0] as string,
    );
    expect(allCalls).toHaveLength(3);
    expect(allCalls[2]).toBe(ataC);

    const { results: afterSecond } = await db
      .prepare(
        "SELECT wallet_address, token_amount FROM v2ex_wallet_holdings ORDER BY wallet_address",
      )
      .all<{ wallet_address: string; token_amount: number | null }>();
    expect(afterSecond.map((item) => item.wallet_address)).toEqual([
      WALLET_A,
      WALLET_B,
      WALLET_C,
    ]);
  });

  it("keeps the last known balance on RPC failure and rotates failed wallets back", async () => {
    const db = openDb();
    await upsertBoundWallet(db, {
      walletAddress: WALLET_A,
      username: "alice",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    await saveWalletBalance(db, WALLET_A, 420, "2026-12-25T08:00:00.000Z");

    const failingFetch = vi.fn(async () => new Response("down", { status: 503 }));
    const noLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await syncBoundWalletBalances(db, MINT, {
      nowMs: NOW_MS,
      rpcUrls: ["https://rpc.test"],
      fetchImpl: failingFetch as unknown as typeof fetch,
    });

    expect(result).toEqual({ attempted: 1, updated: 0, failed: 1 });
    expect(noLog).not.toHaveBeenCalled();

    const row = await db
      .prepare(
        "SELECT token_amount, fetched_at, attempted_at FROM v2ex_wallet_holdings WHERE wallet_address = ?1",
      )
      .bind(WALLET_A)
      .first<{ token_amount: number; fetched_at: string; attempted_at: string }>();
    expect(row).toEqual({
      token_amount: 420,
      fetched_at: "2026-12-25T08:00:00.000Z",
      attempted_at: NOW_ISO,
    });
  });

  it("does nothing when there are no bound wallets", async () => {
    const db = openDb();
    const fetchImpl = vi.fn();
    const result = await syncBoundWalletBalances(db, MINT, {
      nowMs: NOW_MS,
      rpcUrls: ["https://rpc.test"],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toEqual({ attempted: 0, updated: 0, failed: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("runScheduledHolderSync", () => {
  it("uses the runtime RPC config and swallows RPC failures", async () => {
    const db = openDb();
    await upsertBoundWallet(db, {
      walletAddress: WALLET_A,
      username: "alice",
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    const fetchImpl = rpcFetch({ [WALLET_A]: 77 });

    const ok = await runScheduledHolderSync(db, {
      nowMs: NOW_MS,
      env: { V2EX_MINT: MINT, SOLANA_RPC_URLS: "https://rpc.test" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(ok).toEqual({ attempted: 1, updated: 1, failed: 0 });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const brokenDb = {
      prepare() {
        throw new Error("D1 down");
      },
    };
    const failed = await runScheduledHolderSync(brokenDb, {
      nowMs: NOW_MS,
      env: { V2EX_MINT: MINT, SOLANA_RPC_URLS: "https://rpc.test" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(failed).toBeNull();
    expect(consoleError).toHaveBeenCalledWith(
      "[market] background holder balance sync failed",
      expect.stringContaining("D1 down"),
    );
  });
});
