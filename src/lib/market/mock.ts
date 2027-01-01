import {
  HOLDER_LIMIT,
  dailySnapshotBoundarySec,
  getLeaderboardRange,
  getRuntimeConfig,
} from "./config";
import type { RawTrade } from "./geckoterminal";
import { buildLeaderboard } from "./leaderboard";
import type {
  HolderLeaderboard,
  LeaderboardRangeKey,
  MarketSnapshot,
  TokenOverview,
  TraderRankEntry,
} from "./types";

const MOCK_PRICE = 0.0017626;
const MOCK_SOL_PRICE = 61.25;
const MOCK_SOL_CHANGE_24H_PCT = 2.73;
const MOCK_SOL_MARKET_CAP_USD = 36_934_535_108.73;
const MOCK_NOW_FALLBACK = 1_798_176_000;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mockAddress(rng: () => number): string {
  let out = "";
  for (let i = 0; i < 44; i += 1) {
    out += BASE58_ALPHABET.charAt(Math.floor(rng() * BASE58_ALPHABET.length));
  }
  return out;
}

/**
 * Hand-tuned wallets so the three boards differ the way real data does:
 * big one-way buyers top the buy board, mixed wallets top the sell board.
 */
const FEATURED_WALLETS: { buy: number[]; sell: number[] }[] = [
  { buy: [1021.81], sell: [] },
  { buy: [962.14], sell: [] },
  { buy: [42.1], sell: [318.4] },
  { buy: [73.3], sell: [] },
  { buy: [28.75], sell: [19.2] },
  { buy: [], sell: [145.6] },
  { buy: [12.3], sell: [88.45] },
  { buy: [19.56], sell: [] },
  { buy: [], sell: [64.2] },
  { buy: [17.67, 9.1], sell: [] },
  { buy: [], sell: [17.49] },
  { buy: [], sell: [17.49] },
  { buy: [16.78], sell: [] },
  { buy: [16.56], sell: [] },
  { buy: [16.21], sell: [] },
];

/** Deterministic demo trades for local UI preview only. */
function generateMockTrades(nowSec: number): RawTrade[] {
  const rng = mulberry32(hashString("v2ex-mock-leaderboard"));
  const trades: RawTrade[] = [];

  function addTrades(address: string, buys: number[], sells: number[]) {
    const push = (kind: "buy" | "sell", volumeUsd: number, index: number) => {
      // Spread trades across the last ~21 hours, always inside the 24h window.
      const offsetSeconds = 600 + Math.floor(rng() * 20 * 3600) + index * 97;
      trades.push({
        address,
        kind,
        volumeUsd,
        timestamp: new Date((nowSec - offsetSeconds) * 1000).toISOString(),
        txHash: null,
      });
    };
    buys.forEach((amount, index) => push("buy", amount, index));
    sells.forEach((amount, index) => push("sell", amount, index));
  }

  for (const wallet of FEATURED_WALLETS) {
    addTrades(mockAddress(rng), wallet.buy, wallet.sell);
  }

  for (let i = 0; i < 21; i += 1) {
    const buys: number[] = [];
    const sells: number[] = [];
    const count = 1 + Math.floor(rng() * 3);
    for (let j = 0; j < count; j += 1) {
      // Skew toward small trades: most retail wallets trade a few dollars.
      const volume = Number((0.05 + rng() * rng() * 18).toFixed(2));
      if (rng() < 0.55) buys.push(volume);
      else sells.push(volume);
    }
    addTrades(mockAddress(rng), buys, sells);
  }

  return trades;
}

const MOCK_HOLDER_NAMES = [
  "demo_whale",
  "demo_holder_02",
  "demo_holder_03",
  "demo_holder_04",
  "demo_holder_05",
  "demo_holder_06",
  "demo_holder_07",
  "demo_holder_08",
  "demo_holder_09",
  "demo_holder_10",
];

const MOCK_HOLDER_AMOUNTS = [
  68_420_133.5,
  41_256_789.25,
  30_118_420.8,
  21_004_567.13,
  15_632_901.6,
  9_876_543.21,
  7_654_321.09,
  5_432_198.76,
  3_210_987.65,
  1_987_654.32,
];

/** Deterministic demo holders of $V2EX bound to V2EX accounts. */
function generateMockHolders(
  nowIso: string,
  asOf: string,
  priceUsd: number,
  priceSol: number,
): HolderLeaderboard {
  const rng = mulberry32(hashString("v2ex-mock-holders"));
  const amounts = [...MOCK_HOLDER_AMOUNTS];
  while (amounts.length < HOLDER_LIMIT) {
    const previous = amounts[amounts.length - 1] ?? 1;
    amounts.push(Number(Math.max(1, previous * (0.86 + rng() * 0.08)).toFixed(2)));
  }
  const entries = amounts.slice(0, HOLDER_LIMIT).map((tokenAmount, index) => ({
    rank: index + 1,
    address: mockAddress(rng),
    username: MOCK_HOLDER_NAMES[index] ?? `demo_holder_${index + 1}`,
    tokenAmount,
    valueUsd: tokenAmount * priceUsd,
    valueSol: tokenAmount * priceSol,
  }));
  const totalTokenAmount = entries.reduce((sum, entry) => sum + entry.tokenAmount, 0);
  return {
    limit: HOLDER_LIMIT,
    asOf,
    daily: true,
    boundWalletCount: entries.length,
    holderCount: entries.length,
    totalTokenAmount,
    totalValueUsd: totalTokenAmount * priceUsd,
    updatedAt: nowIso,
    entries,
    source: "mock",
  };
}

/** Deterministic demo snapshot for local UI preview only. */
export function getMockSnapshot(
  nowMs = Date.now(),
  rangeKey: LeaderboardRangeKey = "24h",
): MarketSnapshot {
  const runtime = getRuntimeConfig();
  const range = getLeaderboardRange(rangeKey);
  const nowSec = Math.floor(nowMs / 1000) || MOCK_NOW_FALLBACK;
  const nowIso = new Date(nowSec * 1000).toISOString();
  const asOf = new Date(dailySnapshotBoundarySec(nowSec * 1000) * 1000).toISOString();
  const priceSol = MOCK_PRICE / MOCK_SOL_PRICE;

  const trades = generateMockTrades(nowSec);
  // Demo trades only span the last ~21 hours; every window relabels the same
  // demo board so the range switcher can be previewed locally, with the
  // daily 08:00 boundary shown like the real daily snapshots.
  const baseLeaderboard = buildLeaderboard(trades, {
    source: "mock",
    windowKey: range.key,
    windowLabel: range.label,
    windowSeconds: range.seconds,
    asOf,
    daily: true,
  });

  // Demo-only: pretend a few wallets match bound V2EX accounts so the
  // username UI can be previewed with MARKET_DATA_MODE=mock. Real usernames
  // come from the D1 mapping populated by the slow crawler.
  const demoNames = new Map<string, string>();
  const assignName = (entry: TraderRankEntry | undefined, name: string) => {
    if (entry && !demoNames.has(entry.address)) demoNames.set(entry.address, name);
  };
  assignName(baseLeaderboard.byVolume[0], "demo_whale");
  assignName(baseLeaderboard.byBuy[1] ?? baseLeaderboard.byBuy[0], "demo_buyer");
  assignName(baseLeaderboard.bySell[0], "demo_seller");
  assignName(baseLeaderboard.bySell[1], "demo_trader");
  const withNames = (entries: TraderRankEntry[]): TraderRankEntry[] =>
    entries.map((entry) => {
      const username = demoNames.get(entry.address);
      return username ? { ...entry, v2exUsername: username } : entry;
    });
  const leaderboard =
    demoNames.size > 0
      ? {
          ...baseLeaderboard,
          byVolume: withNames(baseLeaderboard.byVolume),
          byBuy: withNames(baseLeaderboard.byBuy),
          bySell: withNames(baseLeaderboard.bySell),
        }
      : baseLeaderboard;

  const buys = trades.filter((trade) => trade.kind === "buy");
  const sells = trades.filter((trade) => trade.kind === "sell");
  const volume24hUsd = Number(leaderboard.totalVolumeUsd.toFixed(2));

  const token: TokenOverview = {
    mint: runtime.mint,
    name: "V2EX",
    symbol: "V2EX",
    priceUsd: MOCK_PRICE,
    priceSol,
    change24hPct: 5.42,
    high24hUsd: null,
    low24hUsd: null,
    volume24hUsd,
    liquidityUsd: 131592.52,
    marketCapUsd: 1762635.18,
    fdvUsd: 1762635.18,
    txns24h: {
      buys: buys.length,
      sells: sells.length,
      buyers: new Set(buys.map((trade) => trade.address)).size,
      sellers: new Set(sells.map((trade) => trade.address)).size,
      uniqueTraders: leaderboard.walletCount,
    },
    imageUrl:
      "https://coin-images.coingecko.com/coins/images/68228/large/v2ex.png?1755138110",
    websites: [{ label: "Website", url: "https://www.v2ex.com" }],
    socials: [{ type: "twitter", url: "https://x.com/V2EX" }],
    primaryPool: {
      address: runtime.pool,
      dex: "PumpSwap",
      pairLabel: "V2EX / SOL",
      liquidityUsd: 131592.52,
      volume24hUsd,
      priceUsd: MOCK_PRICE,
      priceSol,
      createdAt: "2025-07-07T17:00:34.000Z",
      feePct: null,
    },
  };

  return {
    token,
    solana: {
      priceUsd: MOCK_SOL_PRICE,
      source: "mock",
      change24hPct: MOCK_SOL_CHANGE_24H_PCT,
      marketCapUsd: MOCK_SOL_MARKET_CAP_USD,
    },
    leaderboard,
    holders: generateMockHolders(nowIso, asOf, MOCK_PRICE, priceSol),
    meta: {
      generatedAt: nowIso,
      leaderboardRange: range.key,
      sources: {
        overview: "mock",
        solana: "mock",
        solanaStats: "mock",
        leaderboard: "mock",
        holders: "mock",
      },
      warnings: ["当前为本地演示数据（MARKET_DATA_MODE=mock），不代表真实行情。"],
      mock: true,
    },
  };
}
