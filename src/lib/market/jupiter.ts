import { SOL_MINT } from "./config";
import { formatDexName } from "./geckoterminal";
import { ProviderError, fetchJson } from "./http";
import type { PoolSummary, TokenOverview, TxnStats } from "./types";

const JUP_BASE = "https://lite-api.jup.ag";

export interface JupiterTokenStats {
  priceChange?: number | null;
  buyVolume?: number | null;
  sellVolume?: number | null;
  numBuys?: number | null;
  numSells?: number | null;
  numTraders?: number | null;
}

export interface JupiterToken {
  id?: string;
  name?: string;
  symbol?: string;
  icon?: string;
  twitter?: string;
  website?: string;
  circSupply?: number;
  totalSupply?: number;
  fdv?: number;
  mcap?: number;
  usdPrice?: number;
  liquidity?: number;
  launchpad?: string;
  graduatedPool?: string;
  graduatedAt?: string;
  stats24h?: JupiterTokenStats;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveOrNull(value: unknown): number | null {
  const n = finiteOrNull(value);
  return n !== null && n > 0 ? n : null;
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

function safeIso(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function findJupiterToken(payload: unknown, mint: string): JupiterToken {
  if (!Array.isArray(payload)) {
    throw new ProviderError("jupiter", "Jupiter 返回了无效的代币数据");
  }
  const token = payload.find(
    (item): item is JupiterToken =>
      Boolean(item) && typeof item === "object" && (item as JupiterToken).id === mint,
  );
  if (!token) {
    throw new ProviderError("jupiter", "Jupiter 未找到该代币");
  }
  return token;
}

function parseJupiterTxns(stats: JupiterTokenStats | null): TxnStats | null {
  if (!stats) return null;
  const buys = finiteOrNull(stats.numBuys);
  const sells = finiteOrNull(stats.numSells);
  if (buys === null && sells === null) return null;
  return {
    buys: Math.max(0, buys ?? 0),
    sells: Math.max(0, sells ?? 0),
    buyers: null,
    sellers: null,
    uniqueTraders: finiteOrNull(stats.numTraders),
  };
}

function parseJupiterVolume(stats: JupiterTokenStats | null): number | null {
  if (!stats) return null;
  const buy = finiteOrNull(stats.buyVolume);
  const sell = finiteOrNull(stats.sellVolume);
  if (buy === null && sell === null) return null;
  return Math.max(0, buy ?? 0) + Math.max(0, sell ?? 0);
}

/**
 * Jupiter Tokens v2 search result for one mint. The endpoint returns an array
 * of matching tokens; the exact mint match is used. `liquidity` is one-sided,
 * so it is doubled to match the two-sided reserve_in_usd convention.
 */
export function parseJupiterTokenOverview(
  payload: unknown,
  mint: string,
  pool: string,
): TokenOverview {
  const token = findJupiterToken(payload, mint);
  const priceUsd = positiveOrNull(token.usdPrice);
  if (priceUsd === null) {
    throw new ProviderError("jupiter", "Jupiter 返回的价格无效");
  }

  const stats = token.stats24h && typeof token.stats24h === "object" ? token.stats24h : null;
  const symbol = token.symbol?.trim() || "V2EX";
  const name = token.name?.trim() || "V2EX";
  const liquidityRaw = positiveOrNull(token.liquidity);
  const liquidityUsd = liquidityRaw !== null ? liquidityRaw * 2 : null;
  const volume24hUsd = parseJupiterVolume(stats);
  const circSupply = positiveOrNull(token.circSupply);
  const totalSupply = positiveOrNull(token.totalSupply);
  const mcap = positiveOrNull(token.mcap);
  const fdv = positiveOrNull(token.fdv);
  const marketCapUsd = mcap ?? (circSupply !== null ? priceUsd * circSupply : null);
  const fdvUsd = fdv ?? (totalSupply !== null ? priceUsd * totalSupply : null);

  const dexId = token.graduatedPool === pool ? "pumpswap" : (token.launchpad ?? "pumpswap");
  const dex = formatDexName(dexId);
  const primaryPool: PoolSummary = {
    address: pool,
    dex,
    pairLabel: `${symbol} / SOL`,
    liquidityUsd,
    volume24hUsd,
    priceUsd,
    priceSol: null,
    createdAt: safeIso(token.graduatedAt),
    feePct: null,
  };

  const website = safeUrl(token.website);
  const twitter = safeUrl(token.twitter);

  return {
    mint,
    name,
    symbol,
    priceUsd,
    priceSol: null,
    change24hPct: stats ? finiteOrNull(stats.priceChange) : null,
    high24hUsd: null,
    low24hUsd: null,
    volume24hUsd,
    liquidityUsd,
    marketCapUsd,
    fdvUsd,
    txns24h: parseJupiterTxns(stats),
    imageUrl: safeUrl(token.icon),
    websites: website ? [{ label: "Website", url: website }] : [],
    socials: twitter ? [{ type: "twitter", url: twitter }] : [],
    primaryPool,
  };
}

/** SOL/USD spot price plus rolling 24h change and market cap from Jupiter. */
export interface JupiterSolData {
  priceUsd: number;
  change24hPct: number | null;
  marketCapUsd: number | null;
}

export function parseJupiterSol(payload: unknown, mint: string = SOL_MINT): JupiterSolData {
  const token = findJupiterToken(payload, mint);
  const priceUsd = positiveOrNull(token.usdPrice);
  if (priceUsd === null) {
    throw new ProviderError("jupiter", "Jupiter 返回的 SOL 价格无效");
  }
  const stats = token.stats24h && typeof token.stats24h === "object" ? token.stats24h : null;
  const change24hPct = stats ? finiteOrNull(stats.priceChange) : null;
  const marketCapUsd = positiveOrNull(token.mcap) ?? positiveOrNull(token.fdv);
  return { priceUsd, change24hPct, marketCapUsd };
}

function tokenSearchUrl(mint: string): string {
  return `${JUP_BASE}/tokens/v2/search?query=${encodeURIComponent(mint)}`;
}

export async function fetchJupiterOverview(mint: string, pool: string): Promise<TokenOverview> {
  const payload = await fetchJson<unknown>(tokenSearchUrl(mint), { provider: "jupiter" });
  return parseJupiterTokenOverview(payload, mint, pool);
}

export async function fetchJupiterSol(): Promise<JupiterSolData> {
  const payload = await fetchJson<unknown>(tokenSearchUrl(SOL_MINT), { provider: "jupiter" });
  return parseJupiterSol(payload, SOL_MINT);
}
