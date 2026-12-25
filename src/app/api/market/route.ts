import { MarketDataError, getMarketSnapshot } from "@/lib/market/service";
import type { ApiErrorBody } from "@/lib/market/types";
import { runCrawlBatch, shouldAttemptScheduledCrawl } from "@/lib/v2ex-wallets/crawler";
import { enrichSnapshotWithV2exUsernames } from "@/lib/v2ex-wallets/enrich";
import { getV2exRuntime } from "@/lib/v2ex-wallets/runtime";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    const rawSnapshot = await getMarketSnapshot();
    const { db, waitUntil } = await getV2exRuntime();
    const snapshot = await enrichSnapshotWithV2exUsernames(rawSnapshot, db);

    // Piggyback the slow V2EX wallet crawl on normal market refreshes. The
    // isolate-local throttle skips D1 entirely on between-batch polls, and the
    // D1 slot claim guards across isolates. Skipped in mock/demo mode.
    if (db && !rawSnapshot.meta.mock && shouldAttemptScheduledCrawl()) {
      waitUntil(runCrawlBatch(db, { env: process.env }));
    }

    const sources = [
      ...new Set(
        [
          snapshot.meta.sources.overview,
          snapshot.meta.sources.solana,
          snapshot.meta.sources.solanaStats,
          snapshot.meta.sources.leaderboard,
        ].filter(Boolean),
      ),
    ].join(",");

    return Response.json(snapshot, {
      headers: {
        "Cache-Control": "public, max-age=0, s-maxage=30, stale-while-revalidate=60",
        "X-Data-Sources": sources,
      },
    });
  } catch (error) {
    console.error("[api/market] failed to build snapshot", error);
    const known = error instanceof MarketDataError;
    const body: ApiErrorBody = {
      error: {
        code: known ? error.code : "INTERNAL_ERROR",
        message: "行情数据暂时不可用，请稍后重试。",
        detail:
          process.env.NODE_ENV !== "production"
            ? known
              ? error.details.join(" | ")
              : String(error)
            : undefined,
        retryAfterSeconds: 15,
      },
    };
    return Response.json(body, {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "15" },
    });
  }
}
