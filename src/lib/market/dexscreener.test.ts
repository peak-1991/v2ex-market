import { describe, expect, it } from "vitest";
import { SOL_MINT } from "./config";
import {
  parseDexScreenerOverview,
  pickDexScreenerPair,
  type DsPair,
  type DsTokenResponse,
} from "./dexscreener";
import { ProviderError } from "./http";

const MINT = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const POOL = "PoolMain1111111111111111111111111111111111";
const OTHER_SOL_POOL = "PoolOtherSol11111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function pair(overrides: Partial<DsPair> = {}): DsPair {
  return {
    chainId: "solana",
    dexId: "pumpswap",
    pairAddress: POOL,
    baseToken: { address: MINT, name: "V2EX", symbol: "V2EX" },
    quoteToken: { address: SOL_MINT, name: "Wrapped SOL", symbol: "SOL" },
    priceUsd: "0.001771",
    priceNative: "0.00002881",
    txns: { h24: { buys: 20, sells: 20 } },
    volume: { h24: 2297.45 },
    priceChange: { h24: 11.2 },
    liquidity: { usd: 131592.52 },
    fdv: 1771173,
    marketCap: 1771173,
    pairCreatedAt: Date.UTC(2025, 6, 7, 17, 0, 34),
    info: {
      imageUrl: "https://coin-images.coingecko.com/coins/images/68228/large/v2ex.png",
      websites: [{ url: "https://www.v2ex.com", label: "Website" }],
      socials: [
        { url: "https://x.com/V2EX", type: "twitter" },
        { url: "javascript:alert(1)", type: "evil" },
      ],
    },
    ...overrides,
  };
}

describe("pickDexScreenerPair", () => {
  it("prefers the configured main pool over deeper pools", () => {
    const main = pair({ liquidity: { usd: 100 } });
    const deeper = pair({
      pairAddress: OTHER_SOL_POOL,
      liquidity: { usd: 9_999_999 },
    });
    expect(pickDexScreenerPair([deeper, main], MINT, POOL)).toBe(main);
  });

  it("falls back to the deepest SOL-quoted pair, then the deepest pair", () => {
    const shallowSol = pair({
      pairAddress: OTHER_SOL_POOL,
      liquidity: { usd: 500 },
    });
    const deepSol = pair({
      pairAddress: "PoolDeepSol11111111111111111111111111111",
      liquidity: { usd: 5_000 },
    });
    const deepUsdc = pair({
      pairAddress: "PoolDeepUsdc1111111111111111111111111111",
      quoteToken: { address: USDC, symbol: "USDC" },
      liquidity: { usd: 50_000 },
    });
    expect(pickDexScreenerPair([deepUsdc, shallowSol, deepSol], MINT, POOL)).toBe(deepSol);

    const onlyUsdc = pair({
      pairAddress: "PoolOnlyUsdc1111111111111111111111111111",
      quoteToken: { address: USDC, symbol: "USDC" },
      liquidity: { usd: 700 },
    });
    expect(pickDexScreenerPair([deepUsdc, onlyUsdc], MINT, POOL)).toBe(deepUsdc);
  });

  it("ignores pairs on other chains, other base mints, or with invalid prices", () => {
    const wrongChain = pair({ chainId: "ethereum" });
    const wrongMint = pair({
      baseToken: { address: "OtherMint", name: "Fake", symbol: "V2EX" },
    });
    const zeroPrice = pair({ priceUsd: "0" });
    const badPrice = pair({ priceUsd: "not-a-number" });
    expect(
      pickDexScreenerPair([wrongChain, wrongMint, zeroPrice, badPrice], MINT, POOL),
    ).toBeNull();
    expect(pickDexScreenerPair(null, MINT, POOL)).toBeNull();
    expect(pickDexScreenerPair([], MINT, POOL)).toBeNull();
  });
});

describe("parseDexScreenerOverview", () => {
  it("maps the selected pair into a TokenOverview", () => {
    const payload: DsTokenResponse = {
      pairs: [
        pair({ pairAddress: OTHER_SOL_POOL, liquidity: { usd: 100 } }),
        pair(),
      ],
    };
    const overview = parseDexScreenerOverview(payload, MINT, POOL);

    expect(overview.mint).toBe(MINT);
    expect(overview.name).toBe("V2EX");
    expect(overview.symbol).toBe("V2EX");
    expect(overview.priceUsd).toBe(0.001771);
    expect(overview.priceSol).toBe(0.00002881);
    expect(overview.change24hPct).toBe(11.2);
    expect(overview.high24hUsd).toBeNull();
    expect(overview.low24hUsd).toBeNull();
    expect(overview.volume24hUsd).toBe(2297.45);
    expect(overview.liquidityUsd).toBe(131592.52);
    expect(overview.marketCapUsd).toBe(1771173);
    expect(overview.fdvUsd).toBe(1771173);
    expect(overview.txns24h).toEqual({ buys: 20, sells: 20 });
    expect(overview.imageUrl).toContain("coin-images.coingecko.com");
    expect(overview.websites).toEqual([{ label: "Website", url: "https://www.v2ex.com/" }]);
    expect(overview.socials).toEqual([{ type: "twitter", url: "https://x.com/V2EX" }]);

    expect(overview.primaryPool).toEqual({
      address: POOL,
      dex: "PumpSwap",
      pairLabel: "V2EX / SOL",
      liquidityUsd: 131592.52,
      volume24hUsd: 2297.45,
      priceUsd: 0.001771,
      priceSol: 0.00002881,
      createdAt: "2025-07-07T17:00:34.000Z",
      feePct: null,
    });
  });

  it("drops unsafe URLs and tolerates missing optional fields", () => {
    const payload: DsTokenResponse = {
      pairs: [
        pair({
          priceNative: undefined,
          priceChange: undefined,
          fdv: undefined,
          marketCap: undefined,
          volume: undefined,
          txns: undefined,
          info: {
            imageUrl: "javascript:alert(1)",
            websites: [{ url: "ftp://example.com", label: "Bad" }, { url: "" }],
            socials: [{ url: "data:text/html,hi", type: "x" }],
          },
        }),
      ],
    };
    const overview = parseDexScreenerOverview(payload, MINT, POOL);
    expect(overview.priceSol).toBeNull();
    expect(overview.change24hPct).toBeNull();
    expect(overview.volume24hUsd).toBeNull();
    expect(overview.liquidityUsd).toBe(131592.52);
    expect(overview.marketCapUsd).toBeNull();
    expect(overview.fdvUsd).toBeNull();
    expect(overview.txns24h).toBeNull();
    expect(overview.imageUrl).toBeNull();
    expect(overview.websites).toEqual([]);
    expect(overview.socials).toEqual([]);
  });

  it("throws when no valid pair exists", () => {
    expect(() => parseDexScreenerOverview({ pairs: [] }, MINT, POOL)).toThrow(ProviderError);
    expect(() => parseDexScreenerOverview({ pairs: null }, MINT, POOL)).toThrow(ProviderError);
  });
});
