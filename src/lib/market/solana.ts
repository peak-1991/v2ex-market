import { ProviderError, fetchJson } from "./http";
import type { SolanaPrice } from "./types";

const KRAKEN_TICKER_URL = "https://api.kraken.com/0/public/Ticker?pair=SOLUSD";
const COINBASE_TICKER_URL = "https://api.exchange.coinbase.com/products/SOL-USD/ticker";

export interface KrakenTickerPayload {
  error?: string[];
  result?: Record<string, unknown>;
}

/**
 * Kraken ticker: `c` is [last trade closed price, lot volume]. The result key
 * varies by asset naming (e.g. SOLUSD / XXSOLZUSD), so the first non-`last`
 * entry is used.
 */
export function parseKrakenTicker(payload: KrakenTickerPayload): SolanaPrice {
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

export async function fetchKrakenSol(): Promise<SolanaPrice> {
  const payload = await fetchJson<KrakenTickerPayload>(KRAKEN_TICKER_URL, {
    provider: "kraken",
  });
  return parseKrakenTicker(payload);
}

/** Coinbase Exchange ticker: `price` is the latest trade price as a string. */
export function parseCoinbaseTicker(payload: unknown): SolanaPrice {
  const raw = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const price = raw ? Number(raw.price) : Number.NaN;
  if (!Number.isFinite(price) || price <= 0) {
    throw new ProviderError("coinbase", "Coinbase 返回的 SOL 价格无效");
  }
  return { priceUsd: price, source: "coinbase" };
}

export async function fetchCoinbaseSol(): Promise<SolanaPrice> {
  const payload = await fetchJson<unknown>(COINBASE_TICKER_URL, { provider: "coinbase" });
  return parseCoinbaseTicker(payload);
}
