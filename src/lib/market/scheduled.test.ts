import { afterEach, describe, expect, it, vi } from "vitest";
import { upsertBoundWallet } from "../v2ex-wallets/store";
import { createTestD1 } from "../v2ex-wallets/testing";
import { clearMarketCache } from "./cache";
import { TRADE_RETENTION_SECONDS } from "./config";
import { runScheduledMarketJob } from "./scheduled";
import { clearRpcNodeCooldowns, deriveAssociatedTokenAddress } from "./solana-rpc";
import type { ParsedPoolScan } from "./solana-rpc";
import { insertTradeScans } from "./trade-store";

const POOL = "PoolMain1111111111111111111111111111111111";
const MINT = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const DAY = 86_400;
// 2026-12-25T00:00:00Z == 08:00 Beijing boundary.
const BOUNDARY_SEC = 1_798_156_800;
const NOW_MS = (BOUNDARY_SEC + 300) * 1000;

function iso(sec: number): string {
  return new Date(sec * 1000).toISOString();
}

function trade(
  signature: string,
  blockTime: number,
  wallet: string,
  side: "buy" | "sell",
  quoteAmountSol: number,
): ParsedPoolScan {
  return {
    signature,
    blockTime,
    trade: {
      signature,
      blockTime,
      wallet,
      side,
      baseAmount: 100,
      quoteAmountSol,
    },
  };
}

function emptyRpcFetch() {
  return vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
}

afterEach(() => {
  clearMarketCache();
  clearRpcNodeCooldowns();
  vi.restoreAllMocks();
});

describe("runScheduledMarketJob (Workers cron)", () => {
  it("syncs trades, prunes rows past retention and settles snapshots with no request", async () => {
    const db = createTestD1();
    try {
      const oldTrade = BOUNDARY_SEC - 40 * DAY;
      await insertTradeScans(
        db,
        POOL,
        [
          trade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2),
          trade("t-old", oldTrade, WALLET_B, "buy", 7),
        ],
        iso(NOW_MS),
      );
      const fetchMock = emptyRpcFetch();

      const result = await runScheduledMarketJob(
        {
          DB: db,
          V2EX_POOL_ADDRESS: POOL,
          V2EX_MINT: MINT,
          SOLANA_RPC_URLS: "https://rpc.test",
        },
        { nowMs: NOW_MS, fetchImpl: fetchMock as unknown as typeof fetch },
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.sync).not.toBeNull();
      expect(result.crawl?.ran).toBe(true);
      expect(result.snapshots?.asOf).toBe(iso(BOUNDARY_SEC));
      expect(result.snapshots?.snapshots["24h"]?.tradeCount).toBe(1);
      expect(result.snapshots?.snapshots["7d"]?.tradeCount).toBe(1);
      expect(result.snapshots?.snapshots["30d"]?.tradeCount).toBe(1);
      expect(result.snapshots?.snapshots["30d"]?.totalVolumeUsd).toBe(2);

      const { results: trades } = await db
        .prepare("SELECT signature FROM market_pool_trade_scans WHERE pool_address = ?1")
        .bind(POOL)
        .all<{ signature: string }>();
      expect(trades.map((row) => row.signature)).toEqual(["t-recent"]);

      const { results: daily } = await db
        .prepare(
          "SELECT day_start, wallet_address FROM market_leaderboard_daily_stats WHERE pool_address = ?1",
        )
        .bind(POOL)
        .all<{ day_start: number; wallet_address: string }>();
      expect(daily).toEqual([
        { day_start: BOUNDARY_SEC - DAY, wallet_address: WALLET_A },
      ]);
      expect(oldTrade).toBeLessThan(NOW_MS / 1000 - TRADE_RETENTION_SECONDS);

      const { results: snapshots } = await db
        .prepare(
          "SELECT range_key, as_of FROM market_leaderboard_snapshots WHERE pool_address = ?1 ORDER BY range_key",
        )
        .bind(POOL)
        .all<{ range_key: string; as_of: string }>();
      expect(snapshots).toEqual([
        { range_key: "24h", as_of: iso(BOUNDARY_SEC) },
        { range_key: "30d", as_of: iso(BOUNDARY_SEC) },
        { range_key: "7d", as_of: iso(BOUNDARY_SEC) },
      ]);
    } finally {
      db.close();
    }
  });

  it("still settles daily snapshots from accumulated stats when the RPC is down", async () => {
    const db = createTestD1();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await insertTradeScans(
        db,
        POOL,
        [trade("t-recent", BOUNDARY_SEC - 3_600, WALLET_A, "buy", 2)],
        iso(NOW_MS),
      );
      const fetchImpl = vi.fn(async () => {
        throw new Error("rpc down");
      });

      const result = await runScheduledMarketJob(
        {
          DB: db,
          V2EX_POOL_ADDRESS: POOL,
          V2EX_MINT: MINT,
          SOLANA_RPC_URLS: "https://rpc.test",
        },
        { nowMs: NOW_MS, fetchImpl: fetchImpl as unknown as typeof fetch },
      );

      expect(result.sync).toBeNull();
      expect(consoleError).toHaveBeenCalledWith(
        "[market] background chain sync failed",
        expect.stringContaining("rpc down"),
      );
      expect(result.snapshots?.snapshots["24h"]?.tradeCount).toBe(1);
    } finally {
      db.close();
    }
  });

  it("refreshes bound wallet $V2EX balances and settles the holder snapshot during the cron tick", async () => {
    const db = createTestD1();
    try {
      await upsertBoundWallet(db, {
        walletAddress: WALLET_A,
        username: "alice",
        nowIso: iso(BOUNDARY_SEC),
      });
      const ata = await deriveAssociatedTokenAddress(WALLET_A, MINT);
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
        if (body.method === "getSignaturesForAddress") {
          return Response.json({ jsonrpc: "2.0", id: 1, result: [] });
        }
        if (body.method === "getAccountInfo") {
          return Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 1 },
              value: {
                data: {
                  parsed: {
                    info: {
                      mint: MINT,
                      tokenAmount: {
                        amount: "2500000000",
                        decimals: 6,
                        uiAmount: 2_500,
                      },
                    },
                  },
                },
              },
            },
          });
        }
        return Response.json({ jsonrpc: "2.0", id: 1, result: null });
      });

      const result = await runScheduledMarketJob(
        {
          DB: db,
          V2EX_POOL_ADDRESS: POOL,
          V2EX_MINT: MINT,
          SOLANA_RPC_URLS: "https://rpc.test",
          SOLANA_HOLDER_BATCH_SIZE: "5",
        },
        { nowMs: NOW_MS, fetchImpl: fetchMock as unknown as typeof fetch },
      );

      expect(result.holders).toEqual({ attempted: 1, updated: 1, failed: 0 });
      const holderCall = fetchMock.mock.calls.find(
        ([, init]) => JSON.parse(String(init?.body)).method === "getAccountInfo",
      );
      expect(holderCall).toBeDefined();
      expect(JSON.parse(String(holderCall?.[1]?.body))).toMatchObject({
        method: "getAccountInfo",
        params: [ata, { encoding: "jsonParsed", commitment: "finalized" }],
      });

      const row = await db
        .prepare(
          "SELECT token_amount, fetched_at FROM v2ex_wallet_holdings WHERE wallet_address = ?1",
        )
        .bind(WALLET_A)
        .first<{ token_amount: number; fetched_at: string }>();
      expect(row).toEqual({ token_amount: 2_500, fetched_at: iso(NOW_MS / 1000) });

      expect(result.holderSnapshot).toMatchObject({
        asOf: iso(BOUNDARY_SEC),
        boundWalletCount: 1,
        holderCount: 1,
        totalTokenAmount: 2_500,
        balancesUpdatedAt: iso(NOW_MS / 1000),
        entries: [{ rank: 1, address: WALLET_A, username: "alice", tokenAmount: 2_500 }],
      });
      const snapshotRow = await db
        .prepare("SELECT as_of FROM market_holder_snapshots WHERE mint = ?1")
        .bind(MINT)
        .first<{ as_of: string }>();
      expect(snapshotRow).toEqual({ as_of: iso(BOUNDARY_SEC) });
    } finally {
      db.close();
    }
  });

  it("does nothing when the D1 binding is missing", async () => {
    const result = await runScheduledMarketJob({}, { nowMs: NOW_MS });
    expect(result).toEqual({
      sync: null,
      snapshots: null,
      holders: null,
      holderSnapshot: null,
      crawl: null,
    });
  });
});
