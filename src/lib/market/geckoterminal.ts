import { ProviderError, fetchJson } from "./http";
import type { PoolSummary, TokenOverview, TxnStats } from "./types";

const GT_BASE = "https://api.geckoterminal.com/api/v2";

export interface GtErrorItem {
  status?: string;
  title?: string;
}

export interface GtPoolAttributes {
  name?: string;
  address?: string;
  base_token_price_usd?: string;
  quote_token_price_usd?: string;
  reserve_in_usd?: string;
  fdv_usd?: string;
  market_cap_usd?: string;
  pool_created_at?: string;
  pool_fee_percentage?: string | number | null;
  volume_usd?: { h24?: string };
  price_change_percentage?: { h24?: string };
  transactions?: {
    h24?: {
      buys?: number;
      sells?: number;
      buyers?: number;
      sellers?: number;
      unique_traders?: number;
    };
  };
}

export interface GtPoolPayload {
  data?: {
    attributes?: GtPoolAttributes;
    relationships?: {
      dex?: { data?: { id?: string } };
    };
  };
  errors?: GtErrorItem[];
}

export interface GtTokenAttributes {
  name?: string;
  symbol?: string;
  address?: string;
  image_url?: string;
  decimals?: number;
  normalized_total_supply?: string;
  total_supply?: string;
}

export interface GtTokenPayload {
  data?: { attributes?: GtTokenAttributes };
  errors?: GtErrorItem[];
}

export interface GtTradeAttributes {
  block_number?: number;
  block_timestamp?: string;
  tx_hash?: string;
  tx_from_address?: string;
  kind?: string;
  from_token_amount?: string;
  to_token_amount?: string;
  volume_in_usd?: string;
  is_anomalous?: boolean;
}

export interface GtTradesPayload {
  data?: { id?: string; type?: string; attributes?: GtTradeAttributes }[];
  errors?: GtErrorItem[];
}

/** A normalized pool trade. `kind` is from the base token (V2EX) perspective. */
export interface RawTrade {
  address: string;
  kind: "buy" | "sell";
  volumeUsd: number;
  /** ISO 8601 timestamp. */
  timestamp: string;
  txHash: string | null;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function gtError(payload: { errors?: GtErrorItem[] }): { status?: number; message: string } | null {
  const first = payload.errors?.[0];
  if (!first) return null;
  const statusNumber = first.status !== undefined ? Number(first.status) : undefined;
  return {
    status: Number.isFinite(statusNumber) ? statusNumber : undefined,
    message: [first.status, first.title].filter(Boolean).join(" ") || "未知错误",
  };
}

function throwIfGtError(payload: { errors?: GtErrorItem[] }): void {
  const error = gtError(payload);
  if (error) {
    throw new ProviderError("geckoterminal", `GeckoTerminal：${error.message}`, {
      status: error.status,
    });
  }
}

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isSolanaAddress(value: unknown): value is string {
  return typeof value === "string" && BASE58_ADDRESS.test(value);
}

/**
 * Normalizes GeckoTerminal pool trades. Each item's `tx_from_address` is the
 * wallet that initiated the swap; `kind` is buy/sell of the pool's base token.
 * Malformed items (bad wallet, unknown side, non-numeric volume/time) are dropped.
 */
export function parseGtTrades(payload: GtTradesPayload): RawTrade[] {
  throwIfGtError(payload);
  const items = payload.data;
  if (!Array.isArray(items)) return [];

  const trades: RawTrade[] = [];
  for (const item of items) {
    const attrs = item?.attributes;
    if (!attrs) continue;

    const address = typeof attrs.tx_from_address === "string" ? attrs.tx_from_address.trim() : "";
    if (!isSolanaAddress(address)) continue;

    const kind = typeof attrs.kind === "string" ? attrs.kind.trim().toLowerCase() : "";
    if (kind !== "buy" && kind !== "sell") continue;

    const volumeUsd = Number(attrs.volume_in_usd);
    if (!Number.isFinite(volumeUsd) || volumeUsd < 0) continue;

    const ms = attrs.block_timestamp ? Date.parse(attrs.block_timestamp) : Number.NaN;
    if (!Number.isFinite(ms)) continue;

    trades.push({
      address,
      kind,
      volumeUsd,
      timestamp: new Date(ms).toISOString(),
      txHash: typeof attrs.tx_hash === "string" && attrs.tx_hash ? attrs.tx_hash : null,
    });
  }
  return trades;
}

/** Most recent main-pool trades (GeckoTerminal returns the last 24h, capped at 300). */
export async function fetchGtTrades(pool: string): Promise<RawTrade[]> {
  const url = `${GT_BASE}/networks/solana/pools/${pool}/trades`;
  const payload = await fetchJson<GtTradesPayload>(url, { provider: "geckoterminal" });
  return parseGtTrades(payload);
}

export function formatDexName(dexId: string | null | undefined): string {
  if (!dexId) return "DEX";
  const known: Record<string, string> = {
    pumpswap: "PumpSwap",
    pumpfun: "Pump.fun",
    raydium: "Raydium",
    meteora: "Meteora",
    orca: "Orca",
    lifinity: "Lifinity",
    fluxbeam: "FluxBeam",
  };
  return known[dexId.toLowerCase()] ?? dexId.charAt(0).toUpperCase() + dexId.slice(1);
}

function parseGtTxns(attrs: GtPoolAttributes): TxnStats | null {
  const h24 = attrs.transactions?.h24;
  if (!h24) return null;
  return {
    buys: Number.isFinite(h24.buys) ? Number(h24.buys) : 0,
    sells: Number.isFinite(h24.sells) ? Number(h24.sells) : 0,
    buyers: numOrNull(h24.buyers),
    sellers: numOrNull(h24.sellers),
    uniqueTraders: numOrNull(h24.unique_traders),
  };
}

function safeIso(value: string | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Fallback overview built from the GeckoTerminal pool endpoint (plus optional
 * token metadata). Used when DexScreener is unavailable.
 */
export async function fetchGtPoolOverview(mint: string, pool: string): Promise<TokenOverview> {
  const poolUrl = `${GT_BASE}/networks/solana/pools/${pool}`;
  const tokenUrl = `${GT_BASE}/networks/solana/tokens/${mint}`;

  const tokenPromise = fetchJson<GtTokenPayload>(tokenUrl, { provider: "geckoterminal" })
    .then((payload) => payload.data?.attributes ?? null)
    .catch(() => null);

  const poolPayload = await fetchJson<GtPoolPayload>(poolUrl, { provider: "geckoterminal" });
  throwIfGtError(poolPayload);
  const attrs = poolPayload.data?.attributes;
  if (!attrs) throw new ProviderError("geckoterminal", "GeckoTerminal 未返回主池数据");

  const priceUsd = numOrNull(attrs.base_token_price_usd);
  if (priceUsd === null || priceUsd <= 0) {
    throw new ProviderError("geckoterminal", "GeckoTerminal 主池价格无效");
  }

  const tokenAttrs = await tokenPromise;
  const quotePriceUsd = numOrNull(attrs.quote_token_price_usd);
  const priceSol = quotePriceUsd && quotePriceUsd > 0 ? priceUsd / quotePriceUsd : null;
  const dexId = poolPayload.data?.relationships?.dex?.data?.id ?? null;
  const dex = formatDexName(dexId);
  const volume24hUsd = numOrNull(attrs.volume_usd?.h24);
  const liquidityUsd = numOrNull(attrs.reserve_in_usd);
  const name = tokenAttrs?.name?.trim() || "V2EX";
  const symbol = tokenAttrs?.symbol?.trim() || "V2EX";
  const pairLabel = attrs.name?.trim() || `${symbol} / SOL`;

  const primaryPool: PoolSummary = {
    address: pool,
    dex,
    pairLabel,
    liquidityUsd,
    volume24hUsd,
    priceUsd,
    priceSol,
    createdAt: safeIso(attrs.pool_created_at),
    feePct: numOrNull(attrs.pool_fee_percentage),
  };

  return {
    mint,
    name,
    symbol,
    priceUsd,
    priceSol,
    change24hPct: numOrNull(attrs.price_change_percentage?.h24),
    high24hUsd: null,
    low24hUsd: null,
    volume24hUsd,
    liquidityUsd,
    marketCapUsd: numOrNull(attrs.market_cap_usd),
    fdvUsd: numOrNull(attrs.fdv_usd),
    txns24h: parseGtTxns(attrs),
    imageUrl: tokenAttrs?.image_url ?? null,
    websites: [],
    socials: [],
    primaryPool,
  };
}
