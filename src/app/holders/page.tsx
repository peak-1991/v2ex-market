import type { Metadata } from "next";
import { AdPopup } from "@/components/AdPopup";
import { HoldersDetail } from "@/components/HoldersDetail";
import { getMarketSnapshot } from "@/lib/market/service";
import type { MarketSnapshot } from "@/lib/market/types";
import { getV2exRuntime } from "@/lib/v2ex-wallets/runtime";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "V2EX 持有龙虎榜 TOP 100",
  description:
    "V2EX 持有龙虎榜详情页：列出持有 $V2EX 且已在 V2EX 绑定 Solana 钱包的前 100 名，展示用户名、钱包地址、持有个数与按当前价格折算的持有金额。",
};

export default async function HoldersPage() {
  let initialSnapshot: MarketSnapshot | null = null;
  let initialError: string | null = null;

  try {
    const { db } = await getV2exRuntime();
    initialSnapshot = await getMarketSnapshot({ db });
  } catch (error) {
    console.error("[holders] initial snapshot unavailable", error);
    initialError = error instanceof Error ? error.message : "持有龙虎榜数据暂时不可用，请稍后重试。";
  }

  return (
    <>
      <HoldersDetail initialSnapshot={initialSnapshot} initialError={initialError} />
      <AdPopup />
    </>
  );
}
