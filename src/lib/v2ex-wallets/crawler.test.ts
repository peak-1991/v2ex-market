import { afterEach, describe, expect, it } from "vitest";
import {
  API_REMAINING_FLOOR,
  MAX_MEMBER_ATTEMPTS,
  readCrawlConfig,
  resetScheduledCrawlThrottle,
  runCrawlBatch,
  shouldAttemptScheduledCrawl,
  type CrawlEnv,
} from "./crawler";
import { getState, loadBoundWalletMap, queueMembers, upsertBoundWallet } from "./store";
import { createTestD1, type TestD1 } from "./testing";

const W1 = "4DmZnXBzRzZpHmRhDSyGzZrMStPkw7DzpzwuC9X2w6AR";
const W2 = "BYS2b1FGbYAd12EBz6Ln88Kg81aQD3htyhzN8g8aN8R7";
const W3 = "H5uYBn9MSrMTEz9deLDGBe9eczsfzXjZjX1xVcB6FJgU";
const W4 = "8MsYM6e28H5cQ7U7nT1pEQ2nKgSNEraBKsr41RexwDab";
const W5 = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

const T0 = Date.UTC(2026, 11, 25, 4, 0, 0);
const HOUR_SEC = 3600;
const DAY_MS = 86_400_000;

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

describe("runCrawlBatch — periodic recheck of previously checked members", () => {
  async function seedMember(
    database: TestD1,
    row: {
      username: string;
      status: "pending" | "bound" | "unbound" | "failed";
      walletAddress?: string | null;
      checkedAtIso?: string | null;
      attempts?: number;
      priority?: number;
      createdAtIso?: string;
    },
  ): Promise<void> {
    const createdAt = row.createdAtIso ?? new Date(T0 - 30 * DAY_MS).toISOString();
    await database
      .prepare(
        `INSERT INTO v2ex_wallet_crawl_members
           (username, status, wallet_address, priority, source, discovered_from, attempts,
            checked_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'test', 'test:seed', ?5, ?6, ?7, ?7)`,
      )
      .bind(
        row.username,
        row.status,
        row.walletAddress ?? null,
        row.priority ?? 10,
        row.attempts ?? 1,
        row.checkedAtIso ?? null,
        createdAt,
      )
      .run();
  }

  it("does not recheck members whose results are still fresh", async () => {
    const database = openDb();
    await upsertBoundWallet(database, {
      walletAddress: W1,
      username: "alice",
      nowIso: new Date(T0 - 10 * DAY_MS).toISOString(),
    });
    await seedMember(database, {
      username: "alice",
      status: "bound",
      walletAddress: W1,
      checkedAtIso: new Date(T0 - 10 * DAY_MS).toISOString(),
    });
    await seedMember(database, {
      username: "bob",
      status: "unbound",
      walletAddress: null,
      checkedAtIso: new Date(T0 - 1 * DAY_MS).toISOString(),
    });
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.endsWith("/member/alice") || url.endsWith("/member/bob")) {
        throw new Error("fresh members must not be refetched");
      }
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
    expect(result.requeued).toBe(0);
    expect(result.checked).toEqual([]);
    expect(result.pendingRemaining).toBe(0);
    expect(calls).toHaveLength(0);
    expect((await loadBoundWalletMap(database)).get(W1)).toBe("alice");
  });

  it("rechecks stale unbound/bound users and applies bind, rebind and unbind changes", async () => {
    const database = openDb();
    const old = new Date(T0 - 20 * DAY_MS).toISOString();
    for (const [wallet, username] of [
      [W1, "alice"],
      [W2, "carol"],
      [W3, "dave"],
      [W5, "fresh"],
    ] as const) {
      await upsertBoundWallet(database, { walletAddress: wallet, username, nowIso: old });
    }

    // Stale: alice (bound, 15d > 14d), carol (bound, 15d), dave (bound, 15d),
    // bob (unbound, 8d > 7d). Fresh: fresh (bound, 2d).
    await seedMember(database, {
      username: "alice",
      status: "bound",
      walletAddress: W1,
      checkedAtIso: new Date(T0 - 15 * DAY_MS).toISOString(),
    });
    await seedMember(database, {
      username: "bob",
      status: "unbound",
      checkedAtIso: new Date(T0 - 8 * DAY_MS).toISOString(),
    });
    await seedMember(database, {
      username: "carol",
      status: "bound",
      walletAddress: W2,
      checkedAtIso: new Date(T0 - 15 * DAY_MS).toISOString(),
    });
    await seedMember(database, {
      username: "dave",
      status: "bound",
      walletAddress: W3,
      checkedAtIso: new Date(T0 - 15 * DAY_MS).toISOString(),
    });
    await seedMember(database, {
      username: "fresh",
      status: "bound",
      walletAddress: W5,
      checkedAtIso: new Date(T0 - 2 * DAY_MS).toISOString(),
      attempts: 1,
    });

    const { fetchImpl, calls } = makeFetch((url) => {
      // alice changed wallet W1 -> W4.
      if (url.endsWith("/member/alice")) return htmlResponse(memberHtml("alice", W4));
      // bob went from unbound to bound with W1 (alice's old wallet).
      if (url.endsWith("/member/bob")) return htmlResponse(memberHtml("bob", W1));
      // carol kept the same wallet.
      if (url.endsWith("/member/carol")) return htmlResponse(memberHtml("carol", W2));
      // dave removed the binding.
      if (url.endsWith("/member/dave")) return htmlResponse(memberHtml("dave", null));
      if (url.endsWith("/member/fresh")) throw new Error("fresh member must not be refetched");
      return htmlResponse("nope", 404);
    });

    const sleeps: number[] = [];
    const env: CrawlEnv = { V2EX_CRAWL_BATCH_SIZE: "10", V2EX_CRAWL_DELAY_MS: "1000" };
    const result = await runCrawlBatch(database, {
      env,
      nowMs: T0,
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0,
    });

    expect(result.ran).toBe(true);
    expect(result.requeued).toBe(4);
    expect(result.checked.map((item) => [item.username, item.status, item.walletAddress])).toEqual([
      ["alice", "bound", W4],
      ["bob", "bound", W1],
      ["carol", "bound", W2],
      ["dave", "unbound", null],
    ]);
    expect(result.counts).toEqual({ bound: 3, unbound: 1, failed: 0 });
    expect(result.pendingRemaining).toBe(0);
    expect(sleeps).toEqual([1000, 1000, 1000]);
    expect(calls.map((call) => call.url.split("/member/")[1]).sort()).toEqual([
      "alice",
      "bob",
      "carol",
      "dave",
    ]);

    // Mappings reflect the new bindings; stale own mappings were removed.
    const wallets = await loadBoundWalletMap(database);
    expect(wallets.get(W1)).toBe("bob");
    expect(wallets.get(W2)).toBe("carol");
    expect(wallets.get(W4)).toBe("alice");
    expect(wallets.has(W3)).toBe(false);
    expect(wallets.get(W5)).toBe("fresh");
    expect(wallets.size).toBe(4);

    const { results: rows } = await database
      .prepare(
        `SELECT username, status, wallet_address, attempts, checked_at
         FROM v2ex_wallet_crawl_members ORDER BY username`,
      )
      .all<{
        username: string;
        status: string;
        wallet_address: string | null;
        attempts: number;
        checked_at: string | null;
      }>();
    const byName = Object.fromEntries(rows.map((row) => [row.username, row]));
    expect(byName.alice).toMatchObject({ status: "bound", wallet_address: W4, attempts: 1 });
    expect(byName.bob).toMatchObject({ status: "bound", wallet_address: W1, attempts: 1 });
    expect(byName.carol).toMatchObject({ status: "bound", wallet_address: W2, attempts: 1 });
    expect(byName.dave).toMatchObject({ status: "unbound", wallet_address: null, attempts: 1 });
    expect(byName.alice?.checked_at).toBe(new Date(T0).toISOString());
    expect(byName.fresh).toMatchObject({
      status: "bound",
      wallet_address: W5,
      attempts: 1,
      checked_at: new Date(T0 - 2 * DAY_MS).toISOString(),
    });

    // Immediately after the recheck nothing is stale again.
    const next = await runCrawlBatch(database, {
      env,
      nowMs: T0 + 180_000,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(next.requeued).toBe(0);
    expect(next.checked).toEqual([]);
    expect(next.pendingRemaining).toBe(0);
  });

  it("leaves another member's mapping untouched when an old wallet was re-bound", async () => {
    const database = openDb();
    // New owner bob already wrote W1 -> bob; stale row for alice still says W1.
    await upsertBoundWallet(database, {
      walletAddress: W1,
      username: "bob",
      nowIso: new Date(T0 - 1 * DAY_MS).toISOString(),
    });
    await seedMember(database, {
      username: "alice",
      status: "bound",
      walletAddress: W1,
      checkedAtIso: new Date(T0 - 20 * DAY_MS).toISOString(),
    });
    const { fetchImpl } = makeFetch((url) => {
      if (url.endsWith("/member/alice")) return htmlResponse(memberHtml("alice", W4));
      return htmlResponse("nope", 404);
    });
    const result = await runCrawlBatch(database, {
      env: {},
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(result.checked).toEqual([
      { username: "alice", status: "bound", canonicalUsername: "alice", walletAddress: W4 },
    ]);
    const wallets = await loadBoundWalletMap(database);
    expect(wallets.get(W1)).toBe("bob");
    expect(wallets.get(W4)).toBe("alice");
  });

  it("can disable rechecking with 0 days", async () => {
    const database = openDb();
    await seedMember(database, {
      username: "old_unbound",
      status: "unbound",
      checkedAtIso: new Date(T0 - 100 * DAY_MS).toISOString(),
    });
    const { fetchImpl, calls } = makeFetch(() => {
      throw new Error("disabled recheck must not fetch");
    });
    const result = await runCrawlBatch(database, {
      env: { V2EX_RECHECK_UNBOUND_DAYS: "0" },
      nowMs: T0,
      fetchImpl,
      sleep: async () => {},
      random: () => 0,
    });
    expect(result.requeued).toBe(0);
    expect(result.checked).toEqual([]);
    expect(result.pendingRemaining).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe("shouldAttemptScheduledCrawl (isolate-local D1 throttle)", () => {
  afterEach(() => {
    resetScheduledCrawlThrottle();
  });

  it("allows at most one scheduled crawl attempt per interval per isolate", () => {
    resetScheduledCrawlThrottle();
    const env: CrawlEnv = { ...ENV, V2EX_CRAWL_INTERVAL_SECONDS: "180" };
    expect(shouldAttemptScheduledCrawl(T0, env)).toBe(true);
    // Every 30s poll inside the interval is rejected without touching D1.
    expect(shouldAttemptScheduledCrawl(T0 + 30_000, env)).toBe(false);
    expect(shouldAttemptScheduledCrawl(T0 + 60_000, env)).toBe(false);
    expect(shouldAttemptScheduledCrawl(T0 + 179_999, env)).toBe(false);
    expect(shouldAttemptScheduledCrawl(T0 + 180_000, env)).toBe(true);
    expect(shouldAttemptScheduledCrawl(T0 + 200_000, env)).toBe(false);
  });

  it("honours a custom interval and falls back to the 180s default", () => {
    resetScheduledCrawlThrottle();
    const fast: CrawlEnv = { V2EX_CRAWL_INTERVAL_SECONDS: "60" };
    expect(shouldAttemptScheduledCrawl(T0, fast)).toBe(true);
    expect(shouldAttemptScheduledCrawl(T0 + 59_999, fast)).toBe(false);
    expect(shouldAttemptScheduledCrawl(T0 + 60_000, fast)).toBe(true);

    resetScheduledCrawlThrottle();
    expect(shouldAttemptScheduledCrawl(T0, {})).toBe(true);
    expect(shouldAttemptScheduledCrawl(T0 + 179_000, {})).toBe(false);
    expect(shouldAttemptScheduledCrawl(T0 + 180_000, {})).toBe(true);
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
      recheckUnboundMs: 7 * DAY_MS,
      recheckBoundMs: 14 * DAY_MS,
    });
  });

  it("strips a pasted 'Bearer ' prefix from V2EX_API_TOKEN", () => {
    expect(readCrawlConfig({ V2EX_API_TOKEN: "  Bearer abc-123  " }).apiToken).toBe("abc-123");
    expect(readCrawlConfig({ V2EX_API_TOKEN: "bearer\tabc-123" }).apiToken).toBe("abc-123");
    expect(readCrawlConfig({ V2EX_API_TOKEN: "Bearer   " }).apiToken).toBeNull();
  });

  it("clamps unsafe values and trims overrides", () => {
    const cfg = readCrawlConfig({
      V2EX_API_TOKEN: "  tok  ",
      V2EX_API_BASE: "https://api.example.test/v2/",
      V2EX_MEMBER_BASE: "https://member.example.test/",
      V2EX_CRAWL_INTERVAL_SECONDS: "1",
      V2EX_CRAWL_BATCH_SIZE: "99",
      V2EX_CRAWL_DELAY_MS: "1",
      V2EX_RECHECK_UNBOUND_DAYS: "0",
      V2EX_RECHECK_BOUND_DAYS: "999",
    });
    expect(cfg.apiToken).toBe("tok");
    expect(cfg.apiBase).toBe("https://api.example.test/v2");
    expect(cfg.memberBase).toBe("https://member.example.test");
    expect(cfg.intervalMs).toBe(30_000);
    expect(cfg.batchSize).toBe(10);
    expect(cfg.delayMs).toBe(500);
    expect(cfg.recheckUnboundMs).toBe(0);
    expect(cfg.recheckBoundMs).toBe(365 * DAY_MS);
  });

  it("falls back to defaults for non-numeric values", () => {
    const cfg = readCrawlConfig({
      V2EX_CRAWL_INTERVAL_SECONDS: "abc",
      V2EX_CRAWL_BATCH_SIZE: "",
      V2EX_CRAWL_DELAY_MS: "NaN",
      V2EX_RECHECK_UNBOUND_DAYS: "abc",
      V2EX_RECHECK_BOUND_DAYS: "",
    });
    expect(cfg.intervalMs).toBe(180_000);
    expect(cfg.batchSize).toBe(3);
    expect(cfg.delayMs).toBe(1500);
    expect(cfg.recheckUnboundMs).toBe(7 * DAY_MS);
    expect(cfg.recheckBoundMs).toBe(14 * DAY_MS);
  });
});
