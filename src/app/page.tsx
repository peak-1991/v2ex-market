import { AdPopup } from "@/components/AdPopup";
import { MarketDashboard } from "@/components/MarketDashboard";
import { getMarketSnapshot } from "@/lib/market/service";
import type { MarketSnapshot } from "@/lib/market/types";
import { enrichSnapshotWithV2exUsernames } from "@/lib/v2ex-wallets/enrich";
import { getV2exRuntime } from "@/lib/v2ex-wallets/runtime";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  let initialSnapshot: MarketSnapshot | null = null;
  let initialError: string | null = null;

  try {
    const { db } = await getV2exRuntime();
    const snapshot = await getMarketSnapshot({ db });
    initialSnapshot = await enrichSnapshotWithV2exUsernames(snapshot, db);
  } catch (error) {
    // The client dashboard retries on mount, so a cold upstream failure should
    // still render the page instead of a hard error screen. Pass the message
    // along so the error state appears immediately instead of after a second wait.
    console.error("[page] initial snapshot unavailable", error);
    initialError = error instanceof Error ? error.message : "行情数据暂时不可用，请稍后重试。";
  }

  return (
    <>
      <MarketDashboard initialSnapshot={initialSnapshot} initialError={initialError} />
      <AdPopup />
    </>
  );
}
