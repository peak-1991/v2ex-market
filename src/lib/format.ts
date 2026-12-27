import type { ProviderId } from "./market/types";

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  jupiter: "Jupiter",
  geckoterminal: "GeckoTerminal",
  kraken: "Kraken",
  coinbase: "Coinbase",
  coinpaprika: "CoinPaprika",
  "solana-rpc": "Solana 公共 RPC",
  mock: "演示数据",
};

export function providerLabel(id: ProviderId | null | undefined): string {
  if (!id) return DASH;
  return PROVIDER_LABELS[id] ?? id;
}

const TIME_ZONE = "Asia/Shanghai";
const DASH = "—";

const usd2 = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usdCompact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const amountCompact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});

type DateParts = Record<string, string>;

function dateParts(tsSeconds: number, options: Intl.DateTimeFormatOptions): DateParts {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, ...options });
  const parts: DateParts = {};
  for (const part of formatter.formatToParts(new Date(tsSeconds * 1000))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return parts;
}

function isoParts(iso: string): DateParts | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return dateParts(Math.floor(ms / 1000), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

export function formatPriceUsd(value: number | null | undefined, decimals?: number): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  if (decimals != null) return `$${value.toFixed(decimals)}`;
  const abs = Math.abs(value);
  if (abs === 0) return "$0.00";
  if (abs >= 1) return usd2.format(value);
  if (abs >= 0.01) return `$${value.toFixed(4)}`;
  if (abs >= 0.0001) return `$${value.toFixed(7)}`;
  return `$${value.toFixed(8)}`;
}

/** Plain SOL-denominated number, no currency symbol. */
export function formatSolPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const abs = Math.abs(value);
  if (abs >= 1) return value.toFixed(4);
  if (abs >= 0.01) return value.toFixed(5);
  return value.toFixed(7);
}

export function formatCompactUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1000) return `${sign}$${usdCompact.format(abs)}`;
  if (abs >= 1) {
    return `${sign}$${abs.toLocaleString("en-US", {
      maximumFractionDigits: 2,
      minimumFractionDigits: 0,
    })}`;
  }
  if (abs === 0) return "$0.00";
  return `${sign}$${abs.toFixed(4)}`;
}

export function formatFullUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const abs = Math.abs(value);
  if (abs >= 1) return usd2.format(value);
  return `$${value.toFixed(abs >= 0.0001 ? 8 : 10)}`;
}

/**
 * USD amount for leaderboard rows: keeps cents (and thousands separators) for
 * normal amounts, and enough decimals for dust-sized trades.
 */
export function formatTraderUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs === 0) return "$0.00";
  if (abs >= 1) {
    return `${sign}$${abs.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  if (abs >= 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs >= 0.0001) return `${sign}$${abs.toFixed(6)}`;
  return `${sign}$${abs.toFixed(8)}`;
}

/** Signed USD amount, e.g. +$1,021.81 / -$18.65. */
export function formatSignedUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const normalized = Math.abs(value) < 0.00000001 ? 0 : value;
  const sign = normalized > 0 ? "+" : normalized < 0 ? "-" : "";
  return `${sign}${formatTraderUsd(Math.abs(normalized))}`;
}

export function formatPct(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const threshold = 0.5 * 10 ** -digits;
  const normalized = Math.abs(value) < threshold ? 0 : value;
  const sign = normalized > 0 ? "+" : "";
  return `${sign}${normalized.toFixed(digits)}%`;
}

export function formatInteger(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  return integer.format(Math.round(value));
}

export function formatTokenAmount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  return amountCompact.format(value);
}

const tokenBalance = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

/** Token balance with thousands separators, e.g. 68,420,133.5. */
export function formatTokenBalance(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  return tokenBalance.format(value);
}

export function shortAddress(address: string, head = 4, tail = 4): string {
  if (address.length <= head + tail + 1) return address;
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

/** Calendar date in Beijing time, e.g. 2025-07-08. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const parts = isoParts(iso);
  if (!parts) return DASH;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Clock time in Beijing time, e.g. 11:42:07. */
export function formatClock(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const parts = isoParts(iso);
  if (!parts) return DASH;
  return `${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Date + time in Beijing time, e.g. 2026-12-25 11:42. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const parts = isoParts(iso);
  if (!parts) return DASH;
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** Compact date + time in Beijing time, e.g. 12-25 11:42. */
export function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const parts = isoParts(iso);
  if (!parts) return DASH;
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
