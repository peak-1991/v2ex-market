"use client";

import { useState, type ReactNode } from "react";
import useSWR from "swr";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { getLeaderboardRange, LEADERBOARD_RANGES } from "@/lib/market/config";
import {
  formatClock,
  formatCompactUsd,
  formatDateTime,
  formatFullUsd,
  formatInteger,
  formatPct,
  formatPriceUsd,
  formatShortDateTime,
  formatSignedUsd,
  formatSolPrice,
  formatTokenBalance,
  formatTraderUsd,
  providerLabel,
  shortAddress,
} from "@/lib/format";
import type {
  ApiErrorBody,
  HolderLeaderboard,
  Leaderboard,
  LeaderboardRangeKey,
  MarketSnapshot,
  ProviderId,
  SolanaPrice,
  TraderRankEntry,
} from "@/lib/market/types";
import { BrandMark, SolanaMark } from "./Brand";
import { CopyButton } from "./CopyButton";
import { ThemeToggle } from "./ThemeToggle";
import { TokenAvatar } from "./TokenAvatar";
import {
  AlertTriangleIcon,
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  ChartIcon,
  ClockIcon,
  CoinsIcon,
  ExternalLinkIcon,
  InfoIcon,
  RefreshIcon,
  ShieldIcon,
  SwapIcon,
} from "./icons";

const REFRESH_MS = 30_000;

const SOFT_BADGE =
  "h-6 rounded-full px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)]";

class ApiRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
  }
}

async function fetchSnapshot(url: string): Promise<MarketSnapshot> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const errorBody = body as Partial<ApiErrorBody> | null;
    throw new ApiRequestError(
      errorBody?.error?.message ?? `请求失败（HTTP ${response.status}）`,
      response.status,
    );
  }

  if (!body || typeof body !== "object" || !("token" in body) || !("meta" in body)) {
    throw new ApiRequestError("行情接口返回格式异常", response.status);
  }

  return body as MarketSnapshot;
}

function toneClass(value: number): string {
  if (value === 0) return "delta-flat";
  return value > 0 ? "delta-up" : "delta-down";
}

function PriceStats({
  change24hPct,
  marketCapUsd,
}: {
  change24hPct: number | null;
  marketCapUsd: number | null;
}) {
  return (
    <div className="price-card-stats">
      <span className="price-stat">
        <span className="price-stat-label">24h 涨跌</span>
        <span
          className={`price-stat-value${change24hPct == null ? "" : ` ${toneClass(change24hPct)}`}`}
        >
          {formatPct(change24hPct)}
        </span>
      </span>
      <span className="price-stat">
        <span className="price-stat-label">市值</span>
        <span
          className="price-stat-value"
          title={marketCapUsd == null ? undefined : `当前市值 ${formatFullUsd(marketCapUsd)}`}
        >
          {formatCompactUsd(marketCapUsd)}
        </span>
      </span>
    </div>
  );
}

type BoardKey = "byVolume" | "byBuy" | "bySell";

interface BoardConfig {
  key: BoardKey;
  tone: "volume" | "buy" | "sell";
  title: string;
  tabLabel: string;
  subtitle: string;
  emptyLabel: string;
  icon: typeof ChartIcon;
  metric: (entry: TraderRankEntry) => number;
  detail: (entry: TraderRankEntry) => ReactNode;
}

const BOARDS: BoardConfig[] = [
  {
    key: "byVolume",
    tone: "volume",
    title: "交易量 TOP 10",
    tabLabel: "交易量",
    subtitle: "按买入额 + 卖出额排序",
    emptyLabel: "成交",
    icon: ChartIcon,
    metric: (entry) => entry.totalVolumeUsd,
    detail: (entry) => (
      <>
        买 {formatTraderUsd(entry.buyVolumeUsd)} · 卖 {formatTraderUsd(entry.sellVolumeUsd)} ·{" "}
        {entry.tradeCount} 笔
      </>
    ),
  },
  {
    key: "byBuy",
    tone: "buy",
    title: "买入 TOP 10",
    tabLabel: "买入",
    subtitle: "按买入额排序",
    emptyLabel: "买入",
    icon: ArrowUpRightIcon,
    metric: (entry) => entry.buyVolumeUsd,
    detail: (entry) => (
      <>
        买 {entry.buyCount} 笔 · 净额{" "}
        <span className={toneClass(entry.netVolumeUsd)}>
          {formatSignedUsd(entry.netVolumeUsd)}
        </span>
      </>
    ),
  },
  {
    key: "bySell",
    tone: "sell",
    title: "卖出 TOP 10",
    tabLabel: "卖出",
    subtitle: "按卖出额排序",
    emptyLabel: "卖出",
    icon: ArrowDownRightIcon,
    metric: (entry) => entry.sellVolumeUsd,
    detail: (entry) => (
      <>
        卖 {entry.sellCount} 笔 · 净额{" "}
        <span className={toneClass(entry.netVolumeUsd)}>
          {formatSignedUsd(entry.netVolumeUsd)}
        </span>
      </>
    ),
  },
];

function Topbar({
  solana,
  updatedAt,
  isValidating,
  failed,
  onRefresh,
}: {
  solana: SolanaPrice | null;
  updatedAt: string | null;
  isValidating: boolean;
  failed: boolean;
  onRefresh: () => Promise<void> | void;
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
        <a className="brand" href="#top" aria-label="V2EX 龙虎榜首页">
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

function LoadingState() {
  return (
    <div className="loading-layout" aria-busy="true" aria-live="polite">
      <span className="sr-only">正在加载龙虎榜数据…</span>
      <div className="price-strip">
        {[0, 1].map((index) => (
          <div className="card price-card skeleton-card" key={index}>
            <div className="skeleton-row">
              <div className="skeleton skeleton-avatar skeleton-avatar-sm" />
              <div className="skeleton-stack">
                <div className="skeleton skeleton-line w-40" />
                <div className="skeleton skeleton-line w-60" />
              </div>
            </div>
            <div className="skeleton skeleton-price skeleton-price-sm" />
            <div className="skeleton skeleton-line w-50" />
          </div>
        ))}
      </div>
      <div className="card leaderboard-card skeleton-card">
        <div className="skeleton-stack">
          <div className="skeleton skeleton-line w-20" />
          <div className="skeleton skeleton-line w-40" />
          <div className="skeleton skeleton-line w-60" />
        </div>
        <div className="lb-summary">
          {[0, 1, 2, 3].map((index) => (
            <div className="skeleton skeleton-tile" key={index} />
          ))}
        </div>
        <div className="board skeleton-board">
          <div className="skeleton skeleton-line w-50" />
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div className="skeleton skeleton-line w-70" key={row} />
          ))}
        </div>
      </div>
    </div>
  );
}

function ErrorState({
  message,
  isValidating,
  onRetry,
}: {
  message: string;
  isValidating: boolean;
  onRetry: () => Promise<void> | void;
}) {
  return (
    <div className="card error-state" role="alert">
      <span className="error-icon" aria-hidden="true">
        <AlertTriangleIcon size={26} />
      </span>
      <h1>暂时无法获取龙虎榜数据</h1>
      <p>{message}</p>
      <Button
        type="button"
        variant="default"
        size="lg"
        onClick={onRetry}
        disabled={isValidating}
      >
        <RefreshIcon className={isValidating ? "spin" : undefined} />
        {isValidating ? "正在重试…" : "重新加载"}
      </Button>
      <p className="error-hint">
        页面会自动重试。数据来自第三方公共 API，短暂限流或网络波动都可能导致加载失败。
      </p>
    </div>
  );
}

function PageFooter({ snapshot }: { snapshot: MarketSnapshot | null }) {
  const ids = [
    snapshot?.meta.sources.overview,
    snapshot?.meta.sources.solana,
    snapshot?.meta.sources.solanaStats,
    snapshot?.meta.sources.leaderboard,
    snapshot?.meta.sources.holders,
  ].filter((id): id is ProviderId => Boolean(id));
  const sources = [...new Set(ids)].map(providerLabel);

  return (
    <footer className="page-footer">
      <div className="footer-brand">
        <BrandMark size={22} />
        <span>V2EX 龙虎榜 · 非官方 Solana 链上数据看板</span>
      </div>
      <p>
        {sources.length > 0
          ? `本次数据来源：${sources.join(" · ")}。`
          : "数据来源：Solana 公共 RPC（主池链上逐笔成交）、Jupiter（$V2EX 与 SOL 价格、24h 涨跌与市值）、Kraken / Coinbase（SOL 价格兜底）、CoinPaprika（SOL 24h 指标兜底）。"}
        龙虎榜统计主池成交并按交易钱包地址聚合：近 24 小时 / 7 天 / 1 个月三个区间均为每日北京时间
        08:00 统计一次的快照；V2EX 持有龙虎榜只统计已绑定钱包的 $V2EX 余额，同样为每日 08:00
        统计一次的快照（余额由后台定时刷新）；价格与 SOL 指标每 30 秒刷新，时间均为北京时间（UTC+8）。
      </p>
      <p>本页面不提供投资建议，数字资产价格波动较大，请自行研究并注意风险。</p>
    </footer>
  );
}

function BoardCard({
  config,
  entries,
  active = false,
  windowLabel,
}: {
  config: BoardConfig;
  entries: TraderRankEntry[];
  active?: boolean;
  windowLabel: string;
}) {
  const Icon = config.icon;
  const maxValue = entries.reduce((max, entry) => Math.max(max, config.metric(entry)), 0);

  return (
    <section
      className={`board board-${config.tone}${active ? " is-active" : ""}`}
      id={`board-${config.key}`}
      aria-labelledby={`board-${config.key}-title`}
    >
      <header className="board-head">
        <span className="board-icon" aria-hidden="true">
          <Icon size={17} />
        </span>
        <div className="board-titles">
          <h3 id={`board-${config.key}-title`}>{config.title}</h3>
          <p>{config.subtitle}</p>
        </div>
      </header>

      {entries.length === 0 ? (
        <p className="board-empty">
          {windowLabel}暂无{config.emptyLabel}记录。
        </p>
      ) : (
        <ol className="board-list">
          {entries.map((entry) => {
            const value = config.metric(entry);
            const width = maxValue > 0 ? Math.max(2, (value / maxValue) * 100) : 0;
            return (
              <li className="board-row" key={entry.address}>
                <span
                  className={`rank-badge${entry.rank <= 3 ? ` rank-${entry.rank}` : ""}`}
                  aria-label={`第 ${entry.rank} 名`}
                >
                  {entry.rank}
                </span>
                <div className="board-main">
                  <div className="board-line">
                    <span className="board-wallet">
                      {entry.v2exUsername ? (
                        <>
                          <a
                            className="trader-username"
                            href={`https://www.v2ex.com/member/${encodeURIComponent(entry.v2exUsername)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`V2EX 用户 ${entry.v2exUsername} · 钱包 ${entry.address}`}
                          >
                            {entry.v2exUsername}
                          </a>
                          <a
                            className="trader-address trader-wallet-address"
                            href={`https://solscan.io/account/${encodeURIComponent(entry.address)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`${entry.address} · 在 Solscan 查看`}
                          >
                            {shortAddress(entry.address, 4, 4)}
                          </a>
                        </>
                      ) : (
                        <a
                          className="trader-address"
                          href={`https://solscan.io/account/${encodeURIComponent(entry.address)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`${entry.address} · 在 Solscan 查看`}
                        >
                          {shortAddress(entry.address, 4, 4)}
                        </a>
                      )}
                      <CopyButton
                        value={entry.address}
                        label="复制钱包地址"
                        copiedLabel="已复制"
                        compact
                        className="copy-row-button"
                      />
                    </span>
                    <strong className="board-value" title={formatTraderUsd(value)}>
                      {formatTraderUsd(value)}
                    </strong>
                  </div>
                  <div className="board-line board-line-sub">
                    <span className="board-detail">{config.detail(entry)}</span>
                    <span
                      className="board-time"
                      title={`最近交易：${formatDateTime(entry.lastTradeAt)}（北京时间）`}
                    >
                      {formatShortDateTime(entry.lastTradeAt)}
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
    </section>
  );
}

function RangeTabs({
  value,
  onChange,
}: {
  value: LeaderboardRangeKey;
  onChange: (next: LeaderboardRangeKey) => void;
}) {
  return (
    <Tabs value={value} onValueChange={(next) => onChange(next as LeaderboardRangeKey)}>
      <TabsList aria-label="切换统计周期" className="range-tabs-list">
        {LEADERBOARD_RANGES.map((item) => (
          <TabsTrigger
            key={item.key}
            value={item.key}
            className="range-tabs-trigger"
            aria-label={item.label}
            title={item.label}
          >
            {item.shortLabel}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

function LeaderboardSection({
  leaderboard,
  range,
  onRangeChange,
  mock,
  isValidating,
  pending,
  pendingFailed,
  onRetry,
}: {
  leaderboard: Leaderboard | null;
  range: LeaderboardRangeKey;
  onRangeChange: (next: LeaderboardRangeKey) => void;
  mock: boolean;
  isValidating: boolean;
  /** True while the snapshot on screen still belongs to the previous range. */
  pending: boolean;
  /** True when loading the newly selected range failed. */
  pendingFailed: boolean;
  onRetry: () => Promise<void> | void;
}) {
  const [activeBoard, setActiveBoard] = useState<BoardKey>("byVolume");
  const rangeConfig = getLeaderboardRange(range);
  const windowLabel = leaderboard?.windowLabel ?? rangeConfig.label;

  const header = (
    <div className="leaderboard-head">
      <div>
        <span className="eyebrow">链上资金动向 · {windowLabel}</span>
        <div className="leaderboard-title-row">
          <h1 id="leaderboard-title">V2EX 龙虎榜</h1>
          <Badge variant="secondary" className={SOFT_BADGE}>
            {windowLabel}
          </Badge>
        </div>
        <p className="leaderboard-desc">
          {leaderboard
            ? `统计 ${providerLabel(leaderboard.source)} 主池 ${windowLabel}成交，按交易钱包地址聚合；每日北京时间 08:00 统计一次。`
            : `统计主池 ${windowLabel}成交，按交易钱包地址聚合；每日北京时间 08:00 统计一次。`}
        </p>
      </div>
      {leaderboard ? (
        <div className="leaderboard-badges">
          {mock ? (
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
            数据源 {providerLabel(leaderboard.source)}
          </Badge>
        </div>
      ) : null}
    </div>
  );

  const rangeToolbar = (
    <div className="range-toolbar">
      <RangeTabs value={range} onChange={onRangeChange} />
      {leaderboard?.daily && leaderboard.asOf ? (
        <span className="range-hint">
          每日 08:00 统计 · 本次截至 {formatDateTime(leaderboard.asOf)}（北京时间）
        </span>
      ) : null}
    </div>
  );

  if (pending) {
    return (
      <section className="card leaderboard-card" aria-labelledby="leaderboard-title">
        <Badge
          variant="secondary"
          className={`absolute -top-2.5 -right-2.5 z-10 gap-1.5 px-2.5 text-[11px] font-semibold ${
            mock ? "bg-amber-400 text-neutral-900" : "bg-emerald-600 text-white"
          }`}
        >
          <span
            className={`size-1.5 rounded-full ${mock ? "bg-amber-950" : "bg-emerald-200"}`}
            aria-hidden="true"
          />
          {mock ? "Demo" : "Live"}
        </Badge>
        {header}
        {rangeToolbar}
        {pendingFailed ? (
          <div className="leaderboard-unavailable" role="status">
            <AlertTriangleIcon size={20} />
            <div>
              <p>{rangeConfig.label}龙虎榜数据暂不可用</p>
              <p className="leaderboard-unavailable-hint">当前价格不受影响，榜单会自动重试。</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="default"
              className="ml-auto"
              onClick={onRetry}
              disabled={isValidating}
            >
              <RefreshIcon className={isValidating ? "spin" : undefined} />
              {isValidating ? "正在重试…" : "重试"}
            </Button>
          </div>
        ) : (
          <div className="leaderboard-unavailable" role="status" aria-live="polite">
            <RefreshIcon size={20} className="spin" />
            <div>
              <p>正在统计{rangeConfig.label}龙虎榜…</p>
              <p className="leaderboard-unavailable-hint">
                榜单读取每日 08:00 快照，稍等片刻。
              </p>
            </div>
          </div>
        )}
      </section>
    );
  }

  if (!leaderboard) {
    return (
      <section className="card leaderboard-card" aria-labelledby="leaderboard-title">
        <Badge
          variant="secondary"
          className={`absolute -top-2.5 -right-2.5 z-10 gap-1.5 px-2.5 text-[11px] font-semibold ${
            mock ? "bg-amber-400 text-neutral-900" : "bg-emerald-600 text-white"
          }`}
        >
          <span
            className={`size-1.5 rounded-full ${mock ? "bg-amber-950" : "bg-emerald-200"}`}
            aria-hidden="true"
          />
          {mock ? "Demo" : "Live"}
        </Badge>
        {header}
        {rangeToolbar}
        <div className="leaderboard-unavailable" role="status">
          <AlertTriangleIcon size={20} />
          <div>
            <p>龙虎榜数据暂不可用</p>
            <p className="leaderboard-unavailable-hint">当前价格不受影响，榜单会自动重试。</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="default"
            className="ml-auto"
            onClick={onRetry}
            disabled={isValidating}
          >
            <RefreshIcon className={isValidating ? "spin" : undefined} />
            {isValidating ? "正在重试…" : "重试"}
          </Button>
        </div>
      </section>
    );
  }

  const top = leaderboard.byVolume[0] ?? null;
  const netVolumeUsd = leaderboard.totalBuyVolumeUsd - leaderboard.totalSellVolumeUsd;
  const coverage =
    leaderboard.coverageFrom && leaderboard.coverageTo
      ? `${formatDateTime(leaderboard.coverageFrom)} 至 ${formatDateTime(leaderboard.coverageTo)}`
      : "暂无成交";

  return (
    <section className="card leaderboard-card" aria-labelledby="leaderboard-title">
      <Badge
        variant="secondary"
        className={`absolute -top-2.5 -right-2.5 z-10 gap-1.5 px-2.5 text-[11px] font-semibold ${
          mock ? "bg-amber-400 text-neutral-900" : "bg-emerald-600 text-white"
        }`}
      >
        <span
          className={`size-1.5 rounded-full ${mock ? "bg-amber-950" : "bg-emerald-200"}`}
          aria-hidden="true"
        />
        {mock ? "Demo" : "Live"}
      </Badge>

      {header}
      {rangeToolbar}

      <div className="lb-summary">
        <div className="lb-stat">
          <span className="lb-stat-label">
            <CoinsIcon size={14} />
            活跃钱包
          </span>
          <strong className="lb-stat-value">{formatInteger(leaderboard.walletCount)} 个</strong>
          <span className="lb-stat-hint">
            捕获 {formatInteger(leaderboard.tradeCount)} 笔主池交易
          </span>
        </div>

        <div className="lb-stat">
          <span className="lb-stat-label">
            <SwapIcon size={14} />
            总成交额
          </span>
          <strong className="lb-stat-value" title={formatTraderUsd(leaderboard.totalVolumeUsd)}>
            {formatTraderUsd(leaderboard.totalVolumeUsd)}
          </strong>
          <span className="lb-stat-hint">{leaderboard.windowLabel} · 主池成交</span>
        </div>

        <div className="lb-stat">
          <span className="lb-stat-label">
            <ChartIcon size={14} />
            净买入
          </span>
          <strong
            className={`lb-stat-value ${toneClass(netVolumeUsd)}`}
            title={`买入 ${formatTraderUsd(leaderboard.totalBuyVolumeUsd)} · 卖出 ${formatTraderUsd(leaderboard.totalSellVolumeUsd)}`}
          >
            {formatSignedUsd(netVolumeUsd)}
          </strong>
          <span className="lb-stat-hint">
            买 {formatTraderUsd(leaderboard.totalBuyVolumeUsd)} · 卖{" "}
            {formatTraderUsd(leaderboard.totalSellVolumeUsd)}
          </span>
        </div>

        <div className="lb-stat">
          <span className="lb-stat-label">
            <ClockIcon size={14} />
            榜首成交额
          </span>
          <strong className="lb-stat-value" title={top ? formatTraderUsd(top.totalVolumeUsd) : undefined}>
            {top ? formatTraderUsd(top.totalVolumeUsd) : "—"}
          </strong>
          <span className="lb-stat-hint lb-stat-mono">
            {top ? shortAddress(top.address, 4, 4) : "暂无成交"}
          </span>
        </div>
      </div>

      <div className="board-toolbar">
        <Tabs
          value={activeBoard}
          onValueChange={(value) => setActiveBoard(value as BoardKey)}
        >
          <TabsList aria-label="切换榜单" className="board-tabs-list">
            {BOARDS.map((config) => {
              const Icon = config.icon;
              return (
                <TabsTrigger
                  key={config.key}
                  value={config.key}
                  aria-controls={`board-${config.key}`}
                  className="board-tabs-trigger"
                >
                  <Icon size={16} />
                  {config.tabLabel}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>
      </div>

      <div className="board-grid">
        {BOARDS.map((config) => (
          <BoardCard
            key={config.key}
            config={config}
            entries={leaderboard[config.key]}
            active={config.key === activeBoard}
            windowLabel={leaderboard.windowLabel}
          />
        ))}
      </div>

      <div className="leaderboard-foot">
        <p>
          覆盖时段：{coverage}（北京时间）· 逐笔成交 {formatInteger(leaderboard.tradeCount)} 笔 ·
          钱包 {formatInteger(leaderboard.walletCount)} 个
          {leaderboard.daily && leaderboard.asOf
            ? ` · 每日 08:00 统计，截至 ${formatDateTime(leaderboard.asOf)}`
            : ""}
        </p>
        <p>
          {leaderboard.daily
            ? `同一实体可能使用多个钱包；${leaderboard.windowLabel}榜单每日北京时间 08:00 统计一次${
                leaderboard.complete === false
                  ? "，链上成交历史仍在累积，数据尚不完整"
                  : ""
              }。`
            : `同一实体可能使用多个钱包；${leaderboard.windowLabel}榜单每日北京时间 08:00 统计一次。`}
        </p>
      </div>
    </section>
  );
}

function HoldersSection({
  holders,
  mock,
  isValidating,
  onRetry,
}: {
  holders: HolderLeaderboard | null;
  mock: boolean;
  isValidating: boolean;
  onRetry: () => Promise<void> | void;
}) {
  const maxAmount =
    holders?.entries.reduce((max, entry) => Math.max(max, entry.tokenAmount), 0) ?? 0;

  return (
    <section className="card leaderboard-card holder-card" aria-labelledby="holders-title">
      {holders ? (
        <Badge
          variant="secondary"
          className={`absolute -top-2.5 -right-2.5 z-10 gap-1.5 px-2.5 text-[11px] font-semibold ${
            mock ? "bg-amber-400 text-neutral-900" : "bg-emerald-600 text-white"
          }`}
        >
          <span
            className={`size-1.5 rounded-full ${mock ? "bg-amber-950" : "bg-emerald-200"}`}
            aria-hidden="true"
          />
          {mock ? "Demo" : "Live"}
        </Badge>
      ) : null}

      <div className="leaderboard-head">
        <div>
          <span className="eyebrow">V2EX 绑定钱包 · $V2EX 持仓</span>
          <div className="leaderboard-title-row">
            <h2 id="holders-title">V2EX 持有龙虎榜</h2>
            <Badge variant="secondary" className={SOFT_BADGE}>
              TOP 10
            </Badge>
          </div>
          <p className="leaderboard-desc">
            仅统计已在 V2EX 绑定 Solana 钱包的地址，按 $V2EX 持有数量取前 10 名；每日北京时间
            08:00 统计一次，持有金额按当前 $V2EX 价格折算为 USD。
          </p>
        </div>
        {holders ? (
          <div className="leaderboard-badges">
            {mock ? (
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
            onClick={onRetry}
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
              <strong className="lb-stat-value">{formatInteger(holders.boundWalletCount)} 个</strong>
              <span className="lb-stat-hint">V2EX 已绑定 Solana 钱包</span>
            </div>

            <div className="lb-stat">
              <span className="lb-stat-label">
                <ChartIcon size={14} />
                持仓钱包
              </span>
              <strong className="lb-stat-value">{formatInteger(holders.holderCount)} 个</strong>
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
                <h3>持有 TOP 10</h3>
                <p>按 $V2EX 持有数量排序（仅 V2EX 绑定钱包 · 每日 08:00 快照）</p>
              </div>
            </header>

            {holders.entries.length === 0 ? (
              <p className="board-empty">
                暂无可展示的绑定钱包持仓，下一轮每日 08:00 快照统计后会出现在这里。
              </p>
            ) : (
              <ol className="board-list">
                {holders.entries.map((entry) => {
                  const width =
                    maxAmount > 0 ? Math.max(2, (entry.tokenAmount / maxAmount) * 100) : 0;
                  return (
                    <li className="board-row" key={entry.address}>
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
                            持有 {formatTokenBalance(entry.tokenAmount)} $V2EX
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
        </>
      )}
    </section>
  );
}

export function MarketDashboard({
  initialSnapshot,
  initialError = null,
}: {
  initialSnapshot: MarketSnapshot | null;
  initialError?: string | null;
}) {
  const [range, setRange] = useState<LeaderboardRangeKey>(
    initialSnapshot?.meta.leaderboardRange ?? "24h",
  );
  const { data, error, isValidating, mutate } = useSWR<MarketSnapshot, ApiRequestError>(
    range === "24h" ? "/api/market" : `/api/market?range=${range}`,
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
  const token = snapshot?.token ?? null;
  const solana = snapshot?.solana ?? null;
  // While a new range is loading, SWR keeps the previous snapshot; don't show
  // the old window's board under the newly selected range.
  const rangePending = Boolean(snapshot && snapshot.meta.leaderboardRange !== range);
  const leaderboard = snapshot && !rangePending ? snapshot.leaderboard : null;
  const showRefreshError = Boolean(error && snapshot);

  const links = token
    ? {
        tokenSolscan: `https://solscan.io/token/${encodeURIComponent(token.mint)}`,
        poolSolscan: `https://solscan.io/account/${encodeURIComponent(token.primaryPool.address)}`,
        gecko: `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(token.primaryPool.address)}`,
      }
    : null;

  return (
    <TooltipProvider delayDuration={250}>
      <div className="app-shell" id="top">
        <Topbar
          solana={solana}
          updatedAt={snapshot?.meta.generatedAt ?? null}
          isValidating={isValidating}
          failed={!snapshot && Boolean(errorMessage)}
          onRefresh={handleRefresh}
        />

        <main className="page">
          {!snapshot ? (
            errorMessage ? (
              <ErrorState
                message={errorMessage}
                isValidating={isValidating}
                onRetry={handleRefresh}
              />
            ) : (
              <LoadingState />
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

              {token ? (
                <section className="price-strip" aria-label="当前价格">
                  <Card className="price-card">
                    <div className="price-card-head">
                      <TokenAvatar src={token.imageUrl} symbol={token.symbol} size={40} />
                      <div className="price-card-title">
                        <span className="price-card-name">
                          {token.name}
                          <span className="ticker-pill">${token.symbol}</span>
                        </span>
                        <span className="price-card-sub">
                          Solana · {token.primaryPool.dex} · {token.primaryPool.pairLabel}
                        </span>
                      </div>
                      <Badge
                        variant="secondary"
                        className={`${SOFT_BADGE} hidden sm:inline-flex`}
                      >
                        当前价格
                      </Badge>
                    </div>
                    <div className="price-card-body">
                      <div className="price-card-value">{formatPriceUsd(token.priceUsd)}</div>
                      <div className="price-card-meta">
                        <span>≈ {formatSolPrice(token.priceSol)} SOL</span>
                        <span aria-hidden="true">·</span>
                        <span>来源 {providerLabel(snapshot.meta.sources.overview)}</span>
                      </div>
                      <PriceStats
                        change24hPct={token.change24hPct}
                        marketCapUsd={token.marketCapUsd ?? token.fdvUsd}
                      />
                    </div>
                  </Card>

                  <Card className="price-card">
                    <div className="price-card-head">
                      <SolanaMark size={40} />
                      <div className="price-card-title">
                        <span className="price-card-name">
                          Solana
                          <span className="ticker-pill">SOL</span>
                        </span>
                        <span className="price-card-sub">SOL / USD 现货价格</span>
                      </div>
                      <Badge
                        variant="secondary"
                        className={`${SOFT_BADGE} hidden sm:inline-flex`}
                      >
                        当前价格
                      </Badge>
                    </div>
                    <div className="price-card-body">
                      {solana ? (
                        <>
                          <div className="price-card-value">{formatPriceUsd(solana.priceUsd)}</div>
                          <div className="price-card-meta">
                            <span>来源 {providerLabel(solana.source)}</span>
                            {snapshot.meta.sources.solanaStats &&
                            snapshot.meta.sources.solanaStats !== solana.source ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  24h/市值 {providerLabel(snapshot.meta.sources.solanaStats)}
                                </span>
                              </>
                            ) : null}
                          </div>
                          <PriceStats
                            change24hPct={solana.change24hPct}
                            marketCapUsd={solana.marketCapUsd}
                          />
                        </>
                      ) : (
                        <div className="price-card-unavailable">
                          <AlertTriangleIcon size={16} />
                          <span>SOL 价格暂不可用</span>
                        </div>
                      )}
                    </div>
                  </Card>
                </section>
              ) : null}

              <LeaderboardSection
                leaderboard={leaderboard}
                range={range}
                onRangeChange={setRange}
                mock={snapshot.meta.mock}
                isValidating={isValidating}
                pending={rangePending}
                pendingFailed={rangePending && Boolean(error)}
                onRetry={handleRefresh}
              />

              <HoldersSection
                holders={snapshot.holders ?? null}
                mock={snapshot.meta.mock}
                isValidating={isValidating}
                onRetry={handleRefresh}
              />

              {token && links ? (
                <div className="info-grid">
                  <section className="card info-card" aria-labelledby="method-title">
                    <div className="section-head">
                      <div>
                        <span className="eyebrow">统计口径</span>
                        <h2 id="method-title">龙虎榜说明</h2>
                      </div>
                      <Badge variant="secondary" className={SOFT_BADGE}>
                        {leaderboard?.windowLabel ?? getLeaderboardRange(range).label}
                      </Badge>
                    </div>

                    <dl className="detail-list">
                      <div>
                        <dt>数据来源</dt>
                        <dd>
                          {leaderboard?.source === "solana-rpc"
                            ? `Solana 公共 RPC · ${token.primaryPool.dex} 主池链上逐笔成交（每日 08:00 快照）`
                            : leaderboard?.source === "mock"
                              ? `演示数据 · ${token.primaryPool.dex} 主池逐笔成交`
                              : "暂不可用"}
                        </dd>
                      </div>
                      <div>
                        <dt>钱包识别</dt>
                        <dd>
                          {leaderboard?.source === "mock"
                            ? "演示数据"
                            : "成交交易的签名钱包（fee payer）地址"}
                        </dd>
                      </div>
                      <div>
                        <dt>交易量榜</dt>
                        <dd>买入额 + 卖出额，取前 10</dd>
                      </div>
                      <div>
                        <dt>买入榜</dt>
                        <dd>买入额，取前 10</dd>
                      </div>
                      <div>
                        <dt>卖出榜</dt>
                        <dd>卖出额，取前 10</dd>
                      </div>
                      <div>
                        <dt>持有榜</dt>
                        <dd>
                          仅统计已在 V2EX 绑定 Solana 钱包的地址，按 $V2EX 持有数量取前 10；每日北京时间 08:00 统计一次，持有金额按当前价格折算
                        </dd>
                      </div>
                      <div>
                        <dt>统计窗口</dt>
                        <dd>
                          {leaderboard?.daily
                            ? `${leaderboard.windowLabel}（每日北京时间 08:00 统计一次${
                                leaderboard.asOf ? `，截至 ${formatDateTime(leaderboard.asOf)}` : ""
                              }）`
                            : `${getLeaderboardRange(range).label}（每日北京时间 08:00 统计一次）`}
                        </dd>
                      </div>
                      <div>
                        <dt>主池地址</dt>
                        <dd>
                          <a
                            className="mono-link"
                            href={links.poolSolscan}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {shortAddress(token.primaryPool.address, 6, 6)}
                            <ExternalLinkIcon size={13} />
                          </a>
                        </dd>
                      </div>
                    </dl>

                    <div className="link-row">
                      <Button asChild variant="secondary" size="sm">
                        <a href={links.tokenSolscan} target="_blank" rel="noopener noreferrer">
                          Solscan
                          <ExternalLinkIcon size={13} />
                        </a>
                      </Button>
                      <Button asChild variant="secondary" size="sm">
                        <a href={links.gecko} target="_blank" rel="noopener noreferrer">
                          GeckoTerminal
                          <ExternalLinkIcon size={13} />
                        </a>
                      </Button>
                    </div>
                  </section>

                  <section className="card info-card contract-card" aria-labelledby="contract-title">
                    <div className="section-head">
                      <div>
                        <span className="eyebrow">合约信息</span>
                        <h2 id="contract-title">合约与风险提示</h2>
                      </div>
                      <Badge variant="secondary" className={SOFT_BADGE}>
                        SPL Token
                      </Badge>
                    </div>

                    <div className="contract-box">
                      <span className="contract-label">V2EX 合约地址（Solana）</span>
                      <div className="contract-value-row">
                        <code className="contract-address">{token.mint}</code>
                        <CopyButton
                          value={token.mint}
                          className="shrink-0 text-[var(--text-secondary)] hover:text-[var(--text)]"
                        />
                      </div>
                    </div>

                    <ul className="risk-list">
                      <li>
                        <ShieldIcon size={16} />
                        <span>
                          请务必通过上方合约地址核对代币；链上存在同名代币，仅凭名称或代码可能买到仿盘。
                        </span>
                      </li>
                      <li>
                        <AlertTriangleIcon size={16} />
                        <span>
                          龙虎榜由链上成交地址聚合而来，同一实体可能使用多个钱包；榜单仅反映主池
                          {leaderboard?.windowLabel ?? getLeaderboardRange(range).label}
                          成交，不代表全部链上交易。
                        </span>
                      </li>
                      <li>
                        <InfoIcon size={16} />
                        <span>
                          本页面为非官方数据看板，数据来自第三方公共 API，仅供参考，不构成投资建议。
                        </span>
                      </li>
                    </ul>
                  </section>
                </div>
              ) : null}
            </>
          )}

          <PageFooter snapshot={snapshot} />
        </main>
      </div>
    </TooltipProvider>
  );
}
