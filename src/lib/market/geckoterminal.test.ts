import { describe, expect, it } from "vitest";
import {
  formatDexName,
  isSolanaAddress,
  parseGtTrades,
  type GtTradesPayload,
} from "./geckoterminal";
import { ProviderError } from "./http";

const WALLET_A = "7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R";
const WALLET_B = "7dCvSWTmYgykYLtdDMtDGXvs9zwrTEyqv1gjGhGHgfJ3";
const WALLET_C = "HFdiWcFbiJvDBC3oWFwVBz8MNhc6MhAyCnQHTRUrzcCM";

describe("isSolanaAddress", () => {
  it("accepts base58 addresses of 32-44 chars and rejects lookalikes", () => {
    expect(isSolanaAddress(WALLET_A)).toBe(true);
    expect(isSolanaAddress(WALLET_B)).toBe(true);
    expect(isSolanaAddress("not-an-address")).toBe(false);
    // Base58 excludes 0, O, I and l.
    expect(isSolanaAddress(`0${WALLET_A.slice(1)}`)).toBe(false);
    expect(isSolanaAddress(`O${WALLET_A.slice(1)}`)).toBe(false);
    expect(isSolanaAddress("short")).toBe(false);
    expect(isSolanaAddress(undefined)).toBe(false);
  });
});

describe("parseGtTrades", () => {
  it("normalizes trades with wallet, side, USD volume and ISO timestamp", () => {
    const payload: GtTradesPayload = {
      data: [
        {
          id: "t1",
          type: "trade",
          attributes: {
            block_number: 350_000_000,
            block_timestamp: "2026-12-25T04:13:04Z",
            tx_hash: "hash-1",
            tx_from_address: WALLET_A,
            kind: "buy",
            volume_in_usd: "1021.81",
          },
        },
        {
          id: "t2",
          type: "trade",
          attributes: {
            block_timestamp: "2026-12-24T04:58:01Z",
            tx_hash: "hash-2",
            tx_from_address: WALLET_B,
            kind: "SELL",
            volume_in_usd: "18.65",
          },
        },
      ],
    };

    expect(parseGtTrades(payload)).toEqual([
      {
        address: WALLET_A,
        kind: "buy",
        volumeUsd: 1021.81,
        timestamp: "2026-12-25T04:13:04.000Z",
        txHash: "hash-1",
      },
      {
        address: WALLET_B,
        kind: "sell",
        volumeUsd: 18.65,
        timestamp: "2026-12-24T04:58:01.000Z",
        txHash: "hash-2",
      },
    ]);
  });

  it("drops malformed trades instead of poisoning the leaderboard", () => {
    const good = {
      block_timestamp: "2026-12-25T04:00:00Z",
      tx_from_address: WALLET_C,
      kind: "buy",
      volume_in_usd: "12.5",
    };
    const payload = {
      data: [
        { attributes: good },
        { attributes: { ...good, tx_from_address: "bad-address" } },
        { attributes: { ...good, tx_from_address: `0${WALLET_C.slice(1)}` } },
        { attributes: { ...good, kind: "swap" } },
        { attributes: { ...good, volume_in_usd: "abc" } },
        { attributes: { ...good, volume_in_usd: "-3" } },
        { attributes: { ...good, block_timestamp: "yesterday" } },
        { attributes: { ...good, tx_hash: undefined } },
        {},
        null,
      ],
    } as unknown as GtTradesPayload;

    const trades = parseGtTrades(payload);
    expect(trades).toHaveLength(2);
    expect(trades[0]).toMatchObject({ address: WALLET_C, volumeUsd: 12.5, txHash: null });
    expect(trades[1]).toMatchObject({ address: WALLET_C, volumeUsd: 12.5 });
  });

  it("returns an empty list when the payload has no data array", () => {
    expect(parseGtTrades({})).toEqual([]);
    expect(parseGtTrades({ data: [] })).toEqual([]);
  });

  it("throws a ProviderError carrying the upstream status on error payloads", () => {
    let caught: unknown;
    try {
      parseGtTrades({ errors: [{ status: "429", title: "Rate limit exceeded" }] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProviderError);
    const providerError = caught as ProviderError;
    expect(providerError.provider).toBe("geckoterminal");
    expect(providerError.status).toBe(429);
    expect(providerError.message).toContain("GeckoTerminal");
  });
});

describe("formatDexName", () => {
  it("maps known dex ids and falls back gracefully", () => {
    expect(formatDexName("pumpswap")).toBe("PumpSwap");
    expect(formatDexName("Meteora")).toBe("Meteora");
    expect(formatDexName("some-dex")).toBe("Some-dex");
    expect(formatDexName(null)).toBe("DEX");
  });
});
