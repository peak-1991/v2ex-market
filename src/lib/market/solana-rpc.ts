import { DEFAULT_SOLANA_RPC_URLS, RPC_REQUEST_TIMEOUT_MS, SOL_MINT } from "./config";
import { isSolanaAddress } from "./geckoterminal";
import { ProviderError, UPSTREAM_USER_AGENT, shortError } from "./http";

/**
 * Direct on-chain pool trade source using free public Solana JSON-RPC.
 *
 * GeckoTerminal's public `/trades` endpoint starts returning HTTP 429 after
 * only ~5 rapid requests per minute (and Workers share egress IPs), so the
 * leaderboard is rebuilt from raw PumpSwap transactions instead:
 *   1. `getSignaturesForAddress(pool)` lists recent transactions touching the
 *      main pool.
 *   2. `getTransaction(sig)` returns token balance changes; the pool-owned
 *      V2EX / wrapped-SOL vault deltas give the side (buy / sell), the trade
 *      size in SOL, and the fee payer (wallet) that initiated it.
 * No API key is needed and steady-state polling only costs 1 signature call
 * plus the handful of new transactions since the previous sync.
 */

export interface RpcOptions {
  rpcUrls?: string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface PoolSignature {
  signature: string;
  blockTime: number | null;
  failed: boolean;
}

export interface ParsedPoolTrade {
  signature: string;
  wallet: string;
  side: "buy" | "sell";
  /** Absolute V2EX token amount moved by the pool vault. */
  baseAmount: number;
  /** Absolute SOL amount moved by the pool vault (quote volume). */
  quoteAmountSol: number;
  /** Unix seconds. */
  blockTime: number;
}

export interface ParsedPoolScan {
  signature: string;
  blockTime: number | null;
  /** `null` for a successful transaction that was not a pool trade (e.g. fee sweep, liquidity op). */
  trade: ParsedPoolTrade | null;
}

interface RpcTokenBalance {
  accountIndex?: number;
  mint?: string;
  owner?: string;
  uiTokenAmount?: {
    amount?: string;
    decimals?: number;
  };
}

export interface RpcTransactionResult {
  blockTime?: number | null;
  meta?: {
    err?: unknown;
    preTokenBalances?: RpcTokenBalance[] | null;
    postTokenBalances?: RpcTokenBalance[] | null;
  } | null;
  transaction?: {
    signatures?: string[];
    message?: {
      accountKeys?: (string | { pubkey?: string })[];
    };
  };
}

interface RpcSignatureEntry {
  signature?: string;
  blockTime?: number | null;
  err?: unknown;
}

let rpcRequestId = 0;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function rpcCall<T>(
  method: string,
  params: unknown[],
  options: RpcOptions,
): Promise<T> {
  const urls = options.rpcUrls?.length ? options.rpcUrls : DEFAULT_SOLANA_RPC_URLS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const errors: string[] = [];

  for (const url of urls) {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      options.timeoutMs ?? RPC_REQUEST_TIMEOUT_MS,
    );
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": UPSTREAM_USER_AGENT,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcRequestId, method, params }),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) {
        errors.push(`${hostOf(url)} HTTP ${response.status}`);
        continue;
      }
      const payload = (await response.json()) as {
        result?: T;
        error?: { code?: number; message?: string };
      };
      if (payload.error) {
        errors.push(
          `${hostOf(url)} ${payload.error.message ?? `RPC 错误 ${payload.error.code ?? ""}`}`.trim(),
        );
        continue;
      }
      if (payload.result === undefined) {
        errors.push(`${hostOf(url)} 返回了空结果`);
        continue;
      }
      return payload.result;
    } catch (error) {
      errors.push(`${hostOf(url)} ${shortError(error, 64)}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new ProviderError(
    "solana-rpc",
    `Solana RPC 请求失败（${errors.join("；") || "无可用节点"}）`,
  );
}

/** Recent signatures touching `pool`, newest first. */
export async function fetchPoolSignatures(
  pool: string,
  options: RpcOptions & { limit?: number } = {},
): Promise<PoolSignature[]> {
  const limit = options.limit ?? 1000;
  const raw = await rpcCall<RpcSignatureEntry[] | null>(
    "getSignaturesForAddress",
    [pool, { limit }],
    options,
  );
  if (!Array.isArray(raw)) return [];
  const out: PoolSignature[] = [];
  for (const entry of raw) {
    const signature = typeof entry?.signature === "string" ? entry.signature : "";
    if (!signature) continue;
    const blockTime =
      typeof entry.blockTime === "number" && Number.isFinite(entry.blockTime)
        ? entry.blockTime
        : null;
    out.push({ signature, blockTime, failed: entry.err !== null && entry.err !== undefined });
  }
  return out;
}

function tokenAmount(entry: RpcTokenBalance | undefined): number {
  if (!entry?.uiTokenAmount) return 0;
  const raw = Number(entry.uiTokenAmount.amount);
  const decimals = entry.uiTokenAmount.decimals;
  if (!Number.isFinite(raw)) return 0;
  const scale = typeof decimals === "number" && Number.isFinite(decimals) ? 10 ** decimals : 1;
  return raw / scale;
}

/**
 * Pool-owned vault deltas for one transaction. A trade moves V2EX and wrapped
 * SOL in opposite directions between the pool vaults and the trader:
 *   - pool V2EX ↓ and pool SOL ↑ → the trader bought V2EX (`buy`)
 *   - pool V2EX ↑ and pool SOL ↓ → the trader sold V2EX (`sell`)
 * Fee sweeps, deposits and withdrawals do not match either pattern and are
 * recorded as non-trades.
 */
function poolVaultDeltas(
  tx: RpcTransactionResult,
  pool: string,
  mint: string,
): { baseDelta: number; solDelta: number } {
  const pre = new Map<string, RpcTokenBalance>();
  const post = new Map<string, RpcTokenBalance>();
  for (const balance of tx.meta?.preTokenBalances ?? []) {
    if (balance?.owner === pool && balance.mint) {
      pre.set(`${balance.accountIndex ?? ""}:${balance.mint}`, balance);
    }
  }
  for (const balance of tx.meta?.postTokenBalances ?? []) {
    if (balance?.owner === pool && balance.mint) {
      post.set(`${balance.accountIndex ?? ""}:${balance.mint}`, balance);
    }
  }

  const deltas = new Map<string, number>();
  const keys = new Set([...pre.keys(), ...post.keys()]);
  for (const key of keys) {
    const before = pre.get(key);
    const after = post.get(key);
    const balance = after ?? before;
    if (!balance?.mint) continue;
    if (balance.mint !== mint && balance.mint !== SOL_MINT) continue;
    const delta = tokenAmount(after) - tokenAmount(before);
    if (delta !== 0) deltas.set(balance.mint, (deltas.get(balance.mint) ?? 0) + delta);
  }

  return {
    baseDelta: deltas.get(mint) ?? 0,
    solDelta: deltas.get(SOL_MINT) ?? 0,
  };
}

function firstAccountKey(tx: RpcTransactionResult): string {
  const first = tx.transaction?.message?.accountKeys?.[0];
  if (typeof first === "string") return first;
  return typeof first?.pubkey === "string" ? first.pubkey : "";
}

/**
 * Normalizes one RPC transaction into a scanned pool trade (or a non-trade
 * marker). Returns `null` when the RPC has no such transaction, so the caller
 * can retry it later instead of marking it scanned.
 */
export function parsePoolTradeTransaction(
  signature: string,
  tx: RpcTransactionResult | null,
  pool: string,
  mint: string,
  fallbackBlockTime?: number | null,
): ParsedPoolScan | null {
  if (!tx) return null;

  const blockTime =
    typeof tx.blockTime === "number" && Number.isFinite(tx.blockTime)
      ? tx.blockTime
      : typeof fallbackBlockTime === "number" && Number.isFinite(fallbackBlockTime)
        ? fallbackBlockTime
        : null;

  if (tx.meta?.err !== null && tx.meta?.err !== undefined) {
    return { signature, blockTime, trade: null };
  }

  const wallet = firstAccountKey(tx);
  if (!isSolanaAddress(wallet)) return { signature, blockTime, trade: null };

  const { baseDelta, solDelta } = poolVaultDeltas(tx, pool, mint);
  let side: "buy" | "sell" | null = null;
  if (baseDelta < 0 && solDelta > 0) side = "buy";
  else if (baseDelta > 0 && solDelta < 0) side = "sell";
  if (!side || blockTime === null) return { signature, blockTime, trade: null };

  return {
    signature,
    blockTime,
    trade: {
      signature,
      wallet,
      side,
      baseAmount: Math.abs(baseDelta),
      quoteAmountSol: Math.abs(solDelta),
      blockTime,
    },
  };
}

export interface FetchTransactionsResult {
  scans: ParsedPoolScan[];
  failures: { signature: string; error: string }[];
}

/**
 * Fetches and parses the given signatures with bounded concurrency. Failures
 * are returned per signature so a partial batch can still be persisted and
 * the failed ones retried on the next sync.
 */
export async function fetchPoolTransactions(
  signatures: PoolSignature[],
  pool: string,
  mint: string,
  options: RpcOptions & { concurrency?: number } = {},
): Promise<FetchTransactionsResult> {
  const scans: ParsedPoolScan[] = [];
  const failures: { signature: string; error: string }[] = [];
  if (signatures.length === 0) return { scans, failures };

  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, signatures.length));
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < signatures.length) {
      const entry = signatures[cursor];
      cursor += 1;
      if (!entry) continue;
      try {
        const tx = await rpcCall<RpcTransactionResult | null>(
          "getTransaction",
          [
            entry.signature,
            {
              encoding: "json",
              maxSupportedTransactionVersion: 1,
              commitment: "finalized",
            },
          ],
          options,
        );
        const scan = parsePoolTradeTransaction(
          entry.signature,
          tx,
          pool,
          mint,
          entry.blockTime,
        );
        if (scan) scans.push(scan);
        else failures.push({ signature: entry.signature, error: "交易不存在或已被清理" });
      } catch (error) {
        failures.push({ signature: entry.signature, error: shortError(error) });
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { scans, failures };
}
