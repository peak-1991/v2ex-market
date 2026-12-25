import { afterEach, describe, expect, it } from "vitest";
import { createTestD1, type TestD1 } from "../v2ex-wallets/testing";
import {
  buildChainLeaderboard,
  loadChainTrades,
  syncPoolTrades,
} from "./chain-leaderboard";
import {
  LEADERBOARD_WINDOW_SECONDS,
  RPC_SCAN_RETENTION_BUFFER_SECONDS,
  SOL_MINT,
  TRADE_RETENTION_SECONDS,
} from "./config";
import { clearRpcNodeCooldowns, type RpcTransactionResult } from "./solana-rpc";
import { insertTradeScans, loadPoolTrades } from "./trade-store";

const MINT = "9raUVuzeWUk53co63M4WXLWPWE4Xc6Lpn7RS9dnkpump";
const POOL = "CtxHhwboVTtRf1kC4Zwfz8Zf8bNW78N2uuR3oZX5VFKb";
const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const WALLET_C = "HFdiWcFbiJvDBC3oWFwVBz8MNhc6MhAyCnQHTRUrzcCM";
const RPC_URL = "https://rpc.example";

// 2026-12-25T10:05:25Z
const NOW_SEC = 1_798_193_125;
const NOW_MS = NOW_SEC * 1000;
const sinceSec = NOW_SEC - LEADERBOARD_WINDOW_SECONDS;

interface SigSpec {
  signature: string;
  blockTime: number;
  failed?: boolean;
}

interface TxSpec {
  signer: string;
  blockTime: number;
  preV2ex: number;
  postV2ex: number;
  preSol: number;
  postSol: number;
  err?: unknown;
}

function rpcTx(spec: TxSpec): RpcTransactionResult {
  return {
    blockTime: spec.blockTime,
    meta: {
      err: spec.err ?? null,
      preTokenBalances: [
        { accountIndex: 4, mint: MINT, owner: POOL, uiTokenAmount: { amount: String(Math.round(spec.preV2ex * 1e6)), decimals: 6 } },
        { accountIndex: 10, mint: SOL_MINT, owner: POOL, uiTokenAmount: { amount: String(Math.round(spec.preSol * 1e9)), decimals: 9 } },
      ],
      postTokenBalances: [
        { accountIndex: 4, mint: MINT, owner: POOL, uiTokenAmount: { amount: String(Math.round(spec.postV2ex * 1e6)), decimals: 6 } },
        { accountIndex: 10, mint: SOL_MINT, owner: POOL, uiTokenAmount: { amount: String(Math.round(spec.postSol * 1e9)), decimals: 9 } },
      ],
    },
    transaction: {
      signatures: ["unused"],
      message: { accountKeys: [spec.signer, POOL] },
    },
  };
}

interface RpcMockState {
  signatures: SigSpec[];
  transactions: Record<string, RpcTransactionResult | null>;
  calls: { method: string; params: unknown[] }[];
  failAll?: boolean;
}

function makeRpcFetch(state: RpcMockState): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (state.failAll) return new Response("down", { status: 503 });
    const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    state.calls.push({ method: body.method, params: body.params });
    if (body.method === "getSignaturesForAddress") {
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: state.signatures.map((entry) => ({
          signature: entry.signature,
          blockTime: entry.blockTime,
          err: entry.failed ? { InstructionError: [0, "failed"] } : null,
        })),
      });
    }
    if (body.method === "getTransaction") {
      const signature = String(body.params[0]);
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: state.transactions[signature] ?? null,
      });
    }
    return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "unknown" } });
  }) as typeof fetch;
}

let db: TestD1 | null = null;

function openDb(): TestD1 {
  db = createTestD1();
  return db;
}

afterEach(() => {
  db?.close();
  db = null;
  clearRpcNodeCooldowns();
});

function baseState(): RpcMockState {
  return {
    signatures: [
      { signature: "sig-buy", blockTime: NOW_SEC - 100 },
      { signature: "sig-sell", blockTime: NOW_SEC - 200 },
      { signature: "sig-sweep", blockTime: NOW_SEC - 300 },
      { signature: "sig-failed", blockTime: NOW_SEC - 50, failed: true },
      { signature: "sig-old", blockTime: NOW_SEC - LEADERBOARD_WINDOW_SECONDS - 600 },
    ],
    transactions: {
      "sig-buy": rpcTx({
        signer: WALLET_A,
        blockTime: NOW_SEC - 100,
        preV2ex: 1000,
        postV2ex: 990,
        preSol: 100,
        postSol: 100.5,
      }),
      "sig-sell": rpcTx({
        signer: WALLET_B,
        blockTime: NOW_SEC - 200,
        preV2ex: 1000,
        postV2ex: 1020,
        preSol: 100,
        postSol: 98.75,
      }),
      "sig-sweep": rpcTx({
        signer: WALLET_C,
        blockTime: NOW_SEC - 300,
        preV2ex: 1000,
        postV2ex: 1000,
        preSol: 100,
        postSol: 99.99,
      }),
    },
    calls: [],
  };
}

describe("syncPoolTrades", () => {
  it("backfills in-window trades and non-trade markers, skipping failed and old signatures", async () => {
    const database = openDb();
    const state = baseState();

    const result = await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
    });

    expect(result).toEqual({
      signaturesInWindow: 3,
      scannedThisRun: 3,
      failedThisRun: 0,
      remaining: 0,
      truncated: false,
    });
    const txCalls = state.calls.filter((call) => call.method === "getTransaction");
    expect(txCalls.map((call) => call.params[0]).sort()).toEqual([
      "sig-buy",
      "sig-sell",
      "sig-sweep",
    ]);

    const trades = await loadPoolTrades(database, POOL, sinceSec);
    expect(trades).toHaveLength(2);
    expect(trades.find((trade) => trade.signature === "sig-buy")).toMatchObject({
      wallet: WALLET_A,
      side: "buy",
      baseAmount: 10,
      quoteAmountSol: 0.5,
      blockTime: NOW_SEC - 100,
    });
    expect(trades.find((trade) => trade.signature === "sig-sell")).toMatchObject({
      wallet: WALLET_B,
      side: "sell",
      baseAmount: 20,
      quoteAmountSol: 1.25,
    });
  });

  it("only fetches new signatures on subsequent syncs", async () => {
    const database = openDb();
    const state = baseState();
    const fetchImpl = makeRpcFetch(state);

    await syncPoolTrades(database, POOL, MINT, { nowMs: NOW_MS, rpcUrls: [RPC_URL], fetchImpl });
    expect(state.calls.filter((call) => call.method === "getTransaction")).toHaveLength(3);

    state.calls.length = 0;
    state.signatures.unshift({ signature: "sig-new", blockTime: NOW_SEC - 10 });
    state.transactions["sig-new"] = rpcTx({
      signer: WALLET_C,
      blockTime: NOW_SEC - 10,
      preV2ex: 500,
      postV2ex: 490,
      preSol: 10,
      postSol: 10.2,
    });

    const second = await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl,
    });
    expect(second.scannedThisRun).toBe(1);
    expect(second.remaining).toBe(0);
    const txCalls = state.calls.filter((call) => call.method === "getTransaction");
    expect(txCalls.map((call) => call.params[0])).toEqual(["sig-new"]);

    const trades = await loadPoolTrades(database, POOL, sinceSec);
    expect(trades).toHaveLength(3);
  });

  it("caps transactions per sync and reports the remaining backfill", async () => {
    const database = openDb();
    const state = baseState();

    const first = await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
      maxTransactions: 2,
    });
    expect(first.scannedThisRun).toBe(2);
    expect(first.remaining).toBe(1);

    const second = await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
      maxTransactions: 2,
    });
    expect(second.scannedThisRun).toBe(1);
    expect(second.remaining).toBe(0);
  });

  it("prunes scanned rows that left the window plus buffer", async () => {
    const database = openDb();
    await insertTradeScans(
      database,
      POOL,
      [
        {
          signature: "sig-expired",
          blockTime: sinceSec - RPC_SCAN_RETENTION_BUFFER_SECONDS - 60,
          trade: null,
        },
        {
          signature: "sig-buffer",
          blockTime: sinceSec - 60,
          trade: null,
        },
      ],
      new Date(NOW_MS).toISOString(),
    );

    const state = baseState();
    state.signatures = [];
    await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
    });

    const { results } = await database
      .prepare("SELECT signature FROM market_pool_trade_scans WHERE pool_address = ?1 ORDER BY signature")
      .bind(POOL)
      .all<{ signature: string }>();
    expect(results.map((row) => row.signature)).toEqual(["sig-buffer"]);
  });

  it("retains trades for the daily long-range snapshots and prunes only expired rows", async () => {
    const database = openDb();
    const fiveDaysAgo = NOW_SEC - LEADERBOARD_WINDOW_SECONDS - 5 * 86_400;
    const tooOld = NOW_SEC - TRADE_RETENTION_SECONDS - 3_600;
    await insertTradeScans(
      database,
      POOL,
      [
        {
          signature: "sig-5d",
          blockTime: fiveDaysAgo,
          trade: {
            signature: "sig-5d",
            wallet: WALLET_A,
            side: "buy",
            baseAmount: 100,
            quoteAmountSol: 2,
            blockTime: fiveDaysAgo,
          },
        },
        {
          signature: "sig-too-old",
          blockTime: tooOld,
          trade: {
            signature: "sig-too-old",
            wallet: WALLET_B,
            side: "sell",
            baseAmount: 100,
            quoteAmountSol: 1,
            blockTime: tooOld,
          },
        },
        {
          signature: "sig-old-scan",
          blockTime: sinceSec - RPC_SCAN_RETENTION_BUFFER_SECONDS - 60,
          trade: null,
        },
      ],
      new Date(NOW_MS).toISOString(),
    );

    const state = baseState();
    state.signatures = [];
    await database
      .prepare(
        `INSERT INTO market_leaderboard_snapshots
           (pool_address, range_key, as_of, computed_at, payload)
         VALUES (?1, '180d', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '{}')`,
      )
      .bind(POOL)
      .run();
    await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
    });

    const { results } = await database
      .prepare("SELECT signature FROM market_pool_trade_scans WHERE pool_address = ?1 ORDER BY signature")
      .bind(POOL)
      .all<{ signature: string }>();
    expect(results.map((row) => row.signature)).toEqual(["sig-5d"]);

    // Daily wallet aggregates follow the same 31-day retention window.
    const { results: dailyRows } = await database
      .prepare(
        "SELECT wallet_address, buy_volume_sol, sell_volume_sol FROM market_leaderboard_daily_stats WHERE pool_address = ?1",
      )
      .bind(POOL)
      .all<{ wallet_address: string; buy_volume_sol: number; sell_volume_sol: number }>();
    expect(dailyRows).toEqual([
      { wallet_address: WALLET_A, buy_volume_sol: 2, sell_volume_sol: 0 },
    ]);

    // Removed windows are pruned from the snapshot table too.
    const { results: oldSnapshots } = await database
      .prepare("SELECT range_key FROM market_leaderboard_snapshots WHERE pool_address = ?1")
      .bind(POOL)
      .all<{ range_key: string }>();
    expect(oldSnapshots).toEqual([]);
  });

  it("flags truncation when the signature list hits the RPC limit", async () => {
    const database = openDb();
    const state: RpcMockState = {
      signatures: Array.from({ length: 1000 }, (_, index) => ({
        signature: `sig-${index}`,
        blockTime: NOW_SEC - 10,
        failed: true,
      })),
      transactions: {},
      calls: [],
    };
    const result = await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
    });
    expect(result.truncated).toBe(true);
    expect(result.signaturesInWindow).toBe(0);
  });
});

describe("loadChainTrades", () => {
  it("returns cached trades with a sync error when the RPC goes down later", async () => {
    const database = openDb();
    const state = baseState();
    await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
    });

    state.failAll = true;
    const result = await loadChainTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
    });
    expect(result.trades).toHaveLength(2);
    expect(result.syncError).toContain("Solana RPC");
  });

  it("throws when the RPC fails and D1 has no cached trades", async () => {
    const database = openDb();
    const state = baseState();
    state.failAll = true;
    await expect(
      loadChainTrades(database, POOL, MINT, {
        nowMs: NOW_MS,
        rpcUrls: [RPC_URL],
        fetchImpl: makeRpcFetch(state),
      }),
    ).rejects.toThrow(/Solana RPC/);
  });
});

describe("buildChainLeaderboard", () => {
  it("converts SOL quote volume to USD and aggregates the three boards", async () => {
    const database = openDb();
    const state = baseState();
    await syncPoolTrades(database, POOL, MINT, {
      nowMs: NOW_MS,
      rpcUrls: [RPC_URL],
      fetchImpl: makeRpcFetch(state),
    });
    const trades = await loadPoolTrades(database, POOL, sinceSec);

    const board = buildChainLeaderboard(trades, 60);

    expect(board.source).toBe("solana-rpc");
    expect(board.windowLabel).toBe("近 24 小时");
    expect(board.tradeCount).toBe(2);
    expect(board.walletCount).toBe(2);
    expect(board.totalVolumeUsd).toBeCloseTo(105, 6);
    expect(board.totalBuyVolumeUsd).toBeCloseTo(30, 6);
    expect(board.totalSellVolumeUsd).toBeCloseTo(75, 6);
    expect(board.truncated).toBe(false);
    expect(board.byVolume.map((entry) => entry.address)).toEqual([WALLET_B, WALLET_A]);
    expect(board.byBuy.map((entry) => entry.address)).toEqual([WALLET_A]);
    expect(board.bySell.map((entry) => entry.address)).toEqual([WALLET_B]);
    expect(board.byVolume[0]).toMatchObject({ totalVolumeUsd: 75, netVolumeUsd: -75 });
    expect(board.coverageTo).toBe(new Date((NOW_SEC - 100) * 1000).toISOString());
    expect(board.coverageFrom).toBe(new Date((NOW_SEC - 200) * 1000).toISOString());
  });

  it("passes through the truncated flag from the signature cap", async () => {
    const board = buildChainLeaderboard([], 60, { truncated: true });
    expect(board.truncated).toBe(true);
    expect(board.tradeCount).toBe(0);
  });
});
