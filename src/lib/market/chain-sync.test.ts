import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "../v2ex-wallets/testing";
import { runScheduledChainSync } from "./chain-sync";
import { getRuntimeConfig } from "./config";
import { clearRpcNodeCooldowns } from "./solana-rpc";

const POOL = "PoolMain1111111111111111111111111111111111";
const MINT = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
// 2026-12-25T04:00:00Z
const NOW_MS = 1_798_171_200 * 1000;

afterEach(() => {
  clearRpcNodeCooldowns();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("getRuntimeConfig with Workers env", () => {
  it("prefers values from the Worker env object and falls back to process.env", () => {
    vi.stubEnv("V2EX_POOL_ADDRESS", "ProcessPool");
    vi.stubEnv("SOLANA_RPC_BATCH_SIZE", "7");

    const cfg = getRuntimeConfig({
      V2EX_POOL_ADDRESS: "EnvPool",
      V2EX_MINT: MINT,
      SOLANA_RPC_URLS: "https://rpc-one.test,https://rpc-two.test",
      SOLANA_RPC_BATCH_SIZE: "12",
    });

    expect(cfg.pool).toBe("EnvPool");
    expect(cfg.mint).toBe(MINT);
    expect(cfg.rpcUrls).toEqual(["https://rpc-one.test", "https://rpc-two.test"]);
    expect(cfg.rpcBatchSize).toBe(12);
  });
});

describe("runScheduledChainSync", () => {
  it("runs an incremental sync against the configured pool and RPC", async () => {
    vi.stubEnv("V2EX_POOL_ADDRESS", POOL);
    vi.stubEnv("V2EX_MINT", MINT);
    const db = createTestD1();
    try {
      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
      const result = await runScheduledChainSync(db, {
        nowMs: NOW_MS,
        rpcUrls: ["https://rpc.test"],
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(result).toEqual({
        signaturesInWindow: 0,
        scannedThisRun: 0,
        failedThisRun: 0,
        remaining: 0,
        truncated: false,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe("https://rpc.test");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        method: "getSignaturesForAddress",
        params: [POOL, { limit: 1000 }],
      });
    } finally {
      db.close();
    }
  });

  it("swallows and logs RPC failures instead of rejecting", async () => {
    vi.stubEnv("V2EX_POOL_ADDRESS", POOL);
    vi.stubEnv("V2EX_MINT", MINT);
    const db = createTestD1();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const fetchImpl = vi.fn(async () => {
        throw new Error("network down");
      });
      const result = await runScheduledChainSync(db, {
        nowMs: NOW_MS,
        rpcUrls: ["https://rpc.test"],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(result).toBeNull();
      expect(consoleError).toHaveBeenCalledWith(
        "[market] background chain sync failed",
        expect.stringContaining("network down"),
      );
    } finally {
      db.close();
    }
  });
});
