# $V2EX 龙虎榜与价格数据源调研

> 调研与实测时间：2026-12-25（UTC 03:40–04:45 / 北京时间 11:40–12:45）。
> 免费公共 API 的额度、字段与访问策略可能随时调整，上线前建议再核对一次。

## 1. 目标与约束

- 页面以 **$V2EX 龙虎榜** 为主：抓取近 24 小时主池成交，按交易钱包聚合，分别给出 **交易量最多、买入最多、卖出最多** 的前 10 名。
- 只需要 **$V2EX 与 SOL 的当前价格、近 24 小时涨跌幅和当前市值**，不再展示 K 线或其他行情图。
- 只使用**免费、稳定、可公开访问**的 API；优先无 Key 方案。
- 后续部署到 **Cloudflare Workers**，服务端逻辑要轻量、无状态，尽量少发外部请求，并能在上游限流或超时时优雅降级。
- **行情与龙虎榜数据不通过 v2ex.com 及其子域名抓取**（站点存在自动化访问拦截），全部来自第三方公共 API。
- 更新（2026-12-25）：应用户要求新增「V2EX 绑定钱包用户名匹配」。除上述行情数据外，服务端会以很低频率访问 V2EX API 2.0（发现用户）与成员主页（识别绑定 Solana 钱包），限流与细节见 README「V2EX 绑定钱包慢速爬取（D1）」。

## 2. 代币与主池确认

| 项目 | 值 |
| --- | --- |
| 名称 / 符号 | V2EX / V2EX |
| 网络 | Solana（SPL Token，decimals 6） |
| 合约地址（Mint） | `9raUVuzeWUk53co63M4WXLWPWE4Xc6Lpn7RS9dnkpump` |
| 总供应量 | 999,998,173.567633（raw `999998173567633`） |
| 主交易池 | PumpSwap `V2EX / SOL`，`CtxHhwboVTtRf1kC4Zwfz8Zf8bNW78N2uuR3oZX5VFKb` |
| 主池创建时间 | 2025-07-07T17:00:34Z（北京时间 2025-07-08 01:00:34） |

补充观察：

- DexScreener 返回 4 个交易对，其余为 Meteora 等低流动性池；看板固定以配置的主池为准，不随流动性排名漂移。
- 链上存在同名/同符号代币，页面必须展示完整合约地址、提供复制按钮并提示用户核对 CA。
- 代币图标来自 CoinGecko 图片 CDN（`coin-images.coingecko.com`），不请求 v2ex.com 的任何资源。

## 3. 候选 API 对比

| 数据源 | 用途 | 鉴权与免费额度 | 关键端点 | 结论与注意事项 |
| --- | --- | --- | --- | --- |
| **GeckoTerminal** | 主池逐笔成交（龙虎榜）、概览兜底 | 无需 Key。公开文档约 10 次/分钟，实测连续 8–10 次快速请求后返回 HTTP 429，**按保守口径对待** | `GET https://api.geckoterminal.com/api/v2/networks/solana/pools/{pool}/trades`；`GET /networks/solana/pools/{pool}`；`GET /networks/solana/tokens/{mint}` | **选为龙虎榜唯一数据源**。`/trades` 返回主池最近 24 小时成交，最多 300 笔，无分页；每条含 `tx_from_address`（交易钱包）、`kind`（buy/sell）、`volume_in_usd`、`block_timestamp`。详见第 4 节 |
| **DexScreener** | 代币当前价格、24h 涨跌与市值（及流动性、成交额等概览） | 无需 Key。token/pair 端点约 300 次/分钟 | `GET https://api.dexscreener.com/latest/dex/tokens/{mint}` | **选为 $V2EX 价格与 24h 涨跌 / 市值主源**。响应快、字段全（`priceChange.h24`、`marketCap` / `fdv`）；多交易对时按配置主池地址精确匹配 |
| **Kraken** | SOL/USD 当前价格 | 无需 Key。公开 REST 建议每 IP ≤ 1 次/秒 | `GET https://api.kraken.com/0/public/Ticker?pair=SOLUSD` | **选为 SOL 价格主源**。Ticker 的 `c[0]` 为最新成交价，请求体远小于原来的 721 根小时线 |
| **Coinbase Exchange** | SOL/USD 兜底价格 | 无需 Key。公共端点约 10 次/秒 | `GET https://api.exchange.coinbase.com/products/SOL-USD/ticker` | **选为 SOL 备用源**。`price` 字段为最新成交价 |
| **CoinGecko** | SOL 近 24h 涨跌幅与当前市值（补充指标源） | 无需 Key。公共 Simple Price 端点按 IP 限流（约 5–15 次/分钟），响应经 Cloudflare 缓存 `max-age=30, s-maxage=60`；服务端再缓存 5 分钟 | `GET https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true&include_market_cap=true` | **选为 SOL 24h 涨跌与市值唯一来源**，与 SOL 现价独立请求、独立降级。返回 `usd_24h_change`、`usd_market_cap` 与 `usd`；失败时仅这两项为 `null` / `—`。5 分钟缓存把调用压到每 isolate ≤ 288 次/天（对比 CoinPaprika 响应头公布的 20,000 次/月配额更宽裕） |
| OKX DEX API | 链上成交明细备选 | 需 API Key | `GET https://web3.okx.com/api/v6/dex/market/trades?chainIndex=501&tokenContractAddress=...` | 无鉴权实测返回 **HTTP 402**，需要付费/Key 方案，未采用 |
| Birdeye | 链上成交明细 / 行情 | 需 API Key；免费 Standard 约 30,000 CU/月、1 rps | `https://public-api.birdeye.so` | 未集成。需注册且额度小，可作为后续可选增强 |
| Solscan / Helius RPC | 用 `getSignaturesForAddress` + `getTransaction` 自建更长窗口 | 公共 RPC 限流紧，逐笔交易需大量请求 | Solana JSON-RPC | 未采用：要覆盖 7 天需抓取数百笔交易，免费 RPC 不适合在 Worker 请求路径里实时聚合 |
| Jupiter Price API | 现货价格 | 无需 Key（v3 起有变动） | `https://lite-api.jup.ag/price/v3` | 只有现货价，无交易钱包数据，未使用 |
| v2ex.com / edge.v2ex.com | 绑定钱包用户名发现与主页检查（2026-12-25 新增） | 需 Personal Access Token（API 2.0，600 次/小时/IP）；成员主页无需登录 | `GET /api/v2/nodes/solana/topics`、`/api/v2/topics/latest`、`GET /member/{username}` | **不作为行情数据源**；仅慢速爬取（默认约 60 主页/小时、≤20 次 API/小时），详见 README |

## 4. 实测记录（2026-12-25 UTC）

### 4.1 代币与交易池

| 字段 | GeckoTerminal token | DexScreener 主交易对 |
| --- | --- | --- |
| 价格（USD） | 0.001762638396 | 0.001771 |
| 价格（SOL） | —（quote SOL 61.5147） | 0.00002881 |
| FDV / 市值（USD） | 1,762,635.18 | 1,771,173 |
| 24h 成交额（USD） | 2,323.42（池 2,287.98） | 2,297.45 |
| 流动性 / 储备（USD） | 130,911.79 | 131,592.52 |
| 24h 涨跌 | +11.064% | +11.2% |
| 24h 交易笔数 | 买 19 / 卖 18；独立买家 18 / 卖家 15 / 交易者 29 | 买 20 / 卖 20 |

> 两个数据源的价格、成交额与笔数存在小幅差异属正常现象（采样时点与聚合口径不同）。看板以 DexScreener 作为价格主源；SOL 价格来自 Kraken Ticker（同一时点约 61.25）。

### 4.2 GeckoTerminal `/trades` 实测（龙虎榜数据源）

请求：`GET https://api.geckoterminal.com/api/v2/networks/solana/pools/CtxHhwboVTtRf1kC4Zwfz8Zf8bNW78N2uuR3oZX5VFKb/trades`

返回结构：`data[]`，每项为 `{ id, type, attributes }`，没有 `relationships` / `meta` / `links`。`attributes` 关键字段：

| 字段 | 示例 | 说明 |
| --- | --- | --- |
| `block_timestamp` | `"2026-12-25T04:13:04Z"` | 成交时间（UTC，秒级） |
| `tx_hash` | `"…"` | 交易哈希 |
| `tx_from_address` | `"7Kyu5YgXzhrqoizLmjqQDn1jgHop1HChNPEJuLZ73Z1R"` | **发起交易的钱包地址**（龙虎榜聚合维度） |
| `kind` | `"buy"` / `"sell"` | 相对池子 base token（V2EX）的买卖方向 |
| `volume_in_usd` | `"1021.81"` | 该笔成交的 USD 成交额（字符串） |
| `is_anomalous` | `false` | 上游异常标记 |
| `from_token_address` / `to_token_address` | … | 成交代币地址（SOL 侧为 wrapped SOL） |
| `price_from_in_usd` / `price_to_in_usd` | … | 成交时价格 |

实测统计（2026-12-25 约 04:41 UTC）：

- 最近 24 小时共 **38 笔**成交，**30 个**唯一 `tx_from_address` 钱包，20 笔买入 / 18 笔卖出，0 笔 anomalous，总成交额约 **$2,307.81**。
- 时间范围：`2026-12-24T04:58:01Z` → `2026-12-25T04:13:04Z`。
- 头部钱包示例：`7Kyu…3Z1R` 买入 $1,021.81（1 笔）、`7dCv…fJ3` 买入 $962.14（1 笔）、`HFdi…zcCM` 买入 $73.30、`BHn3…NyWX` 买入 $28.75、`4Kds…JY3` 买入 $17.67（2 笔）等；小额钱包最低仅 $0.0253。
- 传入 `?page=2` 返回**完全相同的 38 笔**，说明该端点**不支持分页**，单次最多返回最近 300 笔且只覆盖最近 24 小时。

结论与限制：

- 这是目前无需 Key、可直接在 Worker 中调用、字段最干净的成交明细来源，**选为龙虎榜唯一数据源**。
- 窗口固定为近 24 小时，最多 300 笔。$V2EX 当前日成交约 40 笔，因此能覆盖全天成交；若某天成交超过 300 笔，榜单只统计最近 300 笔，服务端会设置 `truncated: true` 并在页面提示。
- 当前 24 小时内只有约 30 个钱包，不足 50 个；按最新需求改为每个榜单只取 **前 10 名**，并在页面展示活跃钱包数与总成交额，避免为凑数引入低质量数据。
- 成交记录里的 `tx_from_address` 是发起交易的地址；同一实体可能使用多个钱包，榜单只能按地址维度聚合。

### 4.3 SOL 价格与 24h 指标实测

- Kraken Ticker：`c[0] = 61.25`。
- Coinbase Ticker：`price = 61.28`，与 Kraken 偏差约 0.05%。
- CoinGecko Simple Price（2026-12-25 07:56 UTC 补充实测）：
  `{ "solana": { "usd": 61.89, "usd_market_cap": 36934535108.73105, "usd_24h_change": 2.727878251948441 } }`。
  同一时点 CoinPaprika（`percent_change_24h: 2.47`、`market_cap: 36909232211`）与 CoinLore（`percent_change_24h: 2.37`、`market_cap_usd: 33559185695`）也可用，但 CoinPaprika 响应头显示月度配额 20,000、CoinLore 市值口径偏差较大，因此选用字段简洁且经 CDN 缓存的 CoinGecko。
- 现有 SOL 现价仍由 Kraken / Coinbase 提供（45 秒缓存）；CoinGecko 只补充 24h 涨跌与市值（5 分钟缓存），不参与现价主备链。

## 5. 最终数据架构

### 5.1 龙虎榜聚合口径

对 `/trades` 返回的每笔有效成交（合法 base58 钱包地址、`kind` 为 buy/sell、`volume_in_usd` 为有限非负数、时间可解析）：

1. 按 `tx_from_address` 聚合：`buyVolumeUsd`、`sellVolumeUsd`、`buyCount`、`sellCount`、最近成交时间。
2. 派生：`totalVolumeUsd = buy + sell`、`netVolumeUsd = buy - sell`、`tradeCount = buyCount + sellCount`。
3. 生成三个 Top 10 榜单：
   - **交易量榜**：`buy + sell` 降序；并列时依次按买入额降序、最近成交时间降序、地址字典序。
   - **买入榜**：仅保留 `buyVolumeUsd > 0` 的钱包，按买入额降序；并列时卖出额更低者优先。
   - **卖出榜**：仅保留 `sellVolumeUsd > 0` 的钱包，按卖出额降序；并列时买入额更低者优先。
4. 同时输出全局统计：活跃钱包数、有效成交笔数、总买入/卖出额、覆盖起止时间、`truncated` 标记。

> 口径说明：榜单按钱包地址聚合，不识别同一实体的多个钱包；不含未在主池成交的钱包。

### 5.2 组件级降级

| 数据 | 主源 | 兜底 | 再失败时 |
| --- | --- | --- | --- |
| $V2EX 当前价格、24h 涨跌与市值 | DexScreener `/tokens/{mint}`（主池精确匹配；`priceChange.h24`、`marketCap` / `fdv`） | GeckoTerminal 主池 + token 元数据 | 整体返回 503，页面显示错误态并自动重试 |
| SOL 当前价格 | Kraken Ticker | Coinbase Ticker | `solana: null`，SOL 价格卡片提示暂不可用，不影响 V2EX 价格与龙虎榜 |
| SOL 24h 涨跌与市值 | CoinGecko Simple Price（5 分钟缓存） | 过期缓存兜底（30 分钟内） | 两字段为 `null`，页面显示 `—` 并写入 `meta.warnings`，SOL 现价仍正常展示 |
| 龙虎榜 | GeckoTerminal 主池 `/trades` | 过期缓存兜底（30 分钟内） | `leaderboard: null`，龙虎榜区域提示暂不可用并支持重试，价格不受影响 |

任何降级、缓存过期兜底与截断都会写入 `meta.warnings`，并在页面顶部以提示条展示，不静默掩盖。

### 5.3 缓存策略

- 进程内（每个 Worker isolate 一份）TTL 缓存：价格类 45 秒，SOL 24h 涨跌与市值 5 分钟，龙虎榜 120 秒；上游失败时可在 30 分钟内继续返回旧值（stale-on-error），并附带提示；并发请求自动合并（in-flight dedupe）。
- 常规刷新一次完整快照的外部请求数：DexScreener 1 + GeckoTerminal `/trades` 1 + Kraken 1 + CoinGecko 1 = 最多 **4 次**；同一 isolate 内价格 45 秒共享、SOL 统计 5 分钟共享（5 分钟内只实际请求 1 次 CoinGecko，其余刷新仅 3 次外部请求）、龙虎榜 120 秒共享。
- API 响应带 `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=60`，后续可在 Cloudflare 上为 `/api/market*` 配 Cache Rule 做边缘缓存，进一步降低回源与上游压力。

## 6. 风险与注意事项

- **免费额度与策略会变**：GeckoTerminal 实测限流偏紧（连续 8–10 次可能 429）；请保留服务端缓存，不要绕过 `/api/market` 让浏览器直连上游。流量增长后优先加 Cloudflare 边缘缓存，其次考虑带 Key 的成交明细源（Birdeye / Solscan Pro）。
- **只有 24 小时窗口**：`/trades` 不支持分页或更早时间；若需要 7 日/30 日龙虎榜，需要引入持久化存储（KV / D1）定时累积快照，或使用需 Key 的历史成交 API。
- **最多 300 笔**：成交活跃日可能截断；已通过 `truncated` 与页面提示显式标注。
- **地址 ≠ 实体**：同一交易者可能拆分为多个钱包；榜单仅反映主池成交，不代表全部链上交易。
- **DEX 价格 ≠ CEX 价格**：$V2EX 价格是链上主池成交价，可能与中心化交易所存在价差。
- **同名代币风险**：必须通过合约地址核验；页面已展示完整 CA、复制按钮与风险提示。
- **Worker isolate 缓存不共享**：内存缓存只在单个 isolate 内生效；多 isolate 场景建议配合 Cloudflare Cache Rule 或后续接入 KV / R2 共享缓存。

## 7. 未集成但可选的后续增强

- **Cloudflare KV / D1 滚动快照**：定时记录每日龙虎榜，实现 7 日 / 30 日累计排行（现有 D1 仅用于 V2EX 绑定钱包映射）。
- **Birdeye / Solscan Pro**：需 Key，可提供更长窗口或更多字段（如交易对手、代币数量）。
- **Jupiter Price**：仅现货价，可用于多源价格交叉校验。
- **钱包标签 / 实体归并**：接入 Arkham、Solscan 标签等数据识别交易所或做市商地址。
