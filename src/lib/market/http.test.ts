import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProviderError,
  clearProviderCooldowns,
  fetchJson,
  parseRetryAfter,
  providerCooldownRemainingMs,
} from "./http";

const NOW_MS = 1_798_193_125_000;

beforeEach(() => {
  clearProviderCooldowns();
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
});

afterEach(() => {
  clearProviderCooldowns();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("fetchJson provider cool-down", () => {
  it("cools down a provider for Retry-After after a 429 and skips it in the meantime", async () => {
    const fetchMock = vi.fn(async () =>
      new Response("rate limited", { status: 429, headers: { "retry-after": "60" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchJson("https://api.example/a", { provider: "geckoterminal" }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(providerCooldownRemainingMs("geckoterminal")).toBe(60_000);

    await expect(
      fetchJson("https://api.example/b", { provider: "geckoterminal" }),
    ).rejects.toThrow(/限流冷却中/);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Another provider is not affected by geckoterminal's cool-down.
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ok: true })));
    await expect(
      fetchJson("https://api.example/c", { provider: "jupiter" }),
    ).resolves.toEqual({ ok: true });

    // Once Retry-After elapses the provider is tried again.
    vi.setSystemTime(NOW_MS + 60_001);
    expect(providerCooldownRemainingMs("geckoterminal")).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ok: true })));
    await expect(
      fetchJson("https://api.example/d", { provider: "geckoterminal" }),
    ).resolves.toEqual({ ok: true });
  });

  it("uses a short default cool-down when a 429 has no Retry-After", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("limited", { status: 429 })));
    await expect(
      fetchJson("https://api.example/a", { provider: "coinpaprika" }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(providerCooldownRemainingMs("coinpaprika")).toBe(30_000);
  });

  it("cools down on 5xx responses for a shorter period", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    await expect(
      fetchJson("https://api.example/a", { provider: "jupiter" }),
    ).rejects.toMatchObject({ status: 503 });
    expect(providerCooldownRemainingMs("jupiter")).toBe(10_000);
  });

  it("caps long Retry-After values", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("limited", { status: 429, headers: { "retry-after": "86400" } })),
    );
    await expect(
      fetchJson("https://api.example/a", { provider: "kraken" }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(providerCooldownRemainingMs("kraken")).toBe(15 * 60_000);
  });

  it("does not cool down for ordinary 4xx responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    await expect(
      fetchJson("https://api.example/a", { provider: "coinbase" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(providerCooldownRemainingMs("coinbase")).toBe(0);
  });

  it("parseRetryAfter reads seconds and HTTP dates", () => {
    expect(parseRetryAfter("120")).toBe(120_000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(new Date(NOW_MS + 5_000).toUTCString())).toBe(5_000);
  });
});
