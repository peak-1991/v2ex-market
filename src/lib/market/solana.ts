import { ProviderError, fetchJson } from "./http";
import type { SolanaSpotPrice } from "./types";

const KRAKEN_TICKER_URL = "https://api.kraken.com/0/public/Ticker?pair=SOLUSD";
const COINBASE_TICKER_URL = "https://api.exchange.coinbase.com/products/SOL-USD/ticker";
const COINGECKO_SOL_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true&include_market_cap=true";

export interface KrakenTickerPayload {
  error?: string[];
  result?: Record<string, unknown>;
}

/** Rolling 24h change and market cap for SOL, from a secondary stats API. */
export interface SolanaMarketStats {
  change24hPct: number | null;
  marketCapUsd: number | null;
}

/**
 * Kraken ticker: `c` is [last trade closed price, lot volume]. The result key
 * varies by asset naming (e.g. SOLUSD / XXSOLZUSD), so the first non-`last`
 * entry is used.
 */
export function parseKrakenTicker(payload: KrakenTickerPayload): SolanaSpotPrice {
  if (payload.error && payload.error.length > 0) {
    throw new ProviderError("kraken", `Kraken：${payload.error.join("；")}`);
  }
  const result = payload.result;
  if (!result) throw new ProviderError("kraken", "Kraken 返回了空结果");

  const raw = Object.entries(result).find(([key]) => key !== "last")?.[1];
  const entry = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const last = Array.isArray(entry?.c) ? Number(entry.c[0]) : Number.NaN;
  if (!Number.isFinite(last) || last <= 0) {
    throw new ProviderError("kraken", "Kraken 返回的 SOL 价格无效");
  }

  return { priceUsd: last, source: "kraken" };
}

export async function fetchKrakenSol(): Promise<SolanaSpotPrice> {
  const payload = await fetchJson<KrakenTickerPayload>(KRAKEN_TICKER_URL, {
    provider: "kraken",
  });
  return parseKrakenTicker(payload);
}

/** Coinbase Exchange ticker: `price` is the latest trade price as a string. */
export function parseCoinbaseTicker(payload: unknown): SolanaSpotPrice {
  const raw = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const price = raw ? Number(raw.price) : Number.NaN;
  if (!Number.isFinite(price) || price <= 0) {
    throw new ProviderError("coinbase", "Coinbase 返回的 SOL 价格无效");
  }
  return { priceUsd: price, source: "coinbase" };
}

export async function fetchCoinbaseSol(): Promise<SolanaSpotPrice> {
  const payload = await fetchJson<unknown>(COINBASE_TICKER_URL, { provider: "coinbase" });
  return parseCoinbaseTicker(payload);
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * CoinGecko simple price keyed by coin id:
 * `{ solana: { usd, usd_24h_change, usd_market_cap } }`.
 */
export function parseCoinGeckoSimplePrice(payload: unknown): SolanaMarketStats {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const solanaRaw = root?.solana;
  const solana =
    solanaRaw && typeof solanaRaw === "object" ? (solanaRaw as Record<string, unknown>) : null;
  if (!solana) {
    throw new ProviderError("coingecko", "CoinGecko 未返回 Solana 行情");
  }

  const change24hPct = finiteNumberOrNull(solana.usd_24h_change);
  const rawCap = finiteNumberOrNull(solana.usd_market_cap);
  const marketCapUsd = rawCap !== null && rawCap > 0 ? rawCap : null;
  if (change24hPct === null && marketCapUsd === null) {
    throw new ProviderError("coingecko", "CoinGecko 返回的 SOL 24 小时涨跌与市值无效");
  }
  return { change24hPct, marketCapUsd };
}

export async function fetchCoinGeckoSolStats(): Promise<SolanaMarketStats> {
  const payload = await fetchJson<unknown>(COINGECKO_SOL_URL, { provider: "coingecko" });
  return parseCoinGeckoSimplePrice(payload);
}
