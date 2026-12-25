import { runCrawlBatch } from "@/lib/v2ex-wallets/crawler";
import { clearBoundWalletCache } from "@/lib/v2ex-wallets/enrich";
import { getV2exRuntime } from "@/lib/v2ex-wallets/runtime";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) {
    mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return mismatch === 0;
}

function extractSecret(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization && authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim() || null;
  }
  const header = request.headers.get("x-crawl-secret")?.trim();
  if (header) return header;
  return new URL(request.url).searchParams.get("token")?.trim() || null;
}

/**
 * Manually run one slow crawl batch (same throttling as the automatic crawl
 * triggered by /api/market). Protected by V2EX_CRAWL_SECRET; in local
 * development the route is open when the secret is not configured.
 */
export async function POST(request: Request) {
  const secret = process.env.V2EX_CRAWL_SECRET?.trim();
  if (!secret && process.env.NODE_ENV === "production") {
    return Response.json(
      { error: "V2EX_CRAWL_SECRET 未配置，已禁用手动爬取接口。" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (secret) {
    const provided = extractSecret(request);
    if (!provided || !safeEqual(provided, secret)) {
      return Response.json(
        { error: "未授权：请提供有效的 V2EX_CRAWL_SECRET。" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const { db } = await getV2exRuntime();
  if (!db) {
    return Response.json(
      { error: "D1 绑定 DB 不可用。" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const summary = await runCrawlBatch(db);
    clearBoundWalletCache();
    return Response.json(summary, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("[api/v2ex-wallets/crawl] crawl failed", error);
    return Response.json(
      {
        error: "爬取批次执行失败。",
        detail: process.env.NODE_ENV !== "production" ? String(error) : undefined,
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
