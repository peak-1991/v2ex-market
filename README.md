# V2EX 龙虎榜 · Solana 链上交易钱包排行

非官方的 **$V2EX** 链上数据看板：页面以 **龙虎榜** 为主，按交易钱包聚合主池成交，分别给出 **交易量最多、买入最多、卖出最多** 的前 10 名；支持 **近 24 小时 / 近 7 天 / 近 1 个月** 三个统计区间（全部为每天北京时间 08:00 统计一次的 D1 快照，接口请求只读 D1，不在请求内调用 Solana RPC）；另有 **V2EX 持有龙虎榜**，首页展示持有 $V2EX 且已在 V2EX 绑定 Solana 钱包的前 10 名，点击可跳转详情页 `/holders` 查看前 100 名，展示用户名、钱包地址、持有个数与按当前价格折算的持有金额（同样是每天北京时间 08:00 统计一次的 D1 快照，余额由后台 Cron 定时刷新进 D1）；顶部展示 $V2EX 与 SOL 的当前价格、近 24 小时涨跌幅和当前市值，不包含行情图。使用 Next.js 构建，可直接部署到 **Cloudflare Workers**。

> 行情与链上数据全部来自免费公共 API：龙虎榜主池成交由 **Cloudflare Workers 定时任务（Cron Trigger，每 5 分钟一轮）** 通过 **Solana 公共 RPC** 读取链上 PumpSwap 交易并增量缓存到 Cloudflare D1；每轮只请求 1 次签名列表与最多 25 笔新交易，并把这批新增成交按 UTC 日期累计进钱包日聚合表，三个区间再由日聚合按天累加，在每天北京时间 08:00 结算为快照，不依赖有人访问。同一 Cron 还会限量刷新 V2EX 已绑定钱包的 $V2EX 余额，并在每天 08:00 结算持有龙虎榜快照。价格与指标主源为 Jupiter（$V2EX 概览、SOL 现价 / 24h 涨跌 / 市值），仅当 Jupiter 不可用时才回退 Kraken、Coinbase、CoinPaprika（$V2EX 概览再兜底 GeckoTerminal）。所有上游请求都带 TTL 缓存 + stale-on-error 与 429/5xx 冷却，避免重试风暴。为在龙虎榜展示 V2EX 用户名，同一 Cron 与访问请求附带触发会共用 D1 冷却，以极低频率（默认至少间隔 3 分钟、每批最多 3 个主页）访问 V2EX API 2.0 与用户主页，识别绑定了 Solana 钱包的用户并把映射存入 Cloudflare D1。页面仅供信息参考，不构成投资建议。

## 功能

- **三榜龙虎榜（页面主体）**：
  - **交易量 TOP 10**：按 `买入额 + 卖出额` 排序。
  - **买入 TOP 10**：按买入额排序（只列有买入的钱包）。
  - **卖出 TOP 10**：按卖出额排序（只列有卖出的钱包）。
  - **日期区间切换**：`24 小时` / `7 天` / `1 个月` 三个标签。三个区间**统一每天北京时间 08:00 统计一次**（D1 按天累计的日聚合快照，读取时按当前 SOL 价格折算 USD），不做请求内实时链上同步；切换时短暂显示「正在统计…」，历史累积不足整个窗口时提示数据尚不完整。
  - **PC 与 H5 分开布局**：PC（≥1200px）三榜并排同屏展示，不再使用拉宽的单列；手机 / 平板（<1200px）用分段标签（shadcn `Tabs`）在三个榜单间切换，一次聚焦一个榜单。每行展示钱包地址（可复制、可跳转 Solscan；若该地址匹配到已绑定钱包的 V2EX 用户，则优先显示用户名并可跳转 V2EX 主页）、主指标、买卖明细 / 净额、交易笔数、最近成交时间，以及相对榜首的占比条。
- **榜单总览**：活跃钱包数、捕获交易笔数、总成交额、净买入额、榜首成交额、数据覆盖时段。
- **V2EX 持有龙虎榜**：只统计在 V2EX 已绑定 Solana 钱包的地址（D1 `v2ex_bound_wallets`），按 $V2EX 持有数量排序，每日 08:00 快照最多保留前 100 名；首页展示前 10 名并可通过标题 / 「查看前 100 名」链接跳转详情页 `/holders` 查看完整前 100 名（展示 V2EX 用户名（可跳转 V2EX 主页）、钱包地址（可复制 / Solscan）、持有个数（$V2EX）、占比、按当前 $V2EX 价格折算的持有金额（USD，含 ≈ SOL 换算），并给出已绑定钱包数、持仓钱包数与绑定钱包合计持仓）；与其他龙虎榜一样**每天北京时间 08:00 统计一次快照**（`market_holder_snapshots`，当天复用，金额随当前价格折算），余额由 Workers Cron 通过 Solana RPC `getAccountInfo` 读取本地派生的 Associated Token Account 定额轮转刷新进 `v2ex_wallet_holdings`，请求只读 D1。
- **当前价格**：$V2EX/USD（含 ≈ SOL 换算）与 SOL/USD，同时展示两者的 **近 24 小时涨跌幅**（涨绿跌橙）与 **当前市值**（紧凑格式，悬浮可看完整数值）；仅展示价格与指标，不画 K 线。
- **龙虎榜说明与合约信息**：统计口径、数据来源、主池地址，跳转 Solscan / GeckoTerminal；完整合约地址一键复制与风险提示。
- **健壮的数据管线**：龙虎榜由 Solana 公共 RPC（`getSignaturesForAddress` + `getTransaction`）逐笔解析主池成交，按签名增量同步并缓存到 D1，绕开 GeckoTerminal `/trades` 的低频 429 限流；**链上同步、每日快照结算（含持有龙虎榜）、绑定钱包 $V2EX 余额刷新与 V2EX 慢速爬取由 Cloudflare Workers Cron Trigger 每 5 分钟定时执行（`wrangler.jsonc` 的 `triggers.crons` + `src/worker.ts`），不依赖访问量**；新增成交只重算所属 UTC 日的钱包聚合（`market_leaderboard_daily_stats`），不会一次性拉取或汇总整个窗口的原始成交，接口请求只读 D1 每日快照；价格类数据保持服务端内存缓存（45 秒 / 5 分钟）+ 30 分钟 stale-on-error + 并发去重；上游 429 按 `Retry-After` 进入 isolate 内冷却（5xx 短冷却），Solana RPC 按节点冷却并跳过限流节点，避免失败后反复重试；上游故障按模块独立降级并在页面提示，D1 不可用时龙虎榜返回不可用提示，价格不变。
- **体验细节**：每 30 秒自动刷新、手动刷新、深色 / 浅色主题（默认深色，首屏无闪烁）、PC 与 H5 响应式布局、键盘可达的标签切换与复制。
- **V2EX 绑定钱包识别（慢速爬取 + D1）**：通过 V2EX API 2.0 话题列表发现用户，再以很低的频率检查用户主页是否绑定了 Solana 钱包；映射存入 D1，龙虎榜钱包地址匹配时展示 V2EX 用户名。详见下文「[V2EX 绑定钱包慢速爬取](#v2ex-绑定钱包慢速爬取d1)」。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | Next.js 16.5（App Router、React 19、TypeScript） |
| 样式 | Tailwind CSS v4（`@tailwindcss/postcss`）+ 项目自有 CSS 设计变量（深 / 浅主题） |
| UI | [shadcn/ui](https://ui.shadcn.com/)（`Button` / `Badge` / `Card` / `Tabs` / `Tooltip`，位于 `src/components/ui/`） |
| 数据获取 | 服务端 Route Handler + SWR 客户端轮询 |
| 测试 | Vitest（解析器、龙虎榜聚合、降级、缓存、格式化、演示数据、绑定钱包解析与爬取器） |
| 数据存储 | Cloudflare D1（`v2ex-market-db`，绑定 `DB`）：龙虎榜链上成交原始缓存（保留 31 天）、按 UTC 日的钱包成交聚合（保留 31 天）、每日 08:00 快照（24h / 7d / 30d）、V2EX 绑定钱包映射与慢速爬取队列、绑定钱包 $V2EX 余额缓存（`v2ex_wallet_holdings`）与持有龙虎榜每日 08:00 快照（`market_holder_snapshots`） |
| 部署 | `@opennextjs/cloudflare` + Wrangler（Cloudflare Workers + D1） |

运行环境：Node.js ≥ 20.9。

### 界面与响应式（PC / H5）

- **shadcn/ui 组件**：顶栏主题切换 / 刷新按钮与主操作、行内复制、说明区外链按钮使用 shadcn `Button`（顶栏图标按钮带 `Tooltip` 悬浮提示），价格卡片使用 `Card`，榜单切换使用 `Tabs`，状态胶囊与 `Live` / `Demo` 角标使用 `Badge`；`dark:` 变体已映射到 `html[data-theme="dark"]`，跟随站内主题切换。界面不依赖 WebGL 逐帧渲染，避免 canvas 合成带来的卡顿。
- **自适应窗口（流体布局）**：普通窗口下页面与顶栏保持 100% 流体铺满，左右留白、卡片内边距与模块间距用 `clamp()` 随窗口连续变化，标题与数字字号随窗口平滑缩放；超宽屏（超过 1720px）时内容与顶栏一起在 1720px 上限内居中，避免无意义地拉宽。PC 布局（≥1200px）把三个榜单改为三列并排，并隐藏只适合 H5 的标签切换条；<1200px 仍由 `Tabs` 一次展示一个榜单。价格卡片用 `auto-fit` 网格，放得下两张时并排、放不下自动变一列；卡片宽度足够时通过容器查询（`@container`）自动切换为左侧代币信息、右侧价格与来源的横排；说明卡片网格也按可用宽度自动分列。
- **小屏补充**：≤ 860px 总览变两列，≤ 560px 收紧行内排版并允许指标说明换行，≤ 360px 榜单明细自动换行不截断；支持 `viewport-fit=cover` 与安全区内边距，适配刘海屏与手势条。

## 快速开始

```bash
npm install

# 实时数据模式（需要能访问外部行情 API）
npm run dev

# 本地演示模式：使用内置的确定性演示数据，不请求任何外部 API
npm run dev:mock
```

打开 http://localhost:3000 。演示模式下页面顶部会显示「演示数据」标识与提示条。

### 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动开发服务器（实时数据） |
| `npm run dev:mock` | 启动开发服务器（演示数据，仅非生产环境生效） |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm test` | 运行单元测试（Vitest） |
| `npm run build` / `npm start` | 常规 Next.js 生产构建 / 启动 |
| `npm run cf:build` | 使用 OpenNext 构建 Cloudflare Workers 产物（`.open-next/`） |
| `npm run cf:preview` | 构建并在本地 Workers 运行时（workerd）预览 |
| `npm run cf:deploy` | 构建并部署到 Cloudflare Workers |

## 环境变量

复制 `.env.example` 为 `.env.local` 后按需填写；全部为**可选**，服务端使用，不会暴露到浏览器。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `V2EX_MINT` | `9raUVuzeWUk53co63M4WXLWPWE4Xc6Lpn7RS9dnkpump` | V2EX 合约地址（一般无需修改） |
| `V2EX_POOL_ADDRESS` | `CtxHhwboVTtRf1kC4Zwfz8Zf8bNW78N2uuR3oZX5VFKb` | 主交易池地址（PumpSwap V2EX/SOL，一般无需修改） |
| `MARKET_DATA_MODE` | 空 | 设为 `mock` 时返回演示数据；**仅当 `NODE_ENV !== "production"` 时生效**，生产构建会忽略 |
| `V2EX_API_TOKEN` | 空 | V2EX API 2.0 Personal Access Token：仅用于调用 API 2.0 发现待检查的用户名（600 次/小时/IP）；可带或不带 `Bearer ` 前缀（爬取器会自动去掉）；生产环境用 `npx wrangler secret put V2EX_API_TOKEN`，不要写进仓库 |
| `V2EX_CRAWL_SECRET` | 空 | 手动触发 `POST /api/v2ex-wallets/crawl` 的密钥（`Authorization: Bearer <secret>` 或 `X-Crawl-Secret`）；生产环境用 `wrangler secret put`，未配置时线上禁用该接口 |
| `V2EX_CRAWL_INTERVAL_SECONDS` | `180` | 两次爬取批次的最小间隔秒数（30–3600） |
| `V2EX_CRAWL_BATCH_SIZE` | `3` | 每批检查的成员主页数（1–10） |
| `V2EX_CRAWL_DELAY_MS` | `1500` | 同一批内成员主页请求之间的间隔毫秒数（500–10000） |
| `V2EX_RECHECK_UNBOUND_DAYS` | `7` | 已检查为未绑定的用户多少天后重新入队复查，以发现后来新增的绑定（1–365，`0` 关闭） |
| `V2EX_RECHECK_BOUND_DAYS` | `14` | 已绑定用户多少天后重新入队复查，以发现换绑或解绑（1–365，`0` 关闭） |
| `V2EX_API_BASE` / `V2EX_MEMBER_BASE` | `https://edge.v2ex.com/api/v2` / `https://edge.v2ex.com` | 可选：覆盖 V2EX API 2.0 与成员主页地址（一般无需修改） |
| `SOLANA_RPC_URLS` | `https://api.zan.top/solana-mainnet,https://solana-rpc.publicnode.com,https://api.mainnet-beta.solana.com` | 可选：龙虎榜后台链上同步使用的 Solana JSON-RPC 节点，逗号分隔，按顺序故障转移；可替换为自己的免费节点（如 Helius 免费 Key） |
| `SOLANA_RPC_BATCH_SIZE` | `25` | 可选：每次后台链上同步最多拉取多少笔交易详情（1–40）；同步由 Workers Cron 每 5 分钟触发一轮，首次部署回填近 24 小时成交会分摊到多轮 |
| `SOLANA_HOLDER_BATCH_SIZE` | `10` | 可选：每轮 Workers Cron 最多刷新多少个 V2EX 绑定钱包的 $V2EX 余额（1–30，默认 10，按最久未检查轮转）；每个钱包 1 次 `getAccountInfo`（读取本地派生的 Associated Token Account） |

> 本地运行 `npm run dev` 时，`next.config.ts` 通过 `initOpenNextCloudflareForDev()` 把 `wrangler.jsonc` 里的 D1 绑定 `DB` 接入 `next dev`（数据保存在 `.wrangler/state/v3`，与 `wrangler d1 ... --local` 共用）。首次使用先执行 `npx wrangler d1 migrations apply DB --local`（含 `0003_market_pool_trade_scans.sql` 成交缓存、`0004_market_leaderboard_snapshots.sql` 每日快照、`0005_market_leaderboard_daily_stats.sql` 每日钱包聚合、`0006_v2ex_wallet_holdings.sql` 绑定钱包余额缓存与持有龙虎榜每日快照）；未应用时龙虎榜 / 持有龙虎榜返回不可用提示（`leaderboard: null` / `holders: null`），价格不受影响。`MARKET_DATA_MODE=mock` 时不会触发任何 V2EX 爬取或链上同步；Cron Trigger 仅部署到 Cloudflare Workers 后运行，本地 `next dev` 不会自动触发定时任务。

## 数据来源与降级策略

| 数据 | 主源 | 兜底 | 再失败时 |
| --- | --- | --- | --- |
| $V2EX 当前价格、24h 涨跌与市值 | **Jupiter Tokens v2** `/tokens/v2/search?query={mint}`（`usdPrice`、`stats24h.priceChange`、`mcap` / `fdv`、`liquidity`、`stats24h` 成交统计、`icon`） | GeckoTerminal 主池 + token 元数据 | 返回 503，页面显示错误态并自动重试 |
| SOL 当前价格 | **Jupiter Tokens v2** `/tokens/v2/search?query={SOL_MINT}`（`usdPrice`，与 24h 涨跌、市值同一次请求，缓存 45 秒） | Kraken Ticker `SOLUSD` → Coinbase Ticker `SOL-USD` | SOL 价格卡片提示暂不可用，不影响 $V2EX 价格与龙虎榜 |
| SOL 24h 涨跌与市值 | **Jupiter Tokens v2** `/tokens/v2/search?query={SOL_MINT}`（`stats24h.priceChange` / `mcap`，与 SOL 现价同一次请求，缓存 45 秒） | 仅 Jupiter 不可用时：CoinPaprika `/v1/tickers/sol-solana` → 过期缓存兜底（30 分钟内） | 仅这两项显示 `—` 并在 `meta.warnings` 提示，不影响 SOL 现价（兜底可用时）、$V2EX 与龙虎榜 |
| 龙虎榜 | **Workers Cron 定时同步 + Solana 公共 RPC**：每 5 分钟 `getSignaturesForAddress(pool)` 列出主池最近 24h 交易签名，`getTransaction` 解析池子 V2EX / WSOL 金库余额变化，按签名增量写入 D1（`market_pool_trade_scans`），并只重算受影响 UTC 日的钱包聚合（`market_leaderboard_daily_stats`）；**三个区间**都读取 D1 每日 08:00 快照（`market_leaderboard_snapshots`），请求路径不调用 RPC、不触发同步 | 当日已保存的 D1 快照（当天后续请求复用）；无历史 / 缺 SOL 价格时 `leaderboard: null` 并附 warning | `leaderboard: null`，龙虎榜区域提示暂不可用并可重试，价格不受影响 |
| 龙虎榜日期区间 | **近 24 小时 / 近 7 天 / 近 1 个月**：统一每天北京时间 **08:00**（= 00:00 UTC）按 UTC 日聚合累计结果结算一次快照，当天复用；Cron 同时会在 08:00 边界主动结算 | 未绑定 D1 / D1 读取失败 / 缺 SOL 价格时 `leaderboard: null` 并在 `meta.warnings` 说明 | 提示不可用并可重试，价格与其余区间不受影响 |
| V2EX 持有龙虎榜 | **D1 持有快照**（`market_holder_snapshots`）+ 余额缓存（`v2ex_wallet_holdings`）：Workers Cron 每轮通过 Solana RPC `getAccountInfo`（读取本地派生的 ATA，`encoding: "jsonParsed"`、`commitment: "finalized"`）刷新至多 `SOLANA_HOLDER_BATCH_SIZE`（默认 10）个最久未检查的已绑定钱包余额；每天北京时间 08:00（= 00:00 UTC）将绑定钱包按 $V2EX 持有数量取前 100 冻结为快照（只存 token 数量，与价格无关；首页展示前 10，详情页 `/holders` 展示前 100），当天复用；请求只读 D1（isolate 内存缓存 5 分钟），按当前 $V2EX 价格折算 USD / SOL，不调用 RPC | 刷新失败保留上一次成功获取的余额；当日已保存快照当天复用；尚未成功同步过余额的钱包不显示在榜单 | 未绑定 D1 / D1 读取失败 → `holders: null` + warning，页面显示不可用并可重试，价格与交易龙虎榜不受影响 |

- 常规刷新一次快照的外部请求：只有 Jupiter 2 次（代币概览与 SOL 行情各 45 秒缓存，SOL 现价、24h 涨跌与市值由同一次 SOL 查询返回）；Jupiter 不可用时才额外请求 Kraken / Coinbase（SOL 现价）与 CoinPaprika（SOL 统计，5 分钟缓存）。**龙虎榜请求不发起任何外部请求，也不触发链上同步**：交易龙虎榜只读 D1 每日快照（isolate 内存再缓存 5 分钟），持有龙虎榜也只读 D1 每日 08:00 快照（isolate 内存再缓存 5 分钟）。链上同步、快照结算、持有余额刷新与 V2EX 慢速爬取由 Workers Cron 每 5 分钟执行一轮：每轮链上同步为 1 次 `getSignaturesForAddress` + 0–`SOLANA_RPC_BATCH_SIZE`（默认 25，通常 0–2）次新交易 `getTransaction`，持有余额刷新为最多 `SOLANA_HOLDER_BATCH_SIZE`（默认 10，并发 3）次 `getAccountInfo`，首次部署回填 24h 成交时分摊到后续多轮，避免一次性大量请求触发 429。
- **避免 429**：`fetchJson` 收到 429 后按 `Retry-After`（缺省 30 秒）冷却该 provider，5xx 缩短为 10 秒（上限 15 分钟），冷却期内直接报错让调用方走 stale 缓存 / 兜底源，不再打上游；Solana RPC 按 URL 冷却（429 缺省 30 秒 / 5xx 10 秒 / 上限 10 分钟），当次请求内继续故障转移，后续请求跳过冷却中的节点，全部节点冷却时本轮后台同步直接失败（写入日志，不影响接口响应）。限流调研与预算见 [`docs/api-research.md`](docs/api-research.md) 第 10 节。
- 龙虎榜口径：一笔成功交易中，主池拥有的 V2EX 金库余额减少、WSOL 金库余额增加 → 买入；反之 → 卖出。钱包取交易签名者（fee payer），与 GeckoTerminal 的 `tx_from_address` 口径一致；USD 成交额 = 池子 WSOL 变动量 × 当前 SOL/USD（同一系数不改变排序，绝对值为近似值）。手续费提取、流动性存取、失败交易会记为非成交并跳过，不会重复请求。
- 三个榜单各取前 10，买入榜 / 卖出榜会跳过对应方向为 0 的钱包。
- 主池 24 小时内签名超过单次上限 1000 条时，后台同步只处理最新的 1000 条；极端爆发时段可能漏掉更早的交易。
- 所有降级、缓存兜底与完整性提示都会写入响应的 `meta.warnings`，并在页面顶部提示。
- 完整的 API 调研、限流实测（含 GeckoTerminal 429 实测与备选源评估）、字段口径与风险说明见 [`docs/api-research.md`](docs/api-research.md)。

### 龙虎榜链上成交后台同步（D1 + Workers Cron）

链上同步不依赖访问，也不阻塞接口：部署到 Cloudflare Workers 后，`src/worker.ts` 自定义入口导出 `scheduled` 处理器，`wrangler.jsonc` 的 `triggers.crons: ["*/5 * * * *"]` 每 5 分钟触发一轮 `runScheduledMarketJob`（`src/lib/market/scheduled.ts` → `src/lib/market/chain-sync.ts` → `src/lib/market/chain-leaderboard.ts`）。接口与 SSR 只读 D1，不调用 Solana RPC：

1. 调用 `getSignaturesForAddress(主池地址, { limit: 1000 })` 列出主池近期签名，按 `blockTime` 过滤到近 24 小时，与 D1 中已扫描的签名比对，只处理新增部分（失败交易 / 无区块时间的签名也按规则跳过）。
2. 对最新的至多 `SOLANA_RPC_BATCH_SIZE`（默认 25）个新签名调用 `getTransaction`（`encoding: "json"`、`maxSupportedTransactionVersion: 1`、`commitment: "finalized"`，并发 4），解析交易前后余额中**由主池拥有的** V2EX / WSOL 代币账户变化；RPC 尚未索引到交易的签名不落库，下次重试。
3. 结果批量写入 `market_pool_trade_scans`（每 10 行一条 `INSERT OR IGNORE`，远低于 D1 100 个绑定参数上限），然后**只重算这批成交涉及的 UTC 日**（通常 1 天）的 `market_leaderboard_daily_stats` 钱包聚合（幂等 `DELETE` + `INSERT ... SELECT`）。每轮同步开始时会清理过时数据：非成交标记 `24 小时 + 1 小时` 前、原始成交与每日聚合 `31 天` 前、快照表中不在 `24h / 7d / 30d` 的旧区间行；未完成部分在后续 cron 同步中继续回填。
4. 同步失败只写日志并返回 `null`（RPC 节点进入冷却），不影响接口响应、快照结算或其他 cron 步骤；下一轮 5 分钟后重试。

### 龙虎榜日期区间与每日 08:00 快照

免费公共 RPC 不能每请求实时拉取（容易 429），也拿不到可回填的长历史（`publicnode` 只保留约 1.2 天签名；`mainnet-beta` 虽能翻到数月前，但逐笔 `getTransaction` 需数千次请求，不现实）。因此**三个区间统一不做实时同步**：用 D1 里后台同步累积的按天钱包聚合，每天北京时间 08:00 结算一次快照，请求只读 D1：

- **区间**：`24h` 近 24 小时、`7d` 近 7 天、`30d` 近 1 个月；三个区间都是每日快照（`daily: true`）。半年 / 一年区间已移除，超出 30 天的原始成交与日聚合由 cron 清理，旧快照由迁移 `0005` 删除。
- **按天累计（不一次性请求 / 汇总全部数据）**：`market_leaderboard_daily_stats` 以 `(pool_address, day_start, wallet_address)` 保存每个 UTC 日的买入 / 卖出 SOL 成交量、笔数与首末成交时间。cron 每轮只把新增成交所属的那一天重新汇总；长区间结算时只对窗口内的日聚合行求和（7 天 = 7 个日桶、30 天 = 30 个日桶），不读取窗口内的原始逐笔成交，也不会一次性向 RPC 请求全部链上历史。
- **边界**：北京时间固定 UTC+8，08:00 恰好是 **00:00 UTC**，快照 `asOf` 即当日 UTC 零点；只统计 UTC 日桶落在 `[asOf - 窗口, asOf)` 的成交（即 `blockTime ∈ [asOf - 窗口, asOf)`），之后到达的成交计入后续窗口。
- **结算与存储**（`src/lib/market/leaderboard-snapshots.ts` + `migrations/0004_market_leaderboard_snapshots.sql` + `0005_market_leaderboard_daily_stats.sql`）：cron 每次运行都会调用 `ensureDailySnapshots` 检查并主动结算当前边界；访客在 08:00 后的首个请求也会触发同一逻辑。缺失的区间分别从 `market_leaderboard_daily_stats` 汇总后 `UPSERT` 写回 `market_leaderboard_snapshots`（每个主池 + 区间保留最新一行），当天其余读取直接复用（isolate 内存缓存 5 分钟 + 并发去重）。统计截止点固定为 08:00。
- **计价**：快照以 **SOL** 计价保存，读取时乘以**当前 SOL/USD** 得到 USD——排序在 08:00 固定，金额与页面其他部分一样随行情变化。
- **完整性**：`complete = 最早保留记录时间 <= 窗口起点`；刚部署 / 历史仍在累积时为 `false`，`meta.warnings` 提示「…龙虎榜的链上成交历史仍在累积（已覆盖 … 起），数据尚不完整。」。
- **降级**：未绑定 D1、D1 读取失败或缺 SOL 价格时，所有区间 `leaderboard: null` 并带 warning；链上同步失败不影响已保存快照，冷却结束后的下一轮 cron 自动恢复。详见 [`docs/api-research.md`](docs/api-research.md) 第 11 节。

## 部署到 Cloudflare Workers

项目使用 OpenNext 的 Workers 方案，**页面与 API 全部是动态 SSR / Route Handler，行情缓存由应用内的 TTL 内存缓存负责**。Worker 入口是 `src/worker.ts`：转发 OpenNext 的 `fetch` 处理器，并导出 `scheduled` 处理器响应 Cron Trigger（`*/5 * * * *`）——每轮依次执行一次限量链上同步、08:00 每日快照检查结算、一批绑定钱包 $V2EX 余额刷新、持有龙虎榜每日 08:00 快照结算与一批 V2EX 慢速爬取，不依赖访客访问。D1 绑定 `DB`（库 `v2ex-market-db`，id `5dd2361c-6215-4ce0-8a0b-df6601fcd117`）用于存放「V2EX 绑定钱包 → 用户名」映射、慢速爬取队列、绑定钱包 $V2EX 余额缓存（`v2ex_wallet_holdings`）、持有龙虎榜每日 08:00 快照（`market_holder_snapshots`）、龙虎榜链上成交原始缓存（`market_pool_trade_scans`，保留 31 天）、按 UTC 日的钱包成交聚合（`market_leaderboard_daily_stats`，保留 31 天）与每日 08:00 快照（`market_leaderboard_snapshots`）；绑定缺失或 D1 报错时，页面/接口自动降级（不显示用户名，龙虎榜 / 持有龙虎榜显示不可用提示），不影响行情与页面主体。

```bash
# 1. 登录 Cloudflare
npx wrangler login

# 2. 建库（仅首次；本仓库已绑定 v2ex-market-db，跳过此步）
npx wrangler d1 create v2ex-market-db

# 3. 应用 D1 迁移（建表）
npx wrangler d1 migrations apply DB --remote

# 4. 配置密钥（不要写进仓库）
npx wrangler secret put V2EX_API_TOKEN
npx wrangler secret put V2EX_CRAWL_SECRET

# 5. 构建并部署
npm run cf:deploy
```

也可以先本地验证 Worker 产物：

```bash
npm run cf:preview
# 或直接对已构建产物运行：
npm run cf:build && npx wrangler dev
```

部署相关文件：

- `wrangler.jsonc`：Worker 名称 `v2ex-market`、自定义入口 `src/worker.ts`（包装 `.open-next/worker.js` 并导出 `scheduled`）、Cron Trigger `triggers.crons: ["*/5 * * * *"]`、静态资源 `.open-next/assets`（`ASSETS` 绑定）、`nodejs_compat` 与 `global_fetch_strictly_public` 兼容标志、D1 绑定 `DB`（`v2ex-market-db`，`migrations_dir: "migrations"`）、开启 observability。
- `src/worker.ts`：Workers 自定义入口；`fetch` 交给 OpenNext，`scheduled` 调用 `runScheduledMarketJob`（链上同步 → 交易每日快照结算 → 绑定钱包余额刷新 → 持有榜每日快照结算 → V2EX 爬取批次）。
- `open-next.config.ts`：使用 `defineCloudflareConfig({})` 默认配置（不启用 R2 增量缓存）。
- 本地预览时如需环境变量/密钥，可放在 `.dev.vars`（已在 `.gitignore` 中）；`wrangler dev` / `opennextjs-cloudflare preview` 会读取它，`next dev` 读取 `.env.local`。

### 部署提示

- **构建环境**：OpenNext 官方建议在 Linux / WSL 上构建；Windows 上可以构建成功（会给出兼容性提示），但生产发布更推荐用 WSL 或 CI（GitHub Actions 等）。
- **边缘缓存（可选）**：`/api/market` 响应带 `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=60`。流量上来后可在 Cloudflare 控制台为 `/api/market*` 添加 Cache Rule，让多个 isolate 共享边缘缓存，进一步减少对免费上游的请求；不要缓存 `/api/health`。
- **内存缓存的边界**：当前缓存保存在每个 Worker isolate 的内存里，isolate 之间不共享；对个人/小流量看板足够，流量增大后可再接入 KV / R2 或边缘缓存。
- **自定义域名**：在 Worker 的 Settings → Domains & Routes 中绑定即可，无需改代码。
- **验证**：部署后访问 `/api/health` 应返回 `{"ok":true,"service":"v2ex-market","time":"..."}`；`/api/market` 应返回快照 JSON。可在 Cloudflare 控制台 Worker → Settings → Triggers 确认 Cron 为 `*/5 * * * *`，并在 Logs 中查看 cron 的同步 / 结算日志。

## V2EX 绑定钱包慢速爬取（D1）

目标：找出「绑定了 Solana 钱包的 V2EX 用户」，当龙虎榜的钱包地址与绑定地址一致时，在榜单中显示其 V2EX 用户名。数据全部存放在 D1。

### D1 表结构（`migrations/`）

- `v2ex_bound_wallets`：已确认的映射（`wallet_address` 主键、`username`、`source`、`first_seen_at`、`verified_at`、`updated_at`）。（`0001_v2ex_bound_wallets.sql`）
- `v2ex_wallet_crawl_members`：待检查 / 已检查的用户队列（`username` 主键、`status` ∈ `pending` / `bound` / `unbound` / `failed`、`wallet_address`、`priority`、`attempts`、`last_error`、`checked_at` 等）。（`0001`）
- `v2ex_crawl_state`：节流与游标状态（`last_run_at`、`member_backoff_until`、`api_backoff_until`、`solana_page`、`latest_page`、`discovery_turn`）。（`0001`）
- `market_pool_trade_scans`：龙虎榜链上成交缓存（主键 `(pool_address, signature)`、`block_time`、`is_trade`、`wallet_address`、`side` ∈ `buy` / `sell`、`base_amount`、`quote_amount_sol`、`scanned_at`），同时记录非成交签名，避免重复请求同一笔交易；按 `(pool_address, block_time)` 建索引。非成交标记保留 24 小时 + 1 小时缓冲，**成交行保留 31 天**（覆盖 30 天窗口并留 1 天缓冲），由每轮 cron 同步清理。（`0003_market_pool_trade_scans.sql`）
- `market_leaderboard_daily_stats`：龙虎榜按 UTC 日累计的钱包成交聚合（主键 `(pool_address, day_start, wallet_address)`、`buy_volume_sol`、`sell_volume_sol`、`buy_count`、`sell_count`、`first_trade_at`、`last_trade_at`），按 `(pool_address, day_start)` 建索引。后台同步新增成交时只重算受影响的 UTC 日；长区间结算直接对窗口内的日聚合求和；只保留最近 31 天。（`0005_market_leaderboard_daily_stats.sql`，迁移同时回填已有成交、删除旧 180d/365d 快照和超出 31 天的过时数据）
- `market_leaderboard_snapshots`：龙虎榜每日 08:00 快照（主键 `(pool_address, range_key)`、`as_of`、`computed_at`、`payload`），`range_key` ∈ `24h` / `7d` / `30d`，每个区间保留最新一份；`payload` 为 SOL 计价的 `Leaderboard` JSON。（`0004_market_leaderboard_snapshots.sql`）
- `v2ex_wallet_holdings`：已绑定钱包的 $V2EX 余额缓存（主键 `wallet_address`、`token_amount`、`fetched_at`（最近成功刷新，未成功为 `NULL`）、`attempted_at`（最近一次尝试，用于轮转选中最久未检查的钱包）、`updated_at`），按 `attempted_at` 建索引。（`0006_v2ex_wallet_holdings.sql`）
- `market_holder_snapshots`：V2EX 持有龙虎榜每日 08:00 快照（主键 `mint`、`as_of`、`computed_at`、`payload`），每个代币保留最新一份；`payload` 为价格无关的 `HolderSnapshot` JSON（排名、用户名、钱包地址、$V2EX 持有数量），读取时再按当前 $V2EX / SOL 价格折算 USD / SOL。（`0006_v2ex_wallet_holdings.sql`）
- `0002_v2ex_wallet_recheck_index.sql`：复查查询索引 `(status, checked_at)`。

### 爬取流程（`src/lib/v2ex-wallets/`）

1. **发现用户名**：带 `V2EX_API_TOKEN` 调用 V2EX API 2.0 的 `GET /nodes/solana/topics?p=N`（Solana 节点话题，优先）与 `GET /topics/latest?p=N` 交替翻页，收集话题作者 `member.username` 与最后回复者 `last_reply_by`，新用户名写入队列表（`INSERT OR IGNORE`，不重复）。只有当待检查队列少于 12 人时才发起发现请求。
2. **慢速检查主页**：每批最多取 `V2EX_CRAWL_BATCH_SIZE`（默认 3）个 `pending` 用户，按优先级（Solana 节点用户优先）与入队先后排队；依次请求 `https://edge.v2ex.com/member/{username}`，每次请求间隔 `V2EX_CRAWL_DELAY_MS`（默认 1.5 秒，另加 0–400ms 抖动）。
3. **解析与入库**：成员主页 HTML 中若存在 `const address = "<base58>"`，视为已绑定：把 `wallet_address → username` 写入 `v2ex_bound_wallets`，用户标记 `bound`；否则标记 `unbound`。若主页没有成员页标记（例如人机验证/拦截页），不计为未绑定，而是记录失败并退避后重试；连续 3 次失败标记 `failed` 不再重试。若用户**更换钱包**：写入新映射并删除该用户旧钱包的映射（只删仍属于该用户名的旧行，不误删已被其他用户绑定的钱包）；若用户**解绑**：删除其旧映射。检查失败时保留原有映射不变。
4. **定期复查（后续变更）**：每批开始前，把到期的历史结果重新置为 `pending`：**`unbound` 默认 7 天后复查**（期间绑定了钱包就会被发现并补上映射），**`bound` 默认 14 天后复查**（发现换绑、解绑或确认未变）；分别可用 `V2EX_RECHECK_UNBOUND_DAYS` / `V2EX_RECHECK_BOUND_DAYS` 调整或设为 `0` 关闭。复查与初次检查共用同一队列、优先级与限流额度（仍是每小时约 60 个主页），`failed` 不会自动复查。
5. **触发方式**：Workers Cron 每 5 分钟运行一批（不依赖访问，与手动 / 请求触发共用 D1 的 `last_run_at` 冷却占位）；正常请求 `GET /api/market` 时，若 D1 可用且不是演示模式，仍会通过 `waitUntil` 顺带尝试运行一批（不阻塞响应，受 isolate 内存节流与 D1 占位保护）；也可用 `POST /api/v2ex-wallets/crawl` 手动触发（受 `V2EX_CRAWL_SECRET` 保护）。
6. **匹配展示**：`/api/market` 与首屏 SSR 按三榜钱包地址精确匹配 D1 映射（仅 `WHERE wallet_address IN (...)` 查询榜单地址，结果按地址在 isolate 内缓存 5 分钟）；匹配成功时给 `TraderRankEntry` 加上 `v2exUsername`，页面行内显示 V2EX 用户名（可跳转 V2EX 主页）并保留缩略地址 / 复制 / Solscan 链接；未匹配时展示方式不变。

### 限流与礼貌策略

V2EX API 2.0 限制为 **600 次/小时/IP**，默认配置远低于上限：

| 项目 | 默认节奏 | 每小时上限（约） |
| --- | --- | --- |
| 批次间隔 | 180 秒 / 批（`V2EX_CRAWL_INTERVAL_SECONDS`） | 20 批 |
| 成员主页检查 | 3 个/批（`V2EX_CRAWL_BATCH_SIZE`），每次间隔 1.5 秒 | 60 个主页 |
| API 发现调用 | 仅当待检查队列 < 12 时，1 次/批 | ≤ 20 次 API 2.0 |

- **原子节流**：`v2ex_crawl_state.last_run_at` 通过条件更新占位，并发请求不会同时开跑两批。
- **配额保护**：每次 API 2.0 响应读取 `X-Rate-Limit-Remaining` / `X-Rate-Limit-Reset`；剩余 ≤ 60 时暂停 API 发现直到窗口重置（成员主页检查不受影响）。
- **退避而非硬重试**：API 401/403/429 时暂停 API 发现（按时长或重置时间，最多约 1 小时）；成员主页 403/429/503 或疑似人机验证页时暂停整个成员检查（10–60 分钟，或按 `Retry-After`）。临时错误最多重试 3 次。
- 成员的检查队列只会包含通过 API 2.0 话题发现到的用户；不会遍历全站用户，也不会绕过登录或验证码。

> ⚠️ 本地开发环境的 DNS 可能无法访问 `edge.v2ex.com`（部分网络会污染解析），此时本地爬取会失败并进入退避，不影响行情页面；线上 Worker 运行在 Cloudflare 网络中。若 V2EX 调整页面结构或加强拦截，爬取器会自动退避并保留已有映射，页面降级为不显示用户名。

### D1 与 Workers 配额控制（免费额度参考）

Cloudflare 免费额度（截至 2026-12 文档）：D1 **500 万 rows read/天、10 万 rows written/天**、5 GB 存储；单次 Worker 调用最多 1,000 条 D1 查询、单条查询最多 100 个绑定参数。Workers Free：**100,000 请求/天**、单次调用最多 50 个子请求（付费 1,000）。

为避免超限，代码里做了这些节流：

- **轮询不碰 D1**：`/api/market` 的自动爬取先过 Worker isolate 内存节流，每个 isolate 每 `V2EX_CRAWL_INTERVAL_SECONDS`（默认 180 秒）才访问一次 D1 做冷却 / 占位检查；客户端 30 秒轮询不会反复执行 D1 的 UPDATE / INSERT OR IGNORE / COUNT。跨 isolate 仍由 D1 的 `last_run_at` 原子占位兜底。
- **用户名匹配只查榜单地址**：不读整张映射表，而是用 `WHERE wallet_address IN (...)` 只查龙虎榜当前去重后的 ≤30 个钱包地址；结果按地址在 isolate 内存缓存 **5 分钟**（未命中的地址也缓存，避免每次轮询重复查）；D1 失败后退避 60 秒并尽量沿用旧缓存。
- **批量入队**：发现页的用户名用多行 `INSERT OR IGNORE`（每 15 行一条，75 个绑定参数 < 100）写入，替代逐条写入；已存在的用户名 0 行写入。
- **复查用索引**：`migrations/0002_v2ex_wallet_recheck_index.sql` 为 `(status, checked_at)` 建索引，每批只扫描到期的 `unbound` / `bound` 行，不再全表扫描历史用户。
- **写入只发生在真实变化时**：每检查一个用户最多写 1 条队列状态（`markMemberChecked`）+ 绑定时的 1 条映射（`upsertBoundWallet`），换绑 / 解绑才多一条删除。
- **链上成交后台增量同步、限量回填**：由 Workers Cron 每 5 分钟触发一轮（`src/worker.ts` → `scheduled`），不依赖访问；每轮只发 1 次 `getSignaturesForAddress` + 最多 `SOLANA_RPC_BATCH_SIZE`（默认 25）笔新交易的 `getTransaction`（无新签名时不拉交易详情），结果写入 D1 的 `market_pool_trade_scans`（每 10 行一条 `INSERT OR IGNORE`，90 个绑定参数 < 100），随后只重建受影响 UTC 日的 `market_leaderboard_daily_stats`（`DELETE` + `INSERT ... SELECT`，2 条查询）。每轮开始时清理过时数据：非成交标记 24 小时 + 1 小时前、原始成交与每日聚合 31 天前、快照表中已移除区间的旧行（4 条 `DELETE`）。请求路径（含 SSR）不调用任何 Solana RPC，429 / 5xx 上游与 RPC 节点都会进入冷却，冷却期内不重复请求。
- **每日快照按天累加结算**：Cron 每次运行都会检查当前 08:00 边界的快照；若缺失，按区间分别从 `market_leaderboard_daily_stats` 汇总对应日桶（24h = 1 天、7d = 7 天、30d = 30 天的聚合行，不读取原始逐笔成交），写 ≤3 行快照（`UPSERT`）。每个 isolate 每 5 分钟最多读一次快照（≤3 行），当天后续请求不再重算，也不请求任何外部接口。
- **持有龙虎榜余额刷新与每日 08:00 快照**：
  - **余额刷新**：Cron 每轮在交易快照结算后，从 `v2ex_bound_wallets LEFT JOIN v2ex_wallet_holdings` 取最久未检查（`attempted_at` 最旧 / 尚未检查优先）的至多 `SOLANA_HOLDER_BATCH_SIZE`（默认 10）个绑定钱包，以并发 3 读取余额。免费公共 RPC 限制索引类方法（`api.zan.top` 对未注册账户不提供 `getTokenAccountsByOwner` / `getTokenLargestAccounts`，`publicnode` 需付费 token），因此改为在本地派生该钱包的规范 Associated Token Account（ATA：按 Solana `findProgramAddress` 用 WebCrypto SHA-256 + ed25519 离曲线检查求 bump，不引入 Solana SDK），再调用允许的 `getAccountInfo(ata, { encoding: "jsonParsed", commitment: "finalized" })` 读取 `tokenAmount`（缺失账户 / 其他 mint 记 0）。成功 `UPSERT` 进 `v2ex_wallet_holdings`（更新 `token_amount` / `fetched_at` / `attempted_at`）；失败只更新 `attempted_at`，保留旧余额并轮转到后面重试；每轮顺带清理已解绑钱包的余额行。
  - **每日快照**：刷新后调用 `ensureHolderSnapshot` 检查当前 08:00 边界（`as_of`）是否已有快照；缺失则从 `v2ex_bound_wallets LEFT JOIN v2ex_wallet_holdings` 取正余额钱包按 $V2EX 数量降序（并列按地址）取前 100，连同已绑定钱包数、持仓钱包数、合计持仓与余额同步时间写入 `market_holder_snapshots`（`UPSERT`，`mint` 主键保留最新一份），当天其余时间复用；下个 08:00 边界重新结算。若当天已存的旧快照 `limit` 小于当前上限（例如升级前的 top 10 快照），读取时会按当前余额重算并覆盖为前 100。访客在 08:00 后的首个请求也会触发同一逻辑（isolate 内存缓存 5 分钟 + 并发去重）。首次上线时余额缓存还是空表：在所有绑定钱包都至少被尝试检查过一次（`attempted_at` 非空）之前不会冻结快照，榜单按当前已缓存的余额动态计算，全部检查过一轮后才落库固定。
  - **读取**：请求只读快照并乘以当前 $V2EX 价格（与 SOL 价格）折算 USD / SOL——排名与持有数量固定在 08:00，金额随行情变化；不查询余额表、不调用 RPC。

按默认节奏估算（Cron 每 5 分钟一轮，288 轮/天；V2EX 爬取每轮最多 1 批、每批 3 个主页，仍受 D1 `last_run_at` 的 3 分钟最小间隔约束）：

| 指标 | 估算量 | 占免费额度 |
| --- | --- | --- |
| D1 rows written | 爬取每批约 4–8 行，约 1,000–2,500 行/天；链上同步每个新签名 1 行（含非成交），日聚合按受影响日的钱包数写入（通常数十到数百行/天），清理旧记录同样按行计；交易每日快照 ≤3 行/天/池；持有榜余额刷新每轮 ≤10 行（约 2,880 行/天，可调小批量），持有榜快照 ≤1 行/天 | 通常 < 5%（上限 100,000/天） |
| D1 rows read | 爬取每批约 10–20 条查询（队列 + 3 行候选）；用户名匹配每 5 分钟 ≤30 行；链上同步每轮 1 条已扫描签名查询（24h 窗口内签名，通常数十到数百行）+ 重建受影响日时只读该日成交；交易快照检查每轮 ≤3 行，每日结算按区间读日聚合行（24h/7d/30d 共 38 个 UTC 日桶 × 钱包数，通常几十到几百行）；持有榜余额刷新每轮读最多 10 行绑定钱包余额，快照读取每次 1 行 | 通常 < 5%（上限 5,000,000/天） |
| D1 查询/调用 | 请求读取交易快照约 1–2 条、持有榜快照 1 条（命中 isolate 缓存时 0 条），每日结算首次另加 3 条日聚合查询 + 1 条最早记录查询 + ≤3 条 `UPSERT`；链上同步每轮约 6–11 条（已扫描签名 + 0–3 条批量写入 + 1–2 个受影响日重建 + 4 条清理）；持有榜 cron 每轮约 4–13 条（清理孤儿 + 选钱包 + ≤10 条余额 `UPSERT` + 快照读取 / 写入）；爬取普通批次约 10–15 条，发现批次约 25–30 条 | 远低于单次 1,000 条上限 |
| Workers 请求 | Workers Free 每天 100,000 次请求；Cron 触发 288 次/天。其余为用户访问：客户端每 30 秒轮询 `/api/market`（120 次/小时/标签页），页面 SSR 每次 1 次，切换区间各 1 次 | Cron 仅占 0.3%，剩余额度约 34 个标签页挂满 24 小时 |
| 子请求/调用 | 行情最多 6 次（正常 Jupiter 2 次；全部降级时另含 GeckoTerminal 1 + Kraken / Coinbase 1–2 + CoinPaprika 每 5 分钟 1 次）；Cron 单轮：链上同步最多 1 次签名列表 + 25 笔新交易，持有榜余额刷新最多 10 次 `getAccountInfo`，加爬取批次最多 4 次（1 次 API 发现 + 3 个主页），合计 ≤40 次/轮 | 低于免费 50 次/调用上限 |

流量增长后的可选措施（无需改代码即可先做第 1 项）：

1. 在 Cloudflare 控制台为 `/api/market*` 添加 Cache Rule（响应已带 `s-maxage=30, stale-while-revalidate=60`），让边缘缓存吸收重复轮询，减少 Worker 调用。
2. 调大 `V2EX_CRAWL_INTERVAL_SECONDS`（减少批次）或调小 `V2EX_CRAWL_BATCH_SIZE`（减少每批主页数），D1 与 V2EX 请求同步下降。
3. 如希望直接降低 Workers 请求数，可把 `src/components/MarketDashboard.tsx` 里的 `REFRESH_MS` 从 `30_000` 调大（例如 `60_000`），轮询请求减半。

## API

### `GET /api/market`

- 查询参数：`range` 为龙虎榜统计区间，可选 `24h`（默认）/ `7d` / `30d`，分别对应近 24 小时、近 7 天、近 1 个月（已移除的 `180d` / `365d` 按非法值处理为 `24h`）；非法或缺失时按 `24h` 处理。**三个区间都返回 D1 中每日 08:00（北京时间）统计的最近一份快照**，请求不会触发或等待 Solana RPC 同步。
- 成功：`200`，返回 `MarketSnapshot`：

```jsonc
{
  "token": {
    "mint": "…", "name": "V2EX", "symbol": "V2EX",
    "priceUsd": 0.0017626, "priceSol": 0.0000288,
    "change24hPct": 5.42, "volume24hUsd": 2307.81, "liquidityUsd": 131592.52,
    "marketCapUsd": 1762635.18, "fdvUsd": 1762635.18,
    "txns24h": { "buys": 20, "sells": 18, "uniqueTraders": 30 },
    "primaryPool": { "address": "…", "dex": "PumpSwap", "pairLabel": "V2EX / SOL", "…": "…" }
  },
  "solana": {
    "priceUsd": 61.25, "source": "kraken",
    "change24hPct": 2.73, "marketCapUsd": 36934535108.73 // 不可用时为 null
  },
  "leaderboard": {
    "windowKey": "24h", // 24h | 7d | 30d
    "windowLabel": "近 24 小时", "windowSeconds": 86400, "limit": 10,
    "asOf": "2026-12-25T00:00:00.000Z", "daily": true, "complete": true,
    "tradeCount": 38, "walletCount": 30, "totalVolumeUsd": 2307.81,
    "totalBuyVolumeUsd": 1650.2, "totalSellVolumeUsd": 657.61, // 买入 / 卖出额合计（示例数值）
    "coverageFrom": "2026-12-24T05:10:01.000Z", "coverageTo": "2026-12-24T23:58:04.000Z",
    "truncated": false, "source": "solana-rpc", // 演示模式下为 "mock"
    "byVolume": [
      {
        "rank": 1, "address": "7Kyu…3Z1R",
        "buyVolumeUsd": 1021.81, "sellVolumeUsd": 0, "totalVolumeUsd": 1021.81,
        "netVolumeUsd": 1021.81, "buyCount": 1, "sellCount": 0, "tradeCount": 1,
        "lastTradeAt": "2026-12-24T23:58:04.000Z",
        "v2exUsername": "Livid" // 仅当钱包地址匹配 D1 中已绑定钱包的 V2EX 用户时出现
      }
    ],
    "byBuy": [ /* 同上结构，按 buyVolumeUsd 取前 10 */ ],
    "bySell": [ /* 同上结构，按 sellVolumeUsd 取前 10 */ ]
  },
  "holders": {
    "limit": 100, "asOf": "2026-12-25T00:00:00.000Z", "daily": true,
    "boundWalletCount": 128, "holderCount": 42, "totalTokenAmount": 51234567.89,
    "totalValueUsd": 90305.0, // 按当前 $V2EX 价格折算
    "updatedAt": "2026-12-24T23:55:00.000Z", // 快照内余额最近一次成功同步时间
    "source": "solana-rpc", // 演示模式下为 "mock"
    "entries": [
      {
        "rank": 1, "address": "7Kyu…3Z1R", "username": "Livid",
        "tokenAmount": 68420133.5, "valueUsd": 120598.0, "valueSol": 1968.9
      }
      // … 共最多 100 名，按快照内 $V2EX 持有数量排序（首页展示前 10 名，/holders 详情页展示前 100 名）
    ]
  },
  "meta": {
    "generatedAt": "2026-12-25T04:00:00.000Z",
    "leaderboardRange": "24h", // 本次返回对应的统计区间
    "sources": {
      "overview": "jupiter", "solana": "kraken",
      "solanaStats": "jupiter", "leaderboard": "solana-rpc",
      "holders": "solana-rpc"
    },
    "warnings": [], "mock": false
  }
}
```

- 每个区间的 `leaderboard` 都带 `asOf`（快照边界，北京时间 08:00 对应 UTC 00:00）、`daily: true`、`complete`（成交历史是否已覆盖窗口起点）；金额 = 快照 SOL 计价 × 当前 SOL/USD。例如 `GET /api/market?range=30d`：

```jsonc
"leaderboard": {
  "windowKey": "30d", "windowLabel": "近 1 个月", "windowSeconds": 2592000,
  "asOf": "2026-12-25T00:00:00.000Z", "daily": true, "complete": false,
  "tradeCount": 22, "walletCount": 16, "totalVolumeUsd": 2130.76, "source": "solana-rpc",
  "coverageFrom": "2026-12-01T11:35:31.000Z", "coverageTo": "2026-12-24T22:43:52.000Z",
  "byVolume": [ /* … */ ], "byBuy": [ /* … */ ], "bySell": [ /* … */ ]
}
```

- 所有区间在 D1 不可用、无历史数据或缺少 SOL 价格时 `leaderboard` 为 `null`，`meta.warnings` 说明原因；历史尚未覆盖窗口起点时也会附加「…数据尚不完整」的 warning。
- `holders`（V2EX 持有龙虎榜）同样是每日北京时间 08:00（UTC 00:00）结算一次的 D1 快照：`asOf` 为快照边界、`daily: true`，`tokenAmount` 与排序固定在 08:00，`valueUsd` / `valueSol` / `totalValueUsd` 按当前价格折算；未绑定 D1 或 D1 读取失败时 `holders` 为 `null` 并在 `meta.warnings` 说明，不影响价格与交易龙虎榜。`updatedAt` 是快照所包含余额中最近一次成功同步的时间（只反映后台刷新进度，不作为快照边界）。
- 响应头：`Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=60`、`X-Data-Sources: jupiter,kraken,solana-rpc`（使用兜底源时会包含 `geckoterminal` / `coinpaprika` 等实际来源，龙虎榜为 `mock` 时含 `mock`）。
- `solana`、`leaderboard`、`holders` 可能为 `null`（对应数据源不可用）；`solana.change24hPct` / `solana.marketCapUsd` 在 Jupiter、CoinPaprika 均不可用时为 `null`，`meta.sources.solanaStats` 随之变为 `null`，`meta.warnings` 会说明原因。
- 上游不可用：`503`，`Retry-After: 15`，`{ "error": { "code": "UPSTREAM_UNAVAILABLE", "message": "行情数据暂时不可用，请稍后重试。", "retryAfterSeconds": 15 } }`（开发环境额外带 `detail`）。

### `POST /api/v2ex-wallets/crawl`

手动运行一批慢速爬取（与 `/api/market` 自动触发的批次共用冷却与限流；受 `V2EX_CRAWL_SECRET` 保护）。

- 鉴权：`Authorization: Bearer <V2EX_CRAWL_SECRET>`，或 `X-Crawl-Secret: <secret>`，或 `?token=<secret>`。未配置 `V2EX_CRAWL_SECRET` 时：开发环境开放、生产环境返回 `503`。
- 成功 `200`（示例）：

```jsonc
{
  "ran": true,
  "requeued": 0, // 本批因到期而重新入队复查的 bound / unbound 用户数
  "discovery": { "source": "solana-node", "page": 1, "usernamesFound": 4, "queued": 4 },
  "checked": [
    { "username": "alice", "status": "bound", "canonicalUsername": "alice", "walletAddress": "…" },
    { "username": "bob", "status": "unbound", "canonicalUsername": "bob", "walletAddress": null }
  ],
  "counts": { "bound": 1, "unbound": 1, "failed": 0 },
  "pendingRemaining": 2
}
```

- 冷却中：`200` 且 `{ "ran": false, "reason": "cooldown", "requeued": 0, "checked": [], "counts": { "bound": 0, "unbound": 0, "failed": 0 }, "pendingRemaining": 2 }`；退避中 `reason` 为 `"member-backoff"` 并带 `backoffUntil`。`discovery.skipped` 可能为 `missing-token` / `api-backoff` / `api-error`。
- 未授权 `401`；D1 绑定不可用 `503`；执行异常 `500`。所有响应 `Cache-Control: no-store`。

### `GET /api/health`

返回 `{ "ok": true, "service": "v2ex-market", "time": "…" }`，`Cache-Control: no-store`。

## 目录结构

```text
src/
  worker.ts                 自定义 Workers 入口：OpenNext fetch + Cron Triggers scheduled（每 5 分钟）
  app/
    api/health/route.ts     健康检查
    api/market/route.ts     快照接口（价格 + 每日龙虎榜 + 用户名匹配；支持 ?range=；后台触发慢速爬取）
    api/v2ex-wallets/crawl/route.ts  手动触发一批慢速爬取（受 V2EX_CRAWL_SECRET 保护）
    globals.css             设计变量（深/浅主题）、布局与组件样式
    icon.svg                站点图标
    layout.tsx              元数据与首屏主题脚本
    page.tsx                服务端首屏渲染（失败时把错误信息传给客户端）
    holders/page.tsx        持有龙虎榜详情页（服务端首屏渲染，展示前 100 名）
  components/
    MarketDashboard.tsx     看板主组件：SWR 轮询、区间 Tabs、价格条、三榜切换、持有榜前 10 预览、错误处理、说明区与页脚
    HoldersDetail.tsx       持有龙虎榜详情页组件：前 100 名列表、汇总指标与 30 秒刷新
    Topbar.tsx              顶部栏（品牌、SOL 价格、状态、主题切换、刷新）
    TokenAvatar.tsx         代币图标（加载失败回退字母）
    ThemeToggle.tsx         深/浅主题切换（Button + Tooltip）
    CopyButton.tsx          地址复制（shadcn Button，含降级方案）
    Brand.tsx / icons.tsx   品牌与图标
    ui/                     shadcn/ui 组件（button / badge / card / tabs / tooltip）
  lib/
    format.ts               价格、USD、北京时间等格式化
    v2ex-wallets/           V2EX 绑定钱包识别（D1 映射 + 慢速爬取）
      d1.ts                 最小 D1 结构类型
      parse.ts              成员主页 / API 2.0 话题解析
      store.ts              D1 读写：映射、队列、节流状态
      crawler.ts            发现 + 慢速检查批次（限流、退避、配额保护）
      match.ts              把 D1 映射匹配到龙虎榜条目（不修改缓存快照）
      enrich.ts             按地址 5 分钟缓存的用户名补全（失败退避并自动降级）
      runtime.ts            读取 Cloudflare 上下文中的 D1 与 waitUntil
      testing.ts            测试用内存 D1（node:sqlite）
    market/
      config.ts             地址、三个榜单区间配置（LEADERBOARD_RANGES）、持有榜上限（HOLDER_LIMIT / HOLDER_PREVIEW_LIMIT）、边界 08:00 计算、缓存 TTL、环境变量
      types.ts              共享类型（含 Leaderboard / LeaderboardRangeKey / TraderRankEntry）
      http.ts               带超时的 JSON 请求、统一错误与上游限流 / 5xx 冷却
      cache.ts              TTL + stale-on-error + 并发去重
      geckoterminal.ts      `/trades` 解析、主池概览（兜底数据源）
      jupiter.ts            Jupiter Tokens v2：代币概览与 SOL 现价 / 24h 统计（主源）
      solana-rpc.ts         Solana JSON-RPC 调用（故障转移 + 按节点冷却）、签名列表、交易解析、ATA 派生与 getAccountInfo 余额读取
      trade-store.ts        D1 成交缓存、按 UTC 日钱包聚合与快照表读写（签名比对、批量写入、清理）
      chain-leaderboard.ts  链上增量同步、成交解析与三榜组装
      chain-sync.ts         单轮链上同步（cron 调用；从 env / process.env 读取配置，失败只记日志）
      holder-sync.ts        单轮绑定钱包 $V2EX 余额刷新（cron 调用，失败只记日志）
      holders.ts            持有龙虎榜：绑定钱包余额读写、每日 08:00 快照结算与按当前价格折算
      scheduled.ts          Cron 任务编排：链上同步 → 交易每日快照结算 → 持有余额刷新 → 持有榜快照结算 → V2EX 慢速爬取批次
      leaderboard-snapshots.ts  每日 08:00 快照（24h / 7d / 30d）：按天聚合求和、持久化、读取与 SOL→USD 折算
      leaderboard.ts        按钱包聚合与三榜排序（原始成交 / 日聚合两种输入）
      solana.ts             Kraken / Coinbase SOL 价格；CoinPaprika SOL 24h 涨跌与市值（兜底）
      mock.ts               演示数据（含三榜与各区间）
      service.ts            数据编排、区间路由、缓存与降级（请求只读 D1，不调用 Solana RPC）
      client.ts             客户端数据请求封装（fetchSnapshot / ApiRequestError，供首页与持有榜详情页共用）
      mock.ts               演示数据（含三榜、各区间与持有榜前 100 名演示数据）
migrations/
  0001_v2ex_bound_wallets.sql  D1 表：绑定钱包映射、爬取队列、节流状态
  0002_v2ex_wallet_recheck_index.sql  复查查询索引 (status, checked_at)
  0003_market_pool_trade_scans.sql    龙虎榜链上成交缓存表与时间索引
  0004_market_leaderboard_snapshots.sql  龙虎榜每日 08:00 快照表（24h / 7d / 30d）
  0005_market_leaderboard_daily_stats.sql  按 UTC 日的钱包成交聚合表、回填与过时数据清理
  0006_v2ex_wallet_holdings.sql  绑定钱包 $V2EX 余额缓存表与持有龙虎榜每日 08:00 快照表
docs/
  api-research.md           API 调研、实测记录与龙虎榜口径
components.json             shadcn 配置（Tailwind v4、@/ 别名）
postcss.config.mjs          Tailwind CSS v4 PostCSS 插件
```

## 测试与质量检查

```bash
npm run typecheck
npm test
```

当前包含 18 个测试文件、171 条用例，覆盖：GeckoTerminal `/trades` 解析与脏数据过滤、Solana RPC 请求与故障转移（含按节点限流冷却、`Retry-After`、全部节点冷却时快速失败）、主池交易解析（买入 / 卖出 / 非成交 / 失败交易 / 缺失交易重试 / `maxSupportedTransactionVersion: 1`）、链上增量同步与 D1 缓存（跳过已扫描签名、批量上限与回填进度、31 天成交与日聚合保留、清理、1000 签名截断、RPC 失败时使用缓存）、按 UTC 日钱包聚合（新增成交只重建受影响日、日聚合求和读取、幂等重算）、Cron 定时任务（`runScheduledChainSync` 从 Workers env 读取配置、每轮限量同步、失败只记录日志；`runScheduledMarketJob` 无请求时同步 + 清理 + 结算快照 + 触发爬取、RPC 失败仍用已有日聚合结算）、日期区间配置与每日 08:00 边界、每日快照（三个区间按天聚合汇总并持久化、SOL 计价存储与按当前 SOL/USD 折算、缺失区间重算、跨日覆盖、完整性标记、`loadDailyLeaderboard`）、龙虎榜聚合与三榜排序 / 并列规则 / 截断（含从预聚合钱包总量构建榜单）、上游冷却（429 / 5xx、`Retry-After`、默认 30 秒 / 10 秒冷却与 15 分钟上限、普通 4xx 不冷却、其他数据源不受影响）、Jupiter 代币概览与 SOL 现价 / 24h 统计解析（含供应量兜底市值、非法链接过滤）、Kraken / Coinbase 价格解析、CoinPaprika SOL 24h 涨跌与市值解析及主源降级链（$V2EX 概览 Jupiter → GeckoTerminal；SOL 现价 / 统计 Jupiter 主源，失败时回退 Kraken → Coinbase 与 CoinPaprika）/ 5 分钟缓存 / 过期缓存兜底、各模块独立降级、stale-on-error 缓存与差异化 TTL、服务层每日榜单（请求只读 D1 且不调用 RPC、各区间独立快照、历史不完整警告、D1 不可用 / 缺 SOL 价格 / 未绑定 D1 降级、当日快照持久化复用、提交后到达的成交不改写已固定快照）、演示数据（含各区间与每日快照标记）、格式化与北京时间换算；以及 V2EX 成员主页 / 话题解析、绑定钱包匹配、基于真实迁移 SQL 的内存 D1 爬取器集成测试（发现队列、慢速间隔、冷却占位、API 配额保护、401/403/429 退避、失败重试上限、到期复查与换绑/解绑/新绑定更新、按地址查询与 5 分钟缓存、失败退避、isolate 本地定时节流）。

> `vitest.config.ts` 中设置了 `pool: "vmThreads"`：在当前 Windows + Node 26 环境下，默认 worker 池会在启动测试时失败（`Cannot read properties of undefined (reading 'config')`）。如在 Linux / macOS / CI 上运行，可保留该配置或按需改回默认池。

## 已知限制

- 免费公共 API 有速率限制与策略变动风险；GeckoTerminal `/trades` 实测连续请求约 5 次后即返回 429，因此龙虎榜改为 **Workers Cron 低频 Solana RPC 同步 + D1 按天累计 + 每日 08:00 快照**，GeckoTerminal 仅用于价格概览兜底；请保留服务端缓存，不要绕过 `/api/market` 直接让浏览器请求上游。公共 RPC（`zan.top` / publicnode / mainnet-beta）也可能限流或短暂不可用，此时后台同步自动故障转移、节点冷却并在下一轮 cron 重试，已保存的 D1 快照不受影响。生产实测 Cloudflare Workers 出口请求 `publicnode` 的 `getSignaturesForAddress` 会返回 429、`api.mainnet-beta.solana.com` 会返回 403（IP/provider blocked），因此默认顺序把可从 Workers 访问的 `api.zan.top/solana-mainnet` 放在最前，其余两个仍作备用。
- 龙虎榜是每日 08:00 的快照，不含当日 08:00 之后的成交；链上同步由 Workers Cron 每 5 分钟自动执行（不依赖访问），每轮最多读取主池最近 1000 条签名、最多回填 25 笔新交易（约 7,200 笔/天）。若主池 24 小时新增成交长期超过这个速度，回填会滞后，超出 24 小时签名窗口的成交无法补抓，可能产生缺口；页面 `coverageFrom` / `complete` 会反映已覆盖的历史范围。Cron 某轮失败只记录日志，5 分钟后自动重试。
- 三个区间都依赖 D1 中累积的链上成交，无法从免费公共 RPC 回填全部历史（publicnode 仅返回约 1 天签名，mainnet-beta 虽可翻到更早但需要数千至数万次 `getTransaction`，会触发限流；zan.top 也受公共额度限制）。因此历史从部署该功能起开始累积：24 小时榜需累积满 1 天、近 7 天榜需 7 天、近 1 个月榜需 30 天后 `complete: true`；在此之前页面会提示「数据尚不完整」。所有区间仅在 D1 可用时提供。超出 30 天的原始成交与日聚合会由 cron 清理（保留 31 天），迁移 `0005` 会删除旧的 180d/365d 快照和过时数据。
- 快照由 Workers Cron 每 5 分钟检查一次并在跨过北京时间 08:00 后自动结算（同时访客在 08:00 后的首个请求也会触发惰性结算），无人访问也会按时落库；当天后续访问直接读取已保存的快照。快照以 SOL 计价保存，USD 金额随当前 SOL 价格变化，但钱包排名固定在结算时刻。
- Cron 每 5 分钟一轮，08:00 边界前最后几分钟尚未同步入库的成交不会计入当日已固定的快照（仍保留在 D1，参与之后日期的 7 天 / 30 天窗口）；边界刚过时结算的 24 小时快照对应前一个完整 UTC 日。
- 链上 USD 成交额按「池子 WSOL 变动量 × 当前 SOL/USD」折算，是对绝对金额的近似（同一系数不改变排序）；买入 / 卖出方向按主池 V2EX 与 WSOL 金库余额变化判定，手续费提取、流动性存取等非成交交易会被跳过。
- 榜单按钱包地址聚合，同一实体可能使用多个钱包；不代表全部链上交易。
- 刷新方式为 30 秒轮询，不是 WebSocket 实时推送；链上 DEX 价格可能与中心化交易所存在偏差。
- SOL 的现价、24h 涨跌与市值主源为 Jupiter（与代币概览同一免费无 Key 接口，一次查询同时返回三项，共用 45 秒缓存）；Jupiter 不可用时，SOL 现价依次回退 Kraken、Coinbase（45 秒缓存），24h 涨跌与市值回退 CoinPaprika（5 分钟缓存，短暂不可用时会回退到最多 30 分钟内的缓存），否则这两项显示 `—`，不影响 $V2EX 与页面其他内容。
- 代币价格、24h 涨跌与市值主源为 Jupiter Tokens v2（`lite-api.jup.ag`，免费无 Key，约 5 次/10 秒/IP），不可用时回退 GeckoTerminal 主池；Jupiter 的 `liquidity` 为单边流动性，页面按双边储备口径 ×2 展示，24h 成交笔数/成交额来自其 `stats24h`，与链上龙虎榜逐笔统计可能存在小幅差异。
- 演示数据仅用于本地预览，生产环境强制禁用（演示模式下用 `demo_whale` 等假用户名预览展示效果，不来自真实用户）。
- V2EX 绑定钱包识别仅覆盖通过 API 2.0 话题发现到的用户，无法穷举全站；新绑定或更换绑定要等用户被发现并排队检查后才会反映到龙虎榜。已检查用户会定期复查（未绑定 7 天、已绑定 14 天，可配置），所以从「无绑定 → 绑定」或换绑/解绑到映射更新最长约需 7 / 14 天再加上排队时间；检查频率刻意压低（约 60 个主页/小时）。
- 龙虎榜与 V2EX 用户名是地址精确匹配的关系，不保证同一实体只使用一个钱包；若 V2EX 调整成员主页结构或加强访问限制，爬取会自动退避并保留已有映射。

## 免责声明

本项目为个人非官方看板，与 V2EX 官方无关。所有数据来自第三方公共 API，可能存在延迟、偏差或中断；页面展示的任何内容均不构成投资建议。链上存在同名代币，交互前请务必核对合约地址 `9raUVuzeWUk53co63M4WXLWPWE4Xc6Lpn7RS9dnkpump`，并自行承担相关风险。
