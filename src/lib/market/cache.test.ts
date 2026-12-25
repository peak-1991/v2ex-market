import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cached, clearMarketCache } from "./cache";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-25T00:00:00Z"));
  clearMarketCache();
});

afterEach(() => {
  vi.useRealTimers();
  clearMarketCache();
});

describe("cached", () => {
  it("serves fresh entries without re-invoking the loader", async () => {
    const loader = vi.fn(async () => ({ value: 1 }));
    const first = await cached("fresh", { ttlMs: 1000, staleMs: 5000 }, loader);
    expect(first).toMatchObject({ value: { value: 1 }, stale: false, cached: false });

    vi.advanceTimersByTime(999);
    const second = await cached("fresh", { ttlMs: 1000, staleMs: 5000 }, loader);
    expect(second).toMatchObject({ value: { value: 1 }, stale: false, cached: true });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("reloads after the fresh window expires", async () => {
    let counter = 0;
    const loader = vi.fn(async () => {
      counter += 1;
      return counter;
    });
    await cached("reload", { ttlMs: 1000, staleMs: 5000 }, loader);
    vi.advanceTimersByTime(1001);
    const second = await cached("reload", { ttlMs: 1000, staleMs: 5000 }, loader);
    expect(second).toMatchObject({ value: 2, stale: false, cached: false });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("serves the stale value when the loader fails inside the stale window", async () => {
    const ok = vi.fn(async () => "old");
    await cached("stale", { ttlMs: 1000, staleMs: 5000 }, ok);

    vi.advanceTimersByTime(2000);
    const failing = vi.fn(async () => {
      throw new Error("upstream down");
    });
    const result = await cached("stale", { ttlMs: 1000, staleMs: 5000 }, failing);
    expect(result.value).toBe("old");
    expect(result.stale).toBe(true);
    expect(result.cached).toBe(true);
    expect(result.error).toBeInstanceOf(Error);
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("throws when the loader fails and there is no stale value left", async () => {
    await cached("expired", { ttlMs: 1000, staleMs: 5000 }, async () => "old");
    vi.advanceTimersByTime(7000);
    const failing = vi.fn(async () => {
      throw new Error("still down");
    });
    await expect(
      cached("expired", { ttlMs: 1000, staleMs: 5000 }, failing),
    ).rejects.toThrow("still down");
  });

  it("throws immediately when there was never a successful load", async () => {
    const failing = vi.fn(async () => {
      throw new Error("first failure");
    });
    await expect(
      cached("never", { ttlMs: 1000, staleMs: 5000 }, failing),
    ).rejects.toThrow("first failure");
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("de-duplicates concurrent loads for the same key", async () => {
    let resolveLoader: ((value: string) => void) | undefined;
    const loader = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveLoader = resolve;
        }),
    );

    const first = cached("dedupe", { ttlMs: 1000, staleMs: 5000 }, loader);
    const second = cached("dedupe", { ttlMs: 1000, staleMs: 5000 }, loader);
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoader?.("shared");
    const [a, b] = await Promise.all([first, second]);
    expect(a.value).toBe("shared");
    expect(a.cached).toBe(false);
    expect(b.value).toBe("shared");
    expect(b.cached).toBe(true);
  });

  it("keeps separate keys independent", async () => {
    const first = await cached("a", { ttlMs: 1000, staleMs: 5000 }, async () => "A");
    const second = await cached("b", { ttlMs: 1000, staleMs: 5000 }, async () => "B");
    expect(first.value).toBe("A");
    expect(second.value).toBe("B");
  });
});
