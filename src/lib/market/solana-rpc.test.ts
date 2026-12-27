import { afterEach, describe, expect, it, vi } from "vitest";
import { SOL_MINT } from "./config";
import {
  clearRpcNodeCooldowns,
  deriveAssociatedTokenAddress,
  fetchPoolSignatures,
  fetchPoolTransactions,
  fetchV2exTokenBalance,
  parsePoolTradeTransaction,
  parseTokenAccountInfo,
  type PoolSignature,
  type RpcTransactionResult,
} from "./solana-rpc";

afterEach(() => {
  clearRpcNodeCooldowns();
  vi.useRealTimers();
});

const MINT = "9raUVuzeWUk53co63M4WXLWPWE4Xc6Lpn7RS9dnkpump";
const POOL = "CtxHhwboVTtRf1kC4Zwfz8Zf8bNW78N2uuR3oZX5VFKb";
const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const OTHER_OWNER = "HFdiWcFbiJvDBC3oWFwVBz8MNhc6MhAyCnQHTRUrzcCM";

interface TxSpec {
  signer?: string;
  blockTime?: number | null;
  err?: unknown;
  preV2ex?: string;
  postV2ex?: string;
  preSol?: string;
  postSol?: string;
  includePoolVaults?: boolean;
}

function tokenBalance(accountIndex: number, mint: string, owner: string, amount: string, decimals: number) {
  return {
    accountIndex,
    mint,
    owner,
    uiTokenAmount: { amount, decimals },
  };
}

function makeTx(spec: TxSpec = {}): RpcTransactionResult {
  const {
    signer = WALLET_A,
    blockTime = 1_798_192_809,
    err = null,
    preV2ex = "1000000000",
    postV2ex = "500000000",
    preSol = "1000000000",
    postSol = "2000000000",
    includePoolVaults = true,
  } = spec;

  const preTokenBalances = includePoolVaults
    ? [
        tokenBalance(4, MINT, POOL, preV2ex, 6),
        tokenBalance(10, SOL_MINT, POOL, preSol, 9),
        tokenBalance(11, MINT, OTHER_OWNER, "999999", 6),
      ]
    : [];
  const postTokenBalances = includePoolVaults
    ? [
        tokenBalance(4, MINT, POOL, postV2ex, 6),
        tokenBalance(10, SOL_MINT, POOL, postSol, 9),
        tokenBalance(11, MINT, OTHER_OWNER, "123", 6),
      ]
    : [];

  return {
    blockTime,
    meta: { err, preTokenBalances, postTokenBalances },
    transaction: {
      signatures: ["sig-1"],
      message: { accountKeys: [signer, POOL] },
    },
  };
}

describe("parsePoolTradeTransaction", () => {
  it("classifies a buy from pool vault deltas (V2EX out, SOL in)", () => {
    const scan = parsePoolTradeTransaction(
      "sig-1",
      makeTx({ preV2ex: "100000000", postV2ex: "8448647", preSol: "1000000000", postSol: "1002848358" }),
      POOL,
      MINT,
    );
    expect(scan).not.toBeNull();
    expect(scan?.blockTime).toBe(1_798_192_809);
    expect(scan?.trade).toMatchObject({
      signature: "sig-1",
      wallet: WALLET_A,
      side: "buy",
      blockTime: 1_798_192_809,
    });
    expect(scan?.trade?.quoteAmountSol).toBeCloseTo(0.002848358, 9);
    expect(scan?.trade?.baseAmount).toBeCloseTo(91.551353, 6);
  });

  it("classifies a sell (V2EX in, SOL out)", () => {
    const scan = parsePoolTradeTransaction(
      "sig-2",
      makeTx({ signer: WALLET_B, preV2ex: "100000000", postV2ex: "200000000", preSol: "3000000000", postSol: "200000000" }),
      POOL,
      MINT,
    );
    expect(scan?.trade).toMatchObject({ wallet: WALLET_B, side: "sell", baseAmount: 100, quoteAmountSol: 2.8 });
  });

  it("ignores balances owned by other accounts and non-pool vault changes", () => {
    const tx = makeTx({ preV2ex: "100000000", postV2ex: "100000000", preSol: "1000000000", postSol: "1000000000" });
    expect(parsePoolTradeTransaction("sig-3", tx, POOL, MINT)?.trade).toBeNull();

    const foreignOnly = makeTx({ includePoolVaults: false });
    foreignOnly.meta!.postTokenBalances = [tokenBalance(4, MINT, OTHER_OWNER, "500000000", 6)];
    expect(parsePoolTradeTransaction("sig-4", foreignOnly, POOL, MINT)?.trade).toBeNull();
  });

  it("treats fee sweeps and liquidity deposits as non-trades", () => {
    const sweep = parsePoolTradeTransaction(
      "sig-5",
      makeTx({ preV2ex: "1000", postV2ex: "1000", preSol: "1000000000", postSol: "997843000" }),
      POOL,
      MINT,
    );
    expect(sweep?.trade).toBeNull();
    expect(sweep?.blockTime).toBe(1_798_192_809);

    const deposit = parsePoolTradeTransaction(
      "sig-6",
      makeTx({ preV2ex: "1000", postV2ex: "2000", preSol: "1000", postSol: "2000" }),
      POOL,
      MINT,
    );
    expect(deposit?.trade).toBeNull();
  });

  it("marks failed transactions as non-trades", () => {
    const scan = parsePoolTradeTransaction(
      "sig-7",
      makeTx({ err: { InstructionError: [0, { Custom: 1 }] } }),
      POOL,
      MINT,
    );
    expect(scan).toEqual({ signature: "sig-7", blockTime: 1_798_192_809, trade: null });
  });

  it("returns null when the RPC has no transaction, and falls back to the signature blockTime", () => {
    expect(parsePoolTradeTransaction("sig-8", null, POOL, MINT)).toBeNull();

    const tx = makeTx({ blockTime: null });
    const scan = parsePoolTradeTransaction("sig-9", tx, POOL, MINT, 1_700_000_000);
    expect(scan?.trade?.blockTime).toBe(1_700_000_000);
  });

  it("rejects a transaction whose fee payer is not a valid Solana address", () => {
    const scan = parsePoolTradeTransaction("sig-10", makeTx({ signer: "not-a-wallet" }), POOL, MINT);
    expect(scan?.trade).toBeNull();
  });
});

describe("fetchPoolSignatures", () => {
  it("calls getSignaturesForAddress with the pool and limit and normalizes entries", async () => {
    const calls: { url: string; body: { method: string; params: unknown[] } }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: [
          { signature: "sig-a", blockTime: 1_798_193_125, err: null },
          { signature: "sig-b", blockTime: 1_798_192_809, err: { InstructionError: [0, "x"] } },
          { signature: "", blockTime: 1, err: null },
        ],
      });
    }) as typeof fetch;

    const sigs = await fetchPoolSignatures(POOL, {
      rpcUrls: ["https://rpc-one.example"],
      fetchImpl,
      limit: 50,
    });

    expect(sigs).toEqual([
      { signature: "sig-a", blockTime: 1_798_193_125, failed: false },
      { signature: "sig-b", blockTime: 1_798_192_809, failed: true },
    ]);
    expect(calls[0]?.url).toBe("https://rpc-one.example");
    expect(calls[0]?.body).toMatchObject({
      method: "getSignaturesForAddress",
      params: [POOL, { limit: 50 }],
    });
  });

  it("fails over to the next RPC endpoint on HTTP errors", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("first")) return new Response("rate limited", { status: 429 });
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: [{ signature: "sig-ok", blockTime: 1, err: null }],
      });
    }) as typeof fetch;

    const sigs = await fetchPoolSignatures(POOL, {
      rpcUrls: ["https://first.example", "https://second.example"],
      fetchImpl,
    });
    expect(urls).toEqual(["https://first.example", "https://second.example"]);
    expect(sigs).toEqual([{ signature: "sig-ok", blockTime: 1, failed: false }]);
  });

  it("throws a ProviderError when every RPC endpoint fails", async () => {
    const fetchImpl = vi.fn(async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    await expect(
      fetchPoolSignatures(POOL, {
        rpcUrls: ["https://a.example", "https://b.example"],
        fetchImpl,
      }),
    ).rejects.toThrow(/Solana RPC 请求失败/);
  });

  it("skips a rate-limited node on later calls and honors Retry-After", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_798_193_125_000);
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("limited")) {
        return new Response("too many requests", {
          status: 429,
          headers: { "retry-after": "60" },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: 1, result: [] });
    }) as typeof fetch;
    const rpcUrls = ["https://limited.example", "https://healthy.example"];

    await fetchPoolSignatures(POOL, { rpcUrls, fetchImpl });
    expect(calls).toEqual(["https://limited.example", "https://healthy.example"]);

    calls.length = 0;
    await fetchPoolSignatures(POOL, { rpcUrls, fetchImpl });
    expect(calls).toEqual(["https://healthy.example"]);

    calls.length = 0;
    vi.setSystemTime(Date.now() + 61_000);
    await fetchPoolSignatures(POOL, { rpcUrls, fetchImpl });
    expect(calls).toEqual(["https://limited.example", "https://healthy.example"]);
  });

  it("fails fast without network calls when every node is cooling down", async () => {
    const fetchMock = vi.fn(async () => new Response("limited", { status: 429 }));
    const rpcUrls = ["https://limited-a.example", "https://limited-b.example"];
    await expect(
      fetchPoolSignatures(POOL, { rpcUrls, fetchImpl: fetchMock as unknown as typeof fetch }),
    ).rejects.toThrow(/HTTP 429/);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await expect(
      fetchPoolSignatures(POOL, { rpcUrls, fetchImpl: fetchMock as unknown as typeof fetch }),
    ).rejects.toThrow(/限流冷却中/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("fetchV2exTokenBalance", () => {
  const OWNER = "4DmZnXBzRzZpHmRhDSyGzZrMStPkw7DzpzwuC9X2w6AR";
  const OWNER_ATA = "9NdkVjMfeoVcXWhFCtAR3xt77FnzgZAsP87ihrLz9j4Z";

  function parsedInfo(mint: string, tokenAmount: Record<string, unknown>) {
    return { data: { parsed: { info: { mint, tokenAmount } } } };
  }

  it("derives the canonical associated token account for an owner and mint", async () => {
    await expect(deriveAssociatedTokenAddress(OWNER, MINT)).resolves.toBe(OWNER_ATA);
  });

  it("extracts the UI token amount for the mint and ignores other mints", () => {
    expect(
      parseTokenAccountInfo(
        {
          value: parsedInfo(MINT, { amount: "1234500000000", decimals: 6, uiAmount: 1_234_500 }),
        },
        MINT,
      ),
    ).toBe(1_234_500);
    expect(
      parseTokenAccountInfo(
        { value: parsedInfo("OtherMint", { amount: "999000000", decimals: 6, uiAmount: 999 }) },
        MINT,
      ),
    ).toBe(0);
    expect(parseTokenAccountInfo({ value: null }, MINT)).toBe(0);
    expect(parseTokenAccountInfo(null, MINT)).toBe(0);
    expect(parseTokenAccountInfo({ value: { data: ["raw", "base64"] } }, MINT)).toBe(0);
  });

  it("falls back to uiAmountString and raw amount / decimals", () => {
    expect(
      parseTokenAccountInfo(
        { value: parsedInfo(MINT, { amount: "1250000", decimals: 6, uiAmount: null, uiAmountString: "1.25" }) },
        MINT,
      ),
    ).toBe(1.25);
    expect(
      parseTokenAccountInfo(
        { value: parsedInfo(MINT, { amount: "3000000", decimals: 6 }) },
        MINT,
      ),
    ).toBe(3);
  });

  it("calls getAccountInfo for the derived ATA with jsonParsed encoding", async () => {
    const calls: { url: string; body: { method: string; params: unknown[] } }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 1 },
          value: parsedInfo(MINT, {
            amount: "1234500000000",
            decimals: 6,
            uiAmount: 1_234_500,
            uiAmountString: "1234500",
          }),
        },
      });
    }) as typeof fetch;

    const balance = await fetchV2exTokenBalance(OWNER, MINT, {
      rpcUrls: ["https://rpc-one.example"],
      fetchImpl,
    });

    expect(balance).toBe(1_234_500);
    expect(calls[0]?.url).toBe("https://rpc-one.example");
    expect(calls[0]?.body).toMatchObject({
      method: "getAccountInfo",
      params: [OWNER_ATA, { encoding: "jsonParsed", commitment: "finalized" }],
    });
  });

  it("returns 0 when the owner has no token account", async () => {
    const fetchImpl = (async () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: { context: { slot: 1 }, value: null },
      })) as typeof fetch;

    await expect(
      fetchV2exTokenBalance(OWNER, MINT, {
        rpcUrls: ["https://rpc-one.example"],
        fetchImpl,
      }),
    ).resolves.toBe(0);
  });
});

describe("fetchPoolTransactions", () => {
  it("parses transactions and reports missing ones as failures", async () => {
    const signatures: PoolSignature[] = [
      { signature: "sig-buy", blockTime: 1_798_192_809, failed: false },
      { signature: "sig-missing", blockTime: 1_798_192_800, failed: false },
    ];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string; params: [string, { maxSupportedTransactionVersion: number }] };
      expect(body.method).toBe("getTransaction");
      expect(body.params[1].maxSupportedTransactionVersion).toBe(1);
      if (body.params[0] === "sig-buy") {
        return Response.json({ jsonrpc: "2.0", id: 1, result: makeTx() });
      }
      return Response.json({ jsonrpc: "2.0", id: 1, result: null });
    }) as typeof fetch;

    const result = await fetchPoolTransactions(signatures, POOL, MINT, {
      rpcUrls: ["https://rpc.example"],
      fetchImpl,
      concurrency: 2,
    });

    expect(result.scans).toHaveLength(1);
    expect(result.scans[0]?.trade?.side).toBe("buy");
    expect(result.failures).toEqual([
      { signature: "sig-missing", error: "交易不存在或已被清理" },
    ]);
  });
});
