import { describe, expect, it } from "vitest";
import {
  clamp,
  formatClock,
  formatCompactUsd,
  formatDate,
  formatDateTime,
  formatFullUsd,
  formatInteger,
  formatPct,
  formatPriceUsd,
  formatShortDateTime,
  formatSignedUsd,
  formatSolPrice,
  formatTokenAmount,
  formatTraderUsd,
  providerLabel,
  shortAddress,
} from "./format";

describe("formatPriceUsd", () => {
  it("picks decimals by magnitude", () => {
    expect(formatPriceUsd(61.25)).toBe("$61.25");
    expect(formatPriceUsd(1.5)).toBe("$1.50");
    expect(formatPriceUsd(0.5)).toBe("$0.5000");
    expect(formatPriceUsd(0.001762638396)).toBe("$0.0017626");
    expect(formatPriceUsd(0.000012345678)).toBe("$0.00001235");
  });

  it("handles zero and invalid input", () => {
    expect(formatPriceUsd(0)).toBe("$0.00");
    expect(formatPriceUsd(null)).toBe("—");
    expect(formatPriceUsd(Number.NaN)).toBe("—");
    expect(formatPriceUsd(1.23456, 2)).toBe("$1.23");
  });
});

describe("formatSolPrice", () => {
  it("formats SOL amounts without a currency symbol", () => {
    expect(formatSolPrice(1.23456)).toBe("1.2346");
    expect(formatSolPrice(0.050001)).toBe("0.05000");
    expect(formatSolPrice(0.00002881)).toBe("0.0000288");
    expect(formatSolPrice(null)).toBe("—");
  });
});

describe("formatCompactUsd / formatFullUsd", () => {
  it("compacts large amounts and keeps small ones readable", () => {
    expect(formatCompactUsd(1_762_635.18)).toBe("$1.76M");
    expect(formatCompactUsd(2323.42)).toBe("$2.32K");
    expect(formatCompactUsd(999)).toBe("$999");
    expect(formatCompactUsd(12.5)).toBe("$12.5");
    expect(formatCompactUsd(0.5)).toBe("$0.5000");
    expect(formatCompactUsd(0)).toBe("$0.00");
    expect(formatCompactUsd(null)).toBe("—");
  });

  it("formats full precision", () => {
    expect(formatFullUsd(1_762_635.18)).toBe("$1,762,635.18");
    expect(formatFullUsd(0.0017626)).toBe("$0.00176260");
    expect(formatFullUsd(undefined)).toBe("—");
  });
});

describe("formatTraderUsd / formatSignedUsd", () => {
  it("keeps cents and thousands separators for leaderboard amounts", () => {
    expect(formatTraderUsd(1021.81)).toBe("$1,021.81");
    expect(formatTraderUsd(2307.8)).toBe("$2,307.80");
    expect(formatTraderUsd(18.65)).toBe("$18.65");
    expect(formatTraderUsd(0.5)).toBe("$0.5000");
    expect(formatTraderUsd(0.0253)).toBe("$0.0253");
    expect(formatTraderUsd(0.0000123)).toBe("$0.00001230");
    expect(formatTraderUsd(0)).toBe("$0.00");
    expect(formatTraderUsd(null)).toBe("—");
  });

  it("adds an explicit sign and normalizes negative zero", () => {
    expect(formatSignedUsd(1021.81)).toBe("+$1,021.81");
    expect(formatSignedUsd(-18.65)).toBe("-$18.65");
    expect(formatSignedUsd(0)).toBe("$0.00");
    expect(formatSignedUsd(-1e-12)).toBe("$0.00");
    expect(formatSignedUsd(null)).toBe("—");
  });
});

describe("formatPct", () => {
  it("adds a sign and normalizes negative zero", () => {
    expect(formatPct(11.064)).toBe("+11.06%");
    expect(formatPct(-3.78)).toBe("-3.78%");
    expect(formatPct(0)).toBe("0.00%");
    expect(formatPct(-0.0001)).toBe("0.00%");
    expect(formatPct(null)).toBe("—");
    expect(formatPct(1.2345, 1)).toBe("+1.2%");
  });
});

describe("integers, token amounts and addresses", () => {
  it("formats integers with grouping", () => {
    expect(formatInteger(12345.6)).toBe("12,346");
    expect(formatInteger(0)).toBe("0");
    expect(formatInteger(null)).toBe("—");
  });

  it("formats token amounts compactly", () => {
    expect(formatTokenAmount(1_500_000)).toBe("1.5M");
    expect(formatTokenAmount(34_800)).toBe("34.8K");
    expect(formatTokenAmount(null)).toBe("—");
  });

  it("shortens long addresses only", () => {
    expect(shortAddress("ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890", 4, 4)).toBe("ABCD…7890");
    expect(shortAddress("short", 4, 4)).toBe("short");
  });
});

describe("Beijing-time helpers", () => {
  // 2025-07-07T17:00:34Z is 2025-07-08 01:00:34 in Asia/Shanghai (UTC+8).
  const iso = "2025-07-07T17:00:34.000Z";

  it("formats dates, clocks and datetimes in UTC+8", () => {
    expect(formatDate(iso)).toBe("2025-07-08");
    expect(formatClock(iso)).toBe("01:00:34");
    expect(formatDateTime(iso)).toBe("2025-07-08 01:00");
    expect(formatShortDateTime(iso)).toBe("07-08 01:00");
    expect(formatDate(null)).toBe("—");
    expect(formatClock("not-a-date")).toBe("—");
    expect(formatShortDateTime(undefined)).toBe("—");
  });
});

describe("misc helpers", () => {
  it("clamps values", () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-1, 0, 1)).toBe(0);
    expect(clamp(0.4, 0, 1)).toBe(0.4);
  });

  it("maps provider ids to labels", () => {
    expect(providerLabel("geckoterminal")).toBe("GeckoTerminal");
    expect(providerLabel("dexscreener")).toBe("DexScreener");
    expect(providerLabel("coingecko")).toBe("CoinGecko");
    expect(providerLabel("mock")).toBe("演示数据");
    expect(providerLabel(null)).toBe("—");
  });
});
