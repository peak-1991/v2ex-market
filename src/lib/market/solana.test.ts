import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "./http";
import {
  fetchCoinbaseSol,
  fetchCoinPaprikaSolStats,
  fetchKrakenSol,
  parseCoinbaseTicker,
  parseCoinPaprikaTicker,
  parseKrakenTicker,
  type KrakenTickerPayload,
} from "./solana";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("parseKrakenTicker", () => {
  it("reads the last trade price from the first result entry", () => {
    const payload: KrakenTickerPayload = {
      error: [],
      result: { SOLUSD: { a: ["61.26", "1", "1.0"], c: ["61.25", "0.5"], o: "59.04" } },
    };
    expect(parseKrakenTicker(payload)).toEqual({ priceUsd: 61.25, source: "kraken" });
  });

  it("accepts alternate Kraken asset keys", () => {
    const payload: KrakenTickerPayload = {
      error: [],
      result: { XXSOLZUSD: { c: ["60.9", "12"] } },
    };
    expect(parseKrakenTicker(payload)).toEqual({ priceUsd: 60.9, source: "kraken" });
  });

  it("throws a ProviderError on Kraken errors and malformed payloads", () => {
    expect(() =>
      parseKrakenTicker({ error: ["EQuery:Unknown asset pair"] }),
    ).toThrow(ProviderError);
    expect(() => parseKrakenTicker({})).toThrow(ProviderError);
    expect(() => parseKrakenTicker({ result: { SOLUSD: { c: [] } } })).toThrow(ProviderError);
    expect(() => parseKrakenTicker({ result: { SOLUSD: { c: ["0"] } } })).toThrow(ProviderError);
    expect(() => parseKrakenTicker({ result: { SOLUSD: { c: ["nope"] } } })).toThrow(ProviderError);
  });
});

describe("parseCoinbaseTicker", () => {
  it("parses the latest trade price", () => {
    expect(parseCoinbaseTicker({ ask: "61.29", bid: "61.27", price: "61.28", volume: "1000" })).toEqual({
      priceUsd: 61.28,
      source: "coinbase",
    });
  });

  it("rejects missing or non-positive prices", () => {
    expect(() => parseCoinbaseTicker(null)).toThrow(ProviderError);
    expect(() => parseCoinbaseTicker({ price: "0" })).toThrow(ProviderError);
    expect(() => parseCoinbaseTicker({ price: "abc" })).toThrow(ProviderError);
  });
});

describe("parseCoinPaprikaTicker", () => {
  it("reads the rolling 24h change and market cap for solana", () => {
    expect(
      parseCoinPaprikaTicker({
        id: "sol-solana",
        quotes: {
          USD: {
            price: 62.32,
            market_cap: 37_180_876_401,
            percent_change_24h: 2.87,
          },
        },
      }),
    ).toEqual({ change24hPct: 2.87, marketCapUsd: 37_180_876_401 });
  });

  it("keeps one valid stat when the other is missing", () => {
    expect(parseCoinPaprikaTicker({ quotes: { USD: { percent_change_24h: -1.2 } } })).toEqual({
      change24hPct: -1.2,
      marketCapUsd: null,
    });
    expect(parseCoinPaprikaTicker({ quotes: { USD: { market_cap: 30_000_000_000 } } })).toEqual({
      change24hPct: null,
      marketCapUsd: 30_000_000_000,
    });
  });

  it("throws a ProviderError on errors and unusable payloads", () => {
    expect(() => parseCoinPaprikaTicker({ error: "id not found" })).toThrow(ProviderError);
    expect(() => parseCoinPaprikaTicker(null)).toThrow(ProviderError);
    expect(() => parseCoinPaprikaTicker({ quotes: {} })).toThrow(ProviderError);
    expect(() =>
      parseCoinPaprikaTicker({ quotes: { USD: { percent_change_24h: "nope", market_cap: 0 } } }),
    ).toThrow(ProviderError);
  });
});

describe("fetch helpers", () => {
  it("fetchKrakenSol requests the SOL/USD ticker and parses the response", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ error: [], result: { SOLUSD: { c: ["61.25", "0.5"] } } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const sol = await fetchKrakenSol();
    expect(sol).toEqual({ priceUsd: 61.25, source: "kraken" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.kraken.com/0/public/Ticker?pair=SOLUSD",
    );
  });

  it("fetchCoinbaseSol requests the SOL-USD ticker and parses the response", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ price: "61.28", bid: "61.27" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const sol = await fetchCoinbaseSol();
    expect(sol).toEqual({ priceUsd: 61.28, source: "coinbase" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.exchange.coinbase.com/products/SOL-USD/ticker",
    );
  });

  it("fetchCoinPaprikaSolStats requests the SOL ticker and parses the response", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({
        quotes: { USD: { market_cap: 37_180_876_401, percent_change_24h: 2.87 } },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const stats = await fetchCoinPaprikaSolStats();
    expect(stats).toEqual({ change24hPct: 2.87, marketCapUsd: 37_180_876_401 });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.coinpaprika.com/v1/tickers/sol-solana?quotes=USD",
    );
  });

  it("surfaces HTTP failures as ProviderError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ message: "down" }, false, 503)));
    await expect(fetchKrakenSol()).rejects.toBeInstanceOf(ProviderError);
    await expect(fetchCoinbaseSol()).rejects.toBeInstanceOf(ProviderError);
    await expect(fetchCoinPaprikaSolStats()).rejects.toBeInstanceOf(ProviderError);
  });
});
