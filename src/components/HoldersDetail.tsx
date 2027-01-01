"use client";

import Link from "next/link";
import useSWR from "swr";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  formatDateTime,
  formatInteger,
  formatPriceUsd,
  formatSolPrice,
  formatTokenBalance,
  formatTraderUsd,
  providerLabel,
  shortAddress,
} from "@/lib/format";
import { ApiRequestError, fetchSnapshot } from "@/lib/market/client";
import type { MarketSnapshot, ProviderId } from "@/lib/market/types";
import { BrandMark } from "./Brand";
import { CopyButton } from "./CopyButton";
import { Topbar } from "./Topbar";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ChartIcon,
  ClockIcon,
  CoinsIcon,
  InfoIcon,
  RefreshIcon,
  SwapIcon,
} from "./icons";

const REFRESH_MS = 30_000;

const SOFT_BADGE =
  "h-6 rounded-full px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)]";

function HoldersFooter({ snapshot }: { snapshot: MarketSnapshot | null }) {
  const ids = [snapshot?.meta.sources.overview, snapshot?.meta.sources.holders].filter(
    (id): id is ProviderId => Boolean(id),
  );
  const sources = [...new Set(ids)].map(providerLabel);

  return (
    <footer className="page-footer">
      <div className="footer-brand">
        <BrandMark size={22} />
        <span>V2EX 持有龙虎榜 · 非官方 Solana 链上数据看板</span>
      </div>
      <p>
        {sources.length > 0 ? `本次数据来源：${sources.join(" · ")}。` : ""}
        V2EX 持有龙虎榜只统计已在 V2EX 绑定 Solana 钱包的地址，按 $V2EX 持有数量展示前
        100 名；每日北京时间 08:00 统计一次快照（余额由后台定时刷新），排名与持有数量固定在快照时点，持有金额按当前
        $V2EX 与 SOL 价格折算。价格每 30 秒刷新，时间均为北京时间（UTC+8）。
      </p>
      <p>本页面不提供投资建议，数字资产价格波动较大，请自行研究并注意风险。</p>
    </footer>
  );
}

export function HoldersDetail({
  initialSnapshot,
  initialError = null,
}: {
  initialSnapshot: MarketSnapshot | null;
  initialError?: string | null;
}) {
  const { data, error, isValidating, mutate } = useSWR<MarketSnapshot, ApiRequestError>(
    "/api/market",
    fetchSnapshot,
    {
      fallbackData: initialSnapshot ?? undefined,
      keepPreviousData: true,
      revalidateOnMount: !initialSnapshot,
      refreshInterval: REFRESH_MS,
      refreshWhenHidden: false,
      revalidateOnFocus: false,
      dedupingInterval: 10_000,
      errorRetryCount: 3,
      errorRetryInterval: 12_000,
    },
  );

  async function handleRefresh() {
    try {
      await mutate();
    } catch {
      // Errors are surfaced through SWR's error state and the notice stack.
    }
  }

  const snapshot = data ?? null;
  const errorMessage = error?.message ?? (snapshot ? null : initialError);
  const holders = snapshot?.holders ?? null;
  const token = snapshot?.token ?? null;
  const showRefreshError = Boolean(error && snapshot);
  const entries = holders?.entries ?? [];
  const maxAmount = entries.reduce((max, entry) => Math.max(max, entry.tokenAmount), 0);

  return (
    <TooltipProvider delayDuration={250}>
      <div className="app-shell" id="top">
        <Topbar
          solana={snapshot?.solana ?? null}
          updatedAt={snapshot?.meta.generatedAt ?? null}
          isValidating={isValidating}
          failed={!snapshot && Boolean(errorMessage)}
          onRefresh={handleRefresh}
          brandHref="/"
        />

        <main className="page holders-page">
          <Link className="back-link" href="/">
            <ArrowLeftIcon size={14} />
            返回龙虎榜首页
          </Link>

          {!snapshot ? (
            errorMessage ? (
              <div className="card error-state" role="alert">
                <span className="error-icon" aria-hidden="true">
                  <AlertTriangleIcon size={26} />
                </span>
                <h1>暂时无法获取持有龙虎榜</h1>
                <p>{errorMessage}</p>
                <Button
                  type="button"
                  variant="default"
                  size="lg"
                  onClick={handleRefresh}
                  disabled={isValidating}
                >
                  <RefreshIcon className={isValidating ? "spin" : undefined} />
                  {isValidating ? "正在重试…" : "重新加载"}
                </Button>
                <p className="error-hint">
                  页面会自动重试。数据来自第三方公共 API，短暂限流或网络波动都可能导致加载失败。
                </p>
              </div>
            ) : (
              <div className="card leaderboard-card leaderboard-card-loading" aria-busy="true">
                <div className="leaderboard-unavailable" role="status" aria-live="polite">
                  <RefreshIcon size={20} className="spin" />
                  <div>
                    <p>正在加载持有龙虎榜…</p>
                    <p className="leaderboard-unavailable-hint">
                      榜单读取每日 08:00 快照，稍等片刻。
                    </p>
                  </div>
                </div>
              </div>
            )
          ) : (
            <>
              {showRefreshError || snapshot.meta.warnings.length > 0 ? (
                <div className="notice-stack">
                  {showRefreshError ? (
                    <div className="notice notice-error" role="alert">
                      <AlertTriangleIcon size={16} />
                      <p>
                        刷新失败：{error?.message ?? "未知错误"}。当前展示上次成功获取的数据。
                      </p>
                      <button
                        type="button"
                        className="notice-action"
                        onClick={handleRefresh}
                        disabled={isValidating}
                      >
                        重试
                      </button>
                    </div>
                  ) : null}

                  {snapshot.meta.warnings.length > 0 ? (
                    <div
                      className={`notice ${snapshot.meta.mock ? "notice-warn" : "notice-info"}`}
                      role="status"
                    >
                      <InfoIcon size={16} />
                      <div className="notice-content">
                        {snapshot.meta.warnings.length === 1 ? (
                          <p>{snapshot.meta.warnings[0]}</p>
                        ) : (
                          <>
                            <p>部分数据使用了降级或缓存来源：</p>
                            <ul>
                              {snapshot.meta.warnings.map((warning, index) => (
                                <li key={`${index}-${warning}`}>{warning}</li>
                              ))}
                            </ul>
                          </>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <section
                className="card leaderboard-card holder-card holders-detail-card"
                aria-labelledby="holders-detail-title"
              >
                {holders ? (
                  <Badge
                    variant="secondary"
                    className={`absolute -top-2.5 -right-2.5 z-10 gap-1.5 px-2.5 text-[11px] font-semibold ${
                      snapshot.meta.mock
                        ? "bg-amber-400 text-neutral-900"
                        : "bg-emerald-600 text-white"
                    }`}
                  >
                    <span
                      className={`size-1.5 rounded-full ${snapshot.meta.mock ? "bg-amber-950" : "bg-emerald-200"}`}
                      aria-hidden="true"
                    />
                    {snapshot.meta.mock ? "Demo" : "Live"}
                  </Badge>
                ) : null}

                <div className="leaderboard-head">
                  <div>
                    <span className="eyebrow">V2EX 绑定钱包 · $V2EX 持仓</span>
                    <div className="leaderboard-title-row">
                      <h1 id="holders-detail-title">V2EX 持有龙虎榜</h1>
                      <Badge variant="secondary" className={SOFT_BADGE}>
                        TOP 100
                      </Badge>
                    </div>
                    <p className="leaderboard-desc">
                      仅统计已在 V2EX 绑定 Solana 钱包的地址，按 $V2EX 持有数量取前 100
                      名；每日北京时间 08:00 统计一次，持有金额按当前 $V2EX 价格折算为 USD。
                    </p>
                  </div>
                  {holders ? (
                    <div className="leaderboard-badges">
                      {snapshot.meta.mock ? (
                        <Badge
                          variant="outline"
                          className="h-6 rounded-full border-[var(--warning-border)] bg-[var(--warning-soft)] px-2.5 text-[11.5px] font-semibold text-[var(--warning)]"
                        >
                          演示数据
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className={SOFT_BADGE}>
                          <ClockIcon size={13} />
                          每日 08:00 统计
                        </Badge>
                      )}
                      <Badge variant="secondary" className={SOFT_BADGE}>
                        数据源 {providerLabel(holders.source)}
                      </Badge>
                    </div>
                  ) : null}
                </div>

                {holders?.daily && holders.asOf ? (
                  <div className="range-toolbar">
                    <span className="range-hint">
                      每日 08:00 统计 · 本次截至 {formatDateTime(holders.asOf)}（北京时间）
                      {holders.updatedAt
                        ? ` · 余额同步于 ${formatDateTime(holders.updatedAt)}`
                        : ""}
                    </span>
                    {token ? (
                      <span className="range-hint">
                        当前 $V2EX 价格 {formatPriceUsd(token.priceUsd)}
                        {token.priceSol != null
                          ? ` · ≈ ${formatSolPrice(token.priceSol)} SOL`
                          : ""}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {!holders ? (
                  <div className="leaderboard-unavailable" role="status">
                    <AlertTriangleIcon size={20} />
                    <div>
                      <p>持有龙虎榜数据暂不可用</p>
                      <p className="leaderboard-unavailable-hint">
                        需要 D1 保存的每日 08:00 持有快照，当前价格不受影响，榜单会自动重试。
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="default"
                      className="ml-auto"
                      onClick={handleRefresh}
                      disabled={isValidating}
                    >
                      <RefreshIcon className={isValidating ? "spin" : undefined} />
                      {isValidating ? "正在重试…" : "重试"}
                    </Button>
                  </div>
                ) : (
                  <>
                    <div className="lb-summary lb-summary-3">
                      <div className="lb-stat">
                        <span className="lb-stat-label">
                          <CoinsIcon size={14} />
                          已绑定钱包
                        </span>
                        <strong className="lb-stat-value">
                          {formatInteger(holders.boundWalletCount)} 个
                        </strong>
                        <span className="lb-stat-hint">V2EX 已绑定 Solana 钱包</span>
                      </div>

                      <div className="lb-stat">
                        <span className="lb-stat-label">
                          <ChartIcon size={14} />
                          持仓钱包
                        </span>
                        <strong className="lb-stat-value">
                          {formatInteger(holders.holderCount)} 个
                        </strong>
                        <span className="lb-stat-hint">已同步余额且持有 $V2EX</span>
                      </div>

                      <div className="lb-stat">
                        <span className="lb-stat-label">
                          <SwapIcon size={14} />
                          绑定钱包合计持仓
                        </span>
                        <strong
                          className="lb-stat-value"
                          title={`${formatTokenBalance(holders.totalTokenAmount)} $V2EX · ${formatTraderUsd(holders.totalValueUsd)}`}
                        >
                          {formatTraderUsd(holders.totalValueUsd)}
                        </strong>
                        <span className="lb-stat-hint">
                          {formatTokenBalance(holders.totalTokenAmount)} $V2EX
                        </span>
                      </div>
                    </div>

                    <div className="board holder-board">
                      <header className="board-head">
                        <span className="board-icon" aria-hidden="true">
                          <CoinsIcon size={17} />
                        </span>
                        <div className="board-titles">
                          <h2>持有 TOP 100</h2>
                          <p>按 $V2EX 持有数量排序（仅 V2EX 绑定钱包 · 每日 08:00 快照）</p>
                        </div>
                        <span className="board-count">
                          上榜 {formatInteger(entries.length)} 名
                        </span>
                      </header>

                      {entries.length === 0 ? (
                        <p className="board-empty">
                          暂无可展示的绑定钱包持仓，下一轮每日 08:00
                          快照统计后会出现在这里。
                        </p>
                      ) : (
                        <ol className="board-list">
                          {entries.map((entry) => {
                            const width =
                              maxAmount > 0
                                ? Math.max(2, (entry.tokenAmount / maxAmount) * 100)
                                : 0;
                            const sharePct =
                              holders.totalTokenAmount > 0
                                ? (entry.tokenAmount / holders.totalTokenAmount) * 100
                                : 0;
                            return (
                              <li
                                className="board-row"
                                key={entry.address}
                                id={`rank-${entry.rank}`}
                              >
                                <span
                                  className={`rank-badge${entry.rank <= 3 ? ` rank-${entry.rank}` : ""}`}
                                  aria-label={`第 ${entry.rank} 名`}
                                >
                                  {entry.rank}
                                </span>
                                <div className="board-main">
                                  <div className="board-line">
                                    <span className="board-wallet">
                                      <a
                                        className="trader-username"
                                        href={`https://www.v2ex.com/member/${encodeURIComponent(entry.username)}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title={`V2EX 用户 ${entry.username} · 钱包 ${entry.address}`}
                                      >
                                        {entry.username}
                                      </a>
                                      <a
                                        className="trader-address holder-address"
                                        href={`https://solscan.io/account/${encodeURIComponent(entry.address)}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title={`${entry.address} · 在 Solscan 查看`}
                                      >
                                        {shortAddress(entry.address, 4, 4)}
                                      </a>
                                      <CopyButton
                                        value={entry.address}
                                        label="复制钱包地址"
                                        copiedLabel="已复制"
                                        compact
                                        className="copy-row-button"
                                      />
                                    </span>
                                    <strong
                                      className="board-value"
                                      title={`持有 ${formatTokenBalance(entry.tokenAmount)} $V2EX · ${formatTraderUsd(entry.valueUsd)}`}
                                    >
                                      {formatTraderUsd(entry.valueUsd)}
                                    </strong>
                                  </div>
                                  <div className="board-line board-line-sub">
                                    <span className="board-detail">
                                      持有 {formatTokenBalance(entry.tokenAmount)} $V2EX · 占比{" "}
                                      {sharePct.toFixed(2)}%
                                      {entry.valueSol != null
                                        ? ` · ≈ ${formatSolPrice(entry.valueSol)} SOL`
                                        : ""}
                                    </span>
                                  </div>
                                  <span className="board-bar" aria-hidden="true">
                                    <span style={{ width: `${width}%` }} />
                                  </span>
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                      )}
                    </div>

                    <div className="leaderboard-foot">
                      <p>
                        上榜 {formatInteger(entries.length)} 名 · 持仓钱包{" "}
                        {formatInteger(holders.holderCount)} 个 · 已绑定钱包{" "}
                        {formatInteger(holders.boundWalletCount)} 个
                      </p>
                      <p>
                        同一实体可能使用多个钱包；持有榜每日北京时间 08:00
                        统计一次，排名与持有数量固定在快照时点，持有金额随当前价格变化。
                      </p>
                    </div>
                  </>
                )}
              </section>

              <HoldersFooter snapshot={snapshot} />
            </>
          )}
        </main>
      </div>
    </TooltipProvider>
  );
}
