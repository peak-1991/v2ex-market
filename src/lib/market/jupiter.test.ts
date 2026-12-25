import { afterEach, describe, expect, it, vi } from "vitest";
import { SOL_MINT } from "./config";
import { ProviderError } from "./http";
import {
  fetchJupiterOverview,
  fetchJupiterSol,
  parseJupiterSol,
  parseJupiterTokenOverview,
  type JupiterToken,
} from "./jupiter";

const MINT = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const POOL = "PoolMain1111111111111111111111111111111111";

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

function makeToken(overrides: Partial<JupiterToken> = {}): JupiterToken {
  return {
    id: MINT,
    name: "V2EX",
    symbol: "V2EX",
    icon: "https://static.datapi.jup.ag/token-icons/v2ex.webp",
    twitter: "https://x.com/V2EX",
    website: "https://www.v2ex.com/",
    circSupply: 999_998_173.567633,
    totalSupply: 999_998_173.567633,
    fdv: 1_789_893.65,
    mcap: 1_789_893.65,
    usdPrice: 0.0017899,
    liquidity: 66_584.13,
    launchpad: "pump.fun",
    graduatedPool: POOL,
    graduatedAt: "2025-07-07T17:00:34Z",
    stats24h: {
      priceChange: 10.27,
      buyVolume: 2589.98,
      sellVolume: 612.62,
      numBuys: 36,
      numSells: 27,
      numTraders: 27,
    },
    ...overrides,
  };
}

describe("parseJupiterTokenOverview", () => {
  it("maps the exact mint match into a TokenOverview", () => {
    const overview = parseJupiterTokenOverview([{ id: "OtherToken" }, makeToken()], MINT, POOL);

    expect(overview.mint).toBe(MINT);
    expect(overview.name).toBe("V2EX");
    expect(overview.symbol).toBe("V2EX");
    expect(overview.priceUsd).toBe(0.0017899);
    expect(overview.priceSol).toBeNull();
    expect(overview.change24hPct).toBe(10.27);
    expect(overview.high24hUsd).toBeNull();
    expect(overview.low24hUsd).toBeNull();
    expect(overview.volume24hUsd).toBeCloseTo(3202.6, 6);
    expect(overview.liquidityUsd).toBeCloseTo(133_168.26, 6);
    expect(overview.marketCapUsd).toBe(1_789_893.65);
    expect(overview.fdvUsd).toBe(1_789_893.65);
    expect(overview.txns24h).toEqual({
      buys: 36,
      sells: 27,
      buyers: null,
      sellers: null,
      uniqueTraders: 27,
    });
    expect(overview.imageUrl).toBe("https://static.datapi.jup.ag/token-icons/v2ex.webp");
    expect(overview.websites).toEqual([{ label: "Website", url: "https://www.v2ex.com/" }]);
    expect(overview.socials).toEqual([{ type: "twitter", url: "https://x.com/V2EX" }]);
    expect(overview.primaryPool).toEqual({
      address: POOL,
      dex: "PumpSwap",
      pairLabel: "V2EX / SOL",
      liquidityUsd: overview.liquidityUsd,
      volume24hUsd: overview.volume24hUsd,
      priceUsd: 0.0017899,
      priceSol: null,
      createdAt: "2025-07-07T17:00:34.000Z",
      feePct: null,
    });
  });

  it("derives market cap and FDV from supply when they are missing", () => {
    const overview = parseJupiterTokenOverview(
      [makeToken({ mcap: undefined, fdv: undefined })],
      MINT,
      POOL,
    );
    expect(overview.marketCapUsd).toBeCloseTo(0.0017899 * 999_998_173.567633, 3);
    expect(overview.fdvUsd).toBeCloseTo(0.0017899 * 999_998_173.567633, 3);
  });

  it("drops unsafe metadata URLs and tolerates missing 24h stats", () => {
    const overview = parseJupiterTokenOverview(
      [
        makeToken({
          icon: "javascript:alert(1)",
          twitter: "not a url",
          website: "",
          stats24h: undefined,
        }),
      ],
      MINT,
      POOL,
    );
    expect(overview.imageUrl).toBeNull();
    expect(overview.websites).toEqual([]);
    expect(overview.socials).toEqual([]);
    expect(overview.change24hPct).toBeNull();
    expect(overview.volume24hUsd).toBeNull();
    expect(overview.txns24h).toBeNull();
  });

  it("uses the launchpad name when the graduated pool is not the configured pool", () => {
    const overview = parseJupiterTokenOverview(
      [makeToken({ graduatedPool: "SomeOtherPool" })],
      MINT,
      POOL,
    );
    expect(overview.primaryPool.address).toBe(POOL);
    expect(overview.primaryPool.dex).toBe("Pump.fun");
  });

  it("throws a ProviderError on invalid payloads", () => {
    expect(() => parseJupiterTokenOverview({}, MINT, POOL)).toThrow(ProviderError);
    expect(() => parseJupiterTokenOverview([], MINT, POOL)).toThrow(ProviderError);
    expect(() => parseJupiterTokenOverview([makeToken({ usdPrice: 0 })], MINT, POOL)).toThrow(
      ProviderError,
    );
    expect(() =>
      parseJupiterTokenOverview([makeToken({ usdPrice: Number.NaN })], MINT, POOL),
    ).toThrow(ProviderError);
  });
});

describe("parseJupiterSol", () => {
  it("reads the SOL price, rolling 24h change and market cap", () => {
    const payload = [
      {
        id: SOL_MINT,
        symbol: "SOL",
        usdPrice: 62.317,
        mcap: 37_177_269_388.02,
        fdv: 39_874_061_346.61,
        stats24h: { priceChange: 3.19 },
      },
    ];
    expect(parseJupiterSol(payload)).toEqual({
      priceUsd: 62.317,
      change24hPct: 3.19,
      marketCapUsd: 37_177_269_388.02,
    });
  });

  it("falls back to FDV and tolerates missing stats", () => {
    expect(
      parseJupiterSol([{ id: SOL_MINT, usdPrice: 62.3, fdv: 39_874_061_346.61, stats24h: {} }]),
    ).toEqual({
      priceUsd: 62.3,
      change24hPct: null,
      marketCapUsd: 39_874_061_346.61,
    });
    expect(parseJupiterSol([{ id: SOL_MINT, usdPrice: 62.3 }])).toEqual({
      priceUsd: 62.3,
      change24hPct: null,
      marketCapUsd: null,
    });
  });

  it("throws when the SOL price is missing or invalid", () => {
    expect(() => parseJupiterSol([{ id: SOL_MINT, stats24h: { priceChange: 3.19 } }])).toThrow(
      ProviderError,
    );
    expect(() => parseJupiterSol([{ id: SOL_MINT, usdPrice: 0 }])).toThrow(ProviderError);
    expect(() => parseJupiterSol([{ id: "Other" }])).toThrow(ProviderError);
  });
});

describe("fetch helpers", () => {
  it("fetchJupiterOverview queries the token search endpoint and parses the response", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse([makeToken()]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const overview = await fetchJupiterOverview(MINT, POOL);
    expect(overview.priceUsd).toBe(0.0017899);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(MINT)}`,
    );
  });

  it("fetchJupiterSol queries the SOL mint and parses the response", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse([
        {
          id: SOL_MINT,
          usdPrice: 62.317,
          mcap: 37_177_269_388.02,
          stats24h: { priceChange: 3.19 },
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const sol = await fetchJupiterSol();
    expect(sol).toEqual({
      priceUsd: 62.317,
      change24hPct: 3.19,
      marketCapUsd: 37_177_269_388.02,
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(SOL_MINT)}`,
    );
  });

  it("surfaces HTTP failures as ProviderError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ message: "down" }, false, 429)));
    await expect(fetchJupiterOverview(MINT, POOL)).rejects.toBeInstanceOf(ProviderError);
    await expect(fetchJupiterSol()).rejects.toBeInstanceOf(ProviderError);
  });
});
