import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatClock, formatPriceUsd, providerLabel } from "@/lib/format";
import type { SolanaPrice } from "@/lib/market/types";
import { BrandMark } from "./Brand";
import { ThemeToggle } from "./ThemeToggle";
import { RefreshIcon } from "./icons";

export function Topbar({
  solana,
  updatedAt,
  isValidating,
  failed,
  onRefresh,
  brandHref = "#top",
}: {
  solana: SolanaPrice | null;
  updatedAt: string | null;
  isValidating: boolean;
  failed: boolean;
  onRefresh: () => Promise<void> | void;
  /** Link target of the brand mark; home anchors to the top, sub-pages go home. */
  brandHref?: string;
}) {
  const statusText = updatedAt
    ? `更新于 ${formatClock(updatedAt)}`
    : failed
      ? "数据源暂不可用"
      : "连接数据源…";
  const refreshLabel = isValidating ? "正在刷新数据" : "刷新数据";

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href={brandHref} aria-label="V2EX 龙虎榜首页">
          <BrandMark size={36} />
          <span className="brand-text">
            <strong>V2EX 龙虎榜</strong>
            <small>Solana 链上交易钱包排行</small>
          </span>
        </a>

        <div className="topbar-actions">
          {solana ? (
            <div
              className="sol-chip"
              title={`SOL / USD · ${providerLabel(solana.source)}`}
              aria-label={`SOL 当前价格 ${formatPriceUsd(solana.priceUsd)}`}
            >
              <span className="sol-chip-label">SOL</span>
              <strong className="sol-chip-price">{formatPriceUsd(solana.priceUsd)}</strong>
            </div>
          ) : null}

          <div
            className="topbar-status"
            title="数据生成时间（北京时间 UTC+8）"
            aria-label={statusText}
          >
            <span
              className={`status-dot${failed ? " is-error" : ""}${isValidating && !failed ? " is-pulsing" : ""}`}
              aria-hidden="true"
            />
            <span className="topbar-status-text">{statusText}</span>
          </div>

          <ThemeToggle />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="icon-button"
                onClick={onRefresh}
                disabled={isValidating}
                aria-label={refreshLabel}
                title={isValidating ? "正在刷新…" : "刷新数据"}
              >
                <RefreshIcon className={isValidating ? "spin" : undefined} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {isValidating ? "正在刷新…" : "刷新数据"}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
