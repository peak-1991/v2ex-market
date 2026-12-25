import { SOL_MINT } from "./config";
import { formatDexName } from "./geckoterminal";
import { ProviderError, fetchJson } from "./http";
import type { PoolSummary, TokenOverview, TxnStats } from "./types";

const DS_BASE = "https://api.dexscreener.com/latest/dex";

export interface DsPair {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  quoteToken?: { address?: string; name?: string; symbol?: string };
  priceUsd?: string;
  priceNative?: string;
  txns?: {
    h24?: { buys?: number; sells?: number };
  };
  volume?: { h24?: number };
  priceChange?: { h24?: number; h6?: number; h1?: number };
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  info?: {
    imageUrl?: string;
    websites?: { url?: string; label?: string }[];
    socials?: { url?: string; type?: string }[];
  };
}

export interface DsTokenResponse {
  pairs?: DsPair[] | null;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function safeUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function validPairs(pairs: DsPair[] | null | undefined, mint: string): DsPair[] {
  if (!Array.isArray(pairs)) return [];
  return pairs.filter((pair) => {
    if (!pair || pair.chainId !== "solana") return false;
    if (pair.baseToken?.address !== mint) return false;
    const price = numOrNull(pair.priceUsd);
    return price !== null && price > 0;
  });
}

function liquidityOf(pair: DsPair): number {
  return numOrNull(pair.liquidity?.usd) ?? 0;
}

/**
 * Picks the configured main pool when present; otherwise the deepest SOL-quoted
 * pair, so the overview always describes the same market the chart uses.
 */
export function pickDexScreenerPair(
  pairs: DsPair[] | null | undefined,
  mint: string,
  pool: string,
): DsPair | null {
  const candidates = validPairs(pairs, mint);
  if (candidates.length === 0) return null;

  const exact = candidates.find((pair) => pair.pairAddress === pool);
  if (exact) return exact;

  const solQuoted = candidates
    .filter((pair) => pair.quoteToken?.address === SOL_MINT)
    .sort((a, b) => liquidityOf(b) - liquidityOf(a));
  if (solQuoted[0]) return solQuoted[0];

  return candidates.sort((a, b) => liquidityOf(b) - liquidityOf(a))[0] ?? null;
}

export function parseDexScreenerOverview(
  payload: DsTokenResponse,
  mint: string,
  pool: string,
): TokenOverview {
  const pair = pickDexScreenerPair(payload.pairs, mint, pool);
  if (!pair) {
    throw new ProviderError("dexscreener", "DexScreener 未找到 V2EX / SOL 交易对");
  }

  const priceUsd = numOrNull(pair.priceUsd);
  if (priceUsd === null || priceUsd <= 0) {
    throw new ProviderError("dexscreener", "DexScreener 返回的价格无效");
  }

  const priceNative = numOrNull(pair.priceNative);
  const priceSol = priceNative !== null && priceNative > 0 ? priceNative : null;
  const volume24hUsd = numOrNull(pair.volume?.h24);
  const liquidityUsd = numOrNull(pair.liquidity?.usd);
  const marketCapUsd = numOrNull(pair.marketCap);
  const fdvUsd = numOrNull(pair.fdv);
  const change24hPct = numOrNull(pair.priceChange?.h24);
  const createdAtMs = numOrNull(pair.pairCreatedAt);
  const createdAt =
    createdAtMs !== null && createdAtMs > 0 ? new Date(createdAtMs).toISOString() : null;

  let txns24h: TxnStats | null = null;
  if (pair.txns?.h24) {
    txns24h = {
      buys: Number.isFinite(pair.txns.h24.buys) ? Number(pair.txns.h24.buys) : 0,
      sells: Number.isFinite(pair.txns.h24.sells) ? Number(pair.txns.h24.sells) : 0,
    };
  }

  const baseSymbol = pair.baseToken?.symbol?.trim() || "V2EX";
  const quoteSymbol = pair.quoteToken?.symbol?.trim() || "SOL";
  const dex = formatDexName(pair.dexId);
  const poolAddress = pair.pairAddress || pool;

  const primaryPool: PoolSummary = {
    address: poolAddress,
    dex,
    pairLabel: `${baseSymbol} / ${quoteSymbol}`,
    liquidityUsd,
    volume24hUsd,
    priceUsd,
    priceSol,
    createdAt,
    feePct: null,
  };

  const websites = (pair.info?.websites ?? [])
    .map((site) => ({ label: site.label?.trim() || "Website", url: safeUrl(site.url) }))
    .filter((site): site is { label: string; url: string } => site.url !== null);

  const socials = (pair.info?.socials ?? [])
    .map((social) => ({ type: social.type?.trim() || "social", url: safeUrl(social.url) }))
    .filter((social): social is { type: string; url: string } => social.url !== null);

  return {
    mint,
    name: pair.baseToken?.name?.trim() || "V2EX",
    symbol: baseSymbol,
    priceUsd,
    priceSol,
    change24hPct,
    high24hUsd: null,
    low24hUsd: null,
    volume24hUsd,
    liquidityUsd,
    marketCapUsd,
    fdvUsd,
    txns24h,
    imageUrl: safeUrl(pair.info?.imageUrl),
    websites,
    socials,
    primaryPool,
  };
}

export async function fetchDexScreenerOverview(mint: string, pool: string): Promise<TokenOverview> {
  const url = `${DS_BASE}/tokens/${encodeURIComponent(mint)}`;
  const payload = await fetchJson<DsTokenResponse>(url, { provider: "dexscreener" });
  return parseDexScreenerOverview(payload, mint, pool);
}
