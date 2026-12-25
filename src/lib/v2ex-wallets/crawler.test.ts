import { afterEach, describe, expect, it } from "vitest";
import {
  API_REMAINING_FLOOR,
  MAX_MEMBER_ATTEMPTS,
  readCrawlConfig,
  runCrawlBatch,
  type CrawlEnv,
} from "./crawler";
import { getState, loadBoundWalletMap, queueMembers } from "./store";
import { createTestD1, type TestD1 } from "./testing";

const W1 = "4DmZnXBzRzZpHmRhDSyGzZrMStPkw7DzpzwuC9X2w6AR";
const W2 = "BYS2b1FGbYAd12EBz6Ln88Kg81aQD3htyhzN8g8aN8R7";
const W3 = "H5uYBn9MSrMTEz9deLDGBe9eczsfzXjZjX1xVcB6FJgU";

const T0 = Date.UTC(2026, 11, 25, 4, 0, 0);
const HOUR_SEC = 3600;

const ENV: CrawlEnv = {
  V2EX_API_TOKEN: "test-token",
  V2EX_CRAWL_INTERVAL_SECONDS: "180",
  V2EX_CRAWL_BATCH_SIZE: "3",
  V2EX_CRAWL_DELAY_MS: "1500",
};

function memberHtml(username: string, wallet: string | null): string {
  const canonical = `<link rel="canonical" href="https://www.v2ex.com/member/${username}" />`;
  const walletScript = wallet ? `<script> const address = "${wallet}"; </script>` : "";
  return `<!DOCTYPE html><html><head><title>V2EX › ${username}</title>${canonical}</head><body>${walletScript}</body></html>`;
}

function htmlResponse(html: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

interface FetchCall {
  url: string;
  headers: Headers;
}

function makeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, headers: new Headers(init?.headers) });
    return Promise.resolve(handler(url, init));
  }) as typeof fetch;
  return { fetchImpl, calls };
}

let db: TestD1 | null = null;

function openDb(): TestD1 {
  db = createTestD1();
  return db;
}

afterEach(() => {
  db?.close();
  db = null;
});

describe("runCrawlBatch — discovery and slow member checks", () => {
  it("runs one batch per interval, queues discovered users, and stores bound wallets", async () => {
    const database = openDb();
    const sleeps: number[] = [];
    const sleep = async (ms: number) => {
      sleeps.push(ms);
    };

    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.includes("/api/v2/nodes/solana/topics?p=1")) {
        return jsonResponse(
          {
            success: true,
            result: [
              { id: 1, member: { id: 11, username: "alice" }, last_reply_by: "dave" },
              { id: 2, member: { id: 12, username: "bob" }, last_reply_by: "alice" },
              { id: 3, member: { id: 13, username: "carol" }, last_reply_by: "" },
            ],
          },
          200,
          {
            "x-rate-limit-limit": "600",
            "x-rate-limit-remaining": "590",
            "x-rate-limit-reset": String(Math.floor(T0 / 1000) + HOUR_SEC),
          },
        );
      }
      if (url.includes("/api/v2/nodes/solana/topics?p=2")) {
        return jsonResponse({
          success: true,
          result: [{ id: 9, member: { username: "eve" }, last_reply_by: "" }],
        });
      }
      if (url.includes("/api/v2/topics/latest?p=1")) {
        return jsonResponse({ success: true, result: [] });
      }
      if (url.endsWith("/member/alice")) return htmlResponse(memberHtml("alice", W1));
      if (url.endsWith("/member/bob")) return htmlResponse(memberHtml("bob", null));
      if (url.endsWith("/member/carol")) return htmlResponse(memberHtml("Carol", W2));
      if (url.endsWith("/member/dave")) return htmlResponse(memberHtml("dave", null));
      if (url.endsWith("/member/eve")) return htmlResponse(memberHtml("eve", null));
      return htmlResponse("not found", 404);
    });

    const first = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0,
      fetchImpl,
      sleep,
      random: () => 0,
    });

    expect(first.ran).toBe(true);
    expect(first.discovery).toEqual({
      source: "solana-node",
      page: 1,
      usernamesFound: 4,
      queued: 4,
    });
    expect(first.checked.map((item) => [item.username, item.status])).toEqual([
      ["alice", "bound"],
      ["bob", "unbound"],
      ["carol", "bound"],
    ]);
    expect(first.checked[2]?.canonicalUsername).toBe("Carol");
    expect(first.counts).toEqual({ bound: 2, unbound: 1, failed: 0 });
    expect(first.pendingRemaining).toBe(1);
    // Two gaps between three member page requests, 1.5s + 0 jitter each.
    expect(sleeps).toEqual([1500, 1500]);

    // API call carries the bearer token; member pages do not.
    expect(calls.map((call) => call.url)).toEqual([
      "https://edge.v2ex.com/api/v2/nodes/solana/topics?p=1",
      "https://edge.v2ex.com/member/alice",
      "https://edge.v2ex.com/member/bob",
      "https://edge.v2ex.com/member/carol",
    ]);
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer test-token");
    expect(calls[1]?.headers.get("authorization")).toBeNull();
    expect(calls[1]?.headers.get("user-agent")).toContain("Mozilla/5.0");

    const wallets = await loadBoundWalletMap(database);
    expect(wallets.get(W1)).toBe("alice");
    expect(wallets.get(W2)).toBe("Carol");
    expect(wallets.has(W3)).toBe(false);

    const { results: rows } = await database
      .prepare(
        "SELECT username, status, wallet_address, attempts, last_error FROM v2ex_wallet_crawl_members ORDER BY username",
      )
      .all<{
        username: string;
        status: string;
        wallet_address: string | null;
        attempts: number;
        last_error: string | null;
      }>();
    expect(rows).toEqual([
      { username: "alice", status: "bound", wallet_address: W1, attempts: 1, last_error: null },
      { username: "bob", status: "unbound", wallet_address: null, attempts: 1, last_error: null },
      { username: "carol", status: "bound", wallet_address: W2, attempts: 1, last_error: null },
      { username: "dave", status: "pending", wallet_address: null, attempts: 0, last_error: null },
    ]);
    expect(await getState(database, "solana_page")).toBe("2");
    expect(await getState(database, "discovery_turn")).toBe("1");
    expect(await getState(database, "api_backoff_until")).toBeNull();

    // Second call within the interval is a no-op (no outbound requests).
    const beforeCooldownCalls = calls.length;
    const second = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0 + 60_000,
      fetchImpl,
      sleep,
      random: () => 0,
    });
    expect(second).toMatchObject({
      ran: false,
      reason: "cooldown",
      checked: [],
      pendingRemaining: 1,
    });
    expect(calls.length).toBe(beforeCooldownCalls);

    // Next slot: turn switches to "latest" API and only the remaining user is checked.
    const third = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0 + 180_000,
      fetchImpl,
      sleep,
      random: () => 0,
    });
    expect(third.ran).toBe(true);
    expect(third.discovery).toEqual({
      source: "latest",
      page: 1,
      usernamesFound: 0,
      queued: 0,
    });
    expect(third.checked).toEqual([
      { username: "dave", status: "unbound", canonicalUsername: "dave", walletAddress: null },
    ]);
    expect(third.pendingRemaining).toBe(0);
    expect(calls.some((call) => call.url === "https://edge.v2ex.com/api/v2/topics/latest?p=1")).toBe(true);
    expect(await getState(database, "latest_page")).toBe("1");
    expect(await getState(database, "discovery_turn")).toBe("2");

    // Fourth slot: discovery returns to the Solana node and advances to page 2.
    const fourth = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0 + 360_000,
      fetchImpl,
      sleep,
      random: () => 0,
    });
    expect(fourth.discovery).toEqual({
      source: "solana-node",
      page: 2,
      usernamesFound: 1,
      queued: 1,
    });
    expect(fourth.checked).toEqual([
      { username: "eve", status: "unbound", canonicalUsername: "eve", walletAddress: null },
    ]);
    expect(await getState(database, "solana_page")).toBe("3");
  });

  it("does not accidentally count a queued username twice", async () => {
    const database = openDb();
    await queueMembers(
      database,
      [{ username: "alice", priority: 10, source: "test", discoveredFrom: "test" }],
      new Date(T0).toISOString(),
    );
    const { fetchImpl } = makeFetch((url) => {
      if (url.includes("/nodes/solana/topics")) {
        return jsonResponse({
          success: true,
          result: [{ member: { username: "alice" }, last_reply_by: "bob" }],
        });
      }
      if (url.includes("/member/")) return htmlResponse(memberHtml("x", null));
      return htmlResponse("nope", 404);
    });
    const result = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(result.discovery).toMatchObject({ usernamesFound: 2, queued: 1 });
  });
});

describe("runCrawlBatch — API quotas, auth and backoff", () => {
  it("skips discovery while the API hourly quota is nearly exhausted", async () => {
    const database = openDb();
    const resetSec = Math.floor((T0 + 2 * HOUR_SEC * 1000) / 1000);
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.includes("/api/v2/nodes/solana/topics")) {
        return jsonResponse(
          { success: true, result: [{ member: { username: "zoe" }, last_reply_by: "" }] },
          200,
          {
            "x-rate-limit-remaining": String(API_REMAINING_FLOOR - 10),
            "x-rate-limit-reset": String(resetSec),
          },
        );
      }
      if (url.includes("/api/v2/topics/latest")) {
        return jsonResponse({
          success: true,
          result: [{ member: { username: "zoe2" }, last_reply_by: "" }],
        });
      }
      if (url.endsWith("/member/zoe")) return htmlResponse(memberHtml("zoe", W3));
      if (url.endsWith("/member/zoe2")) return htmlResponse(memberHtml("zoe2", null));
      return htmlResponse("nope", 404);
    });

    const first = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(first.discovery).toMatchObject({ queued: 1, usernamesFound: 1 });
    expect(first.checked).toEqual([
      {
        username: "zoe",
        status: "bound",
        canonicalUsername: "zoe",
        walletAddress: W3,
      },
    ]);
    expect(await getState(database, "api_backoff_until")).toBe(String(resetSec * 1000));
    expect(calls.length).toBe(2);

    const second = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0 + 180_000,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(second.ran).toBe(true);
    expect(second.discovery).toMatchObject({ skipped: "api-backoff", queued: 0 });
    expect(second.checked).toEqual([]);
    // No API call made while backed off.
    expect(calls.length).toBe(2);

    // Once the quota window resets, discovery resumes.
    const third = await runCrawlBatch(database, {
      env: ENV,
      nowMs: resetSec * 1000 + 1000,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(third.discovery).toMatchObject({ source: "latest", usernamesFound: 1 });
    expect(calls.some((call) => call.url.includes("/api/v2/topics/latest?p=1"))).toBe(true);
  });

  it("backs off discovery on 401 but still checks already queued members", async () => {
    const database = openDb();
    await queueMembers(
      database,
      [{ username: "queued1", priority: 10, source: "test", discoveredFrom: "test" }],
      new Date(T0).toISOString(),
    );
    const { fetchImpl } = makeFetch((url) => {
      if (url.includes("/api/v2/")) return jsonResponse({ success: false }, 401);
      if (url.endsWith("/member/queued1")) return htmlResponse(memberHtml("queued1", W1));
      return htmlResponse("nope", 404);
    });

    const result = await runCrawlBatch(database, {
      env: ENV,
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(result.ran).toBe(true);
    expect(result.discovery).toMatchObject({ skipped: "api-error", error: "HTTP 401" });
    expect(result.checked).toEqual([
      {
        username: "queued1",
        status: "bound",
        canonicalUsername: "queued1",
        walletAddress: W1,
      },
    ]);
    const apiBackoff = Number(await getState(database, "api_backoff_until"));
    expect(apiBackoff).toBe(T0 + HOUR_SEC * 1000);
    // API token never leaks to member page requests.
    expect((await loadBoundWalletMap(database)).get(W1)).toBe("queued1");
  });

  it("skips discovery cleanly when no API token is configured", async () => {
    const database = openDb();
    await queueMembers(
      database,
      [{ username: "solo", priority: 10, source: "test", discoveredFrom: "test" }],
      new Date(T0).toISOString(),
    );
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.includes("/api/v2/")) throw new Error("API should not be called without token");
      if (url.endsWith("/member/solo")) return htmlResponse(memberHtml("solo", null));
      return htmlResponse("nope", 404);
    });
    const result = await runCrawlBatch(database, {
      env: {},
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(result.ran).toBe(true);
    expect(result.discovery).toEqual({
      source: null,
      page: 0,
      usernamesFound: 0,
      queued: 0,
      skipped: "missing-token",
    });
    expect(result.checked).toEqual([
      { username: "solo", status: "unbound", canonicalUsername: "solo", walletAddress: null },
    ]);
    expect(calls).toHaveLength(1);
  });
});

describe("runCrawlBatch — member page rate limiting and failures", () => {
  it("pauses the whole crawl on 403 and resumes after the backoff window", async () => {
    const database = openDb();
    await queueMembers(
      database,
      [
        { username: "fragile", priority: 10, source: "test", discoveredFrom: "test" },
        { username: "other", priority: 10, source: "test", discoveredFrom: "test" },
      ],
      new Date(T0).toISOString(),
    );

    let fragileMode: "403" | "challenge" | "unbound" = "403";
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.endsWith("/member/fragile")) {
        if (fragileMode === "403") {
          return htmlResponse("Forbidden", 403, { "retry-after": "300" });
        }
        if (fragileMode === "challenge") {
          return htmlResponse(
            "<html><head><title>Just a moment...</title></head><body>challenge</body></html>",
            200,
          );
        }
        return htmlResponse(memberHtml("fragile", null));
      }
      if (url.endsWith("/member/other")) return htmlResponse(memberHtml("other", W3));
      if (url.includes("/api/v2/")) throw new Error("no API expected");
      return htmlResponse("nope", 404);
    });

    const first = await runCrawlBatch(database, {
      env: {},
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(first.ran).toBe(true);
    expect(first.checked).toEqual([
      {
        username: "fragile",
        status: "pending",
        error: "HTTP 403",
        blocked: { httpStatus: 403, backoffMs: 300_000 },
      },
    ]);
    expect(first.counts).toEqual({ bound: 0, unbound: 0, failed: 0 });
    expect(first.pendingRemaining).toBe(2);
    expect(first.backoffUntil).toBe(new Date(T0 + 300_000).toISOString());
    expect(calls.filter((call) => call.url.includes("/member/"))).toHaveLength(1);

    const { results: firstRows } = await database
      .prepare("SELECT attempts, last_error, status FROM v2ex_wallet_crawl_members WHERE username = 'fragile'")
      .all<{ attempts: number; last_error: string | null; status: string }>();
    expect(firstRows[0]).toEqual({ attempts: 0, last_error: "HTTP 403", status: "pending" });

    // Inside the backoff window nothing runs, even though the batch interval elapsed.
    const blocked = await runCrawlBatch(database, {
      env: {},
      nowMs: T0 + 180_000,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(blocked).toMatchObject({
      ran: false,
      reason: "member-backoff",
      backoffUntil: new Date(T0 + 300_000).toISOString(),
      pendingRemaining: 2,
    });
    expect(calls.filter((call) => call.url.includes("/member/"))).toHaveLength(1);

    // After the backoff, an unrecognized 200 page counts as a failed attempt and backs off again.
    fragileMode = "challenge";
    const challenged = await runCrawlBatch(database, {
      env: {},
      nowMs: T0 + 300_000,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(challenged.checked).toHaveLength(1);
    expect(challenged.checked[0]).toMatchObject({
      username: "fragile",
      status: "pending",
      error: "unrecognized member page",
      blocked: { httpStatus: 200, backoffMs: 600_000 },
    });
    expect(challenged.pendingRemaining).toBe(2);
    expect(challenged.backoffUntil).toBe(new Date(T0 + 900_000).toISOString());
    expect(calls.filter((call) => call.url.includes("/member/"))).toHaveLength(2);

    fragileMode = "unbound";
    const sleeps: number[] = [];
    const resumed = await runCrawlBatch(database, {
      env: {},
      nowMs: T0 + 900_000,
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0,
    });
    expect(resumed.ran).toBe(true);
    expect(resumed.backoffUntil).toBeUndefined();
    expect(resumed.checked.map((item) => [item.username, item.status])).toEqual([
      ["fragile", "unbound"],
      ["other", "bound"],
    ]);
    expect(resumed.counts).toEqual({ bound: 1, unbound: 1, failed: 0 });
    expect(resumed.pendingRemaining).toBe(0);
    expect(sleeps).toEqual([1500]);
    expect((await loadBoundWalletMap(database)).get(W3)).toBe("other");
  });

  it("retries transient errors up to MAX_MEMBER_ATTEMPTS and marks the member failed", async () => {
    const database = openDb();
    await queueMembers(
      database,
      [{ username: "ghost", priority: 10, source: "test", discoveredFrom: "test" }],
      new Date(T0).toISOString(),
    );
    const { fetchImpl, calls } = makeFetch(() => htmlResponse("not found", 404));

    for (let attempt = 1; attempt <= MAX_MEMBER_ATTEMPTS; attempt += 1) {
      const result = await runCrawlBatch(database, {
        env: {},
        nowMs: T0 + (attempt - 1) * 180_000,
        fetchImpl,
        sleep: async () => {},
        random: () => 0,
      });
      const expectedStatus = attempt < MAX_MEMBER_ATTEMPTS ? "pending" : "failed";
      expect(result.checked).toEqual([
        { username: "ghost", status: expectedStatus, error: "HTTP 404" },
      ]);
      expect(result.pendingRemaining).toBe(attempt < MAX_MEMBER_ATTEMPTS ? 1 : 0);
    }
    expect(calls).toHaveLength(MAX_MEMBER_ATTEMPTS);

    const row = await database
      .prepare("SELECT status, attempts, last_error FROM v2ex_wallet_crawl_members WHERE username = 'ghost'")
      .first<{ status: string; attempts: number; last_error: string | null }>();
    expect(row).toEqual({ status: "failed", attempts: MAX_MEMBER_ATTEMPTS, last_error: "HTTP 404" });

    // Failed members are not picked up again.
    const after = await runCrawlBatch(database, {
      env: {},
      nowMs: T0 + MAX_MEMBER_ATTEMPTS * 180_000,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(after.checked).toEqual([]);
    expect(after.pendingRemaining).toBe(0);
    expect(calls).toHaveLength(MAX_MEMBER_ATTEMPTS);
  });

  it("handles network errors without throwing and respects batch size", async () => {
    const database = openDb();
    await queueMembers(
      database,
      ["a", "b", "c", "d"].map((username) => ({
        username,
        priority: 10,
        source: "test",
        discoveredFrom: "test",
      })),
      new Date(T0).toISOString(),
    );
    const { fetchImpl, calls } = makeFetch(() => {
      throw new TypeError("network unreachable");
    });
    const result = await runCrawlBatch(database, {
      env: { ...ENV, V2EX_CRAWL_BATCH_SIZE: "2" },
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    // Pending count 4 < discovery threshold 12 so discovery runs first; queue size stays 4.
    expect(result.discovery).toMatchObject({ queued: 0, usernamesFound: 0 });
    expect(calls.filter((call) => call.url.includes("/member/"))).toHaveLength(2);
    expect(result.checked.every((item) => item.error?.startsWith("request failed:"))).toBe(true);
    expect(result.pendingRemaining).toBe(4);
  });
});

describe("readCrawlConfig", () => {
  it("uses slow defaults well below the V2EX API limit", () => {
    const cfg = readCrawlConfig({});
    expect(cfg).toEqual({
      apiBase: "https://edge.v2ex.com/api/v2",
      memberBase: "https://edge.v2ex.com",
      apiToken: null,
      intervalMs: 180_000,
      batchSize: 3,
      delayMs: 1500,
    });
  });

  it("clamps unsafe values and trims overrides", () => {
    const cfg = readCrawlConfig({
      V2EX_API_TOKEN: "  tok  ",
      V2EX_API_BASE: "https://api.example.test/v2/",
      V2EX_MEMBER_BASE: "https://member.example.test/",
      V2EX_CRAWL_INTERVAL_SECONDS: "1",
      V2EX_CRAWL_BATCH_SIZE: "99",
      V2EX_CRAWL_DELAY_MS: "1",
    });
    expect(cfg.apiToken).toBe("tok");
    expect(cfg.apiBase).toBe("https://api.example.test/v2");
    expect(cfg.memberBase).toBe("https://member.example.test");
    expect(cfg.intervalMs).toBe(30_000);
    expect(cfg.batchSize).toBe(10);
    expect(cfg.delayMs).toBe(500);
  });

  it("falls back to defaults for non-numeric values", () => {
    const cfg = readCrawlConfig({
      V2EX_CRAWL_INTERVAL_SECONDS: "abc",
      V2EX_CRAWL_BATCH_SIZE: "",
      V2EX_CRAWL_DELAY_MS: "NaN",
    });
    expect(cfg.intervalMs).toBe(180_000);
    expect(cfg.batchSize).toBe(3);
    expect(cfg.delayMs).toBe(1500);
  });
});
