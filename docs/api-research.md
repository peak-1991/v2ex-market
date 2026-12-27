# $V2EX 龙虎榜与价格数据源调研

> 调研与实测时间：2026-12-25（UTC 03:40–04:45 / 北京时间 11:40–12:45）。
> 免费公共 API 的额度、字段与访问策略可能随时调整，上线前建议再核对一次。
>
> **更新（2026-12-25 晚）**：GeckoTerminal `/trades` 实测约 5 次请求后即返回 429，已不再适合作为主源。龙虎榜主源改为 **Solana 公共 JSON-RPC 直连 + D1 增量缓存**，GeckoTerminal 仅作兜底；第 8 节记录本次追加调研、方案与验证结果。随后用户反馈 CoinGecko 与 DexScreener 也不稳定，代币概览与 SOL 现价 / 24h 统计主源改为 **Jupiter Tokens v2**（免费无 Key），SOL 统计增加 CoinPaprika 兜底，第 9 节记录本次调研与验证。随后应用户要求，**DexScreener 与 CoinGecko 已从项目中完全移除**（不再作为兜底源）：$V2EX 概览只保留 Jupiter → GeckoTerminal，SOL 统计只保留 Jupiter → CoinPaprika，SOL 现价兜底为 Kraken → Coinbase。下文第 3–6 节中关于 DexScreener / CoinGecko 为主源或兜底、GeckoTerminal 为龙虎榜唯一数据源的描述为首次调研时的历史记录。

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
| **GeckoTerminal** | 主池逐笔成交（龙虎榜）、概览兜底 | 无需 Key。公开文档约 10 次/分钟，实测连续 8–10 次快速请求后返回 HTTP 429，**按保守口径对待** | `GET https://api.geckoterminal.com/api/v2/networks/solana/pools/{pool}/trades`；`GET /networks/solana/pools/{pool}`；`GET /networks/solana/tokens/{mint}` | **原选为龙虎榜唯一数据源**；2026-12-25 追加实测约 5 次快速请求后即 429，已降级为兜底数据源（见第 8 节）。`/trades` 返回主池最近 24 小时成交，最多 300 笔，无分页；每条含 `tx_from_address`（交易钱包）、`kind`（buy/sell）、`volume_in_usd`、`block_timestamp`。详见第 4 节 |
| **DexScreener** | 代币当前价格、24h 涨跌与市值（及流动性、成交额等概览） | 无需 Key。token/pair 端点约 300 次/分钟 | `GET https://api.dexscreener.com/latest/dex/tokens/{mint}` | **已移除**（原为 $V2EX 价格主源，后降为兜底；2026-12-25 晚按要求从项目中删除） |
| **Kraken** | SOL/USD 当前价格 | 无需 Key。公开 REST 建议每 IP ≤ 1 次/秒 | `GET https://api.kraken.com/0/public/Ticker?pair=SOLUSD` | **现为 SOL 价格兜底**（Jupiter 为主源）。Ticker 的 `c[0]` 为最新成交价，请求体远小于原来的 721 根小时线 |
| **Coinbase Exchange** | SOL/USD 兜底价格 | 无需 Key。公共端点约 10 次/秒 | `GET https://api.exchange.coinbase.com/products/SOL-USD/ticker` | **现为 SOL 价格第二兜底**（Jupiter 不可用时 Kraken → Coinbase）。`price` 字段为最新成交价 |
| **CoinGecko** | SOL 近 24h 涨跌幅与当前市值（补充指标源） | 无需 Key。公共 Simple Price 端点按 IP 限流（约 5–15 次/分钟），响应经 Cloudflare 缓存 `max-age=30, s-maxage=60`；服务端再缓存 5 分钟 | `GET https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true&include_market_cap=true` | **已移除**（原为 SOL 24h 统计来源 / 兜底；2026-12-25 晚按要求从项目中删除） |
| OKX DEX API | 链上成交明细备选 | 需 API Key | `GET https://web3.okx.com/api/v6/dex/market/trades?chainIndex=501&tokenContractAddress=...` | 无鉴权实测返回 **HTTP 402**，需要付费/Key 方案，未采用 |
| Birdeye | 链上成交明细 / 行情 | 需 API Key；免费 Standard 约 30,000 CU/月、1 rps | `https://public-api.birdeye.so` | 未集成。需注册且额度小，可作为后续可选增强 |
| Solscan / Helius RPC | 用 `getSignaturesForAddress` + `getTransaction` 自建更长窗口 | 公共 RPC 限流紧，逐笔交易需大量请求 | Solana JSON-RPC | **最终采用**：无需 Key 的公共节点 + D1 增量缓存，仅对新增签名拉取交易详情，默认每轮最多 25 笔（见第 8 节） |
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

> 两个数据源的价格、成交额与笔数存在小幅差异属正常现象（采样时点与聚合口径不同）。（历史记录：当时看板以 DexScreener 作为价格主源、SOL 价格来自 Kraken Ticker；现主源为 Jupiter，DexScreener / CoinGecko 已移除。）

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
- 最新方案（第 9 节）：SOL 现价、24h 涨跌与市值统一由 Jupiter Tokens v2 提供（同一次查询，45 秒缓存）；Kraken / Coinbase 与 CoinPaprika 仅作为 Jupiter 不可用时的兜底；CoinGecko 与 DexScreener 已移除。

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
| $V2EX 当前价格、24h 涨跌与市值 | Jupiter Tokens v2（`tokens/v2/search`；`usdPrice`、`stats24h`、`mcap` / `fdv`、`liquidity`） | GeckoTerminal 主池 + token 元数据 | 整体返回 503，页面显示错误态并自动重试 |
| SOL 当前价格 | Jupiter Tokens v2（`usdPrice`，与 24h 指标同一次查询，45 秒缓存） | Kraken Ticker → Coinbase Ticker | `solana: null`，SOL 价格卡片提示暂不可用，不影响 V2EX 价格与龙虎榜 |
| SOL 24h 涨跌与市值 | Jupiter Tokens v2（`stats24h.priceChange` / `mcap`，与现价同一次查询，45 秒缓存） | 仅 Jupiter 不可用时：CoinPaprika → 过期缓存兜底（30 分钟内） | 两字段为 `null`，页面显示 `—` 并写入 `meta.warnings`，SOL 现价仍正常展示（兜底可用时） |
| 龙虎榜 | Solana 公共 RPC 增量同步（D1 `market_pool_trade_scans` 缓存） | D1 已缓存成交（RPC 失败时）→ GeckoTerminal 主池 `/trades`（过期缓存 30 分钟内） | `leaderboard: null`，龙虎榜区域提示暂不可用并支持重试，价格不受影响 |

任何降级、缓存过期兜底与截断都会写入 `meta.warnings`，并在页面顶部以提示条展示，不静默掩盖。

### 5.3 缓存策略

- 进程内（每个 Worker isolate 一份）TTL 缓存：价格类与 Jupiter SOL 行情 45 秒，Jupiter 不可用时的 CoinPaprika SOL 统计 5 分钟，GeckoTerminal 龙虎榜（兜底路径）120 秒；上游失败时可在 30 分钟内继续返回旧值（stale-on-error），并附带提示；并发请求自动合并（in-flight dedupe）。
- 常规刷新一次完整快照的外部请求数（链上主源）：Jupiter 2 次（代币概览 1 + SOL 行情 1，均 45 秒缓存）+ Solana RPC 1 次签名列表 + 新交易详情 0–2 次（首次回填最多 25 笔）；仅 Jupiter 不可用时额外请求 Kraken / Coinbase 1–2 次与 CoinPaprika 1 次（5 分钟缓存）。回退 GeckoTerminal 且 Jupiter SOL 也失败时最多约 **9 次**（含 Kraken / Coinbase 与 CoinPaprika 兜底）。
- API 响应带 `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=60`，后续可在 Cloudflare 上为 `/api/market*` 配 Cache Rule 做边缘缓存，进一步降低回源与上游压力。

## 6. 风险与注意事项

- **免费额度与策略会变**：GeckoTerminal 实测限流偏紧（约 5 次快速请求即 429）；请保留服务端缓存，不要绕过 `/api/market` 让浏览器直连上游。流量增长后优先加 Cloudflare 边缘缓存，其次考虑带 Key 的成交明细源（Birdeye / Solscan Pro）。公共 Solana RPC 也可能限流或短暂不可用，已配置多节点故障转移、D1 缓存与 GeckoTerminal 兜底。
- **只有 24 小时窗口**：主池统计固定为近 24 小时；若需要 7 日/30 日龙虎榜，需要持久化更长历史，或使用需 Key 的历史成交 API。
- **最多 1000 条签名**：链上主源单次 `getSignaturesForAddress` 上限 1000 条，成交活跃日可能截断；已通过 `truncated` 与页面提示显式标注。
- **地址 ≠ 实体**：同一交易者可能拆分为多个钱包；榜单仅反映主池成交，不代表全部链上交易。
- **DEX 价格 ≠ CEX 价格**：$V2EX 价格是链上主池成交价，可能与中心化交易所存在价差。
- **同名代币风险**：必须通过合约地址核验；页面已展示完整 CA、复制按钮与风险提示。
- **Worker isolate 缓存不共享**：内存缓存只在单个 isolate 内生效；多 isolate 场景建议配合 Cloudflare Cache Rule 或后续接入 KV / R2 共享缓存。

## 7. 未集成但可选的后续增强

- **Cloudflare KV / D1 滚动快照**：定时记录每日龙虎榜，实现 7 日 / 30 日累计排行（D1 现已用于 V2EX 绑定钱包映射与龙虎榜近 24h 成交缓存）。
- **Birdeye / Solscan Pro**：需 Key，可提供更长窗口或更多字段（如交易对手、代币数量）。
- **Jupiter Price**：仅现货价，可用于多源价格交叉校验。
- **钱包标签 / 实体归并**：接入 Arkham、Solscan 标签等数据识别交易所或做市商地址。

## 8. 追加调研：GeckoTerminal 429 与 Solana 公共 RPC 方案（2026-12-25 晚）

### 8.1 触发与 GeckoTerminal 复测

用户反馈上游接口 429 后重新实测（经本地代理访问，2026-12-25）：

- GeckoTerminal `/networks/solana/pools/{pool}/trades`：连续请求第 1–5 次返回 200，第 6–12 次全部返回 **HTTP 429**。即约 5 次/窗口，比首次调研（8–10 次）更紧，30 秒轮询 + 多 isolate 场景下不可靠。
- CoinGecko on-chain 成交端点（无 Key）同样返回 429；GeckoTerminal token trades 端点返回 401；Birdeye 返回 401（需 Key）；OKX DEX 返回 402；DexScreener 没有逐笔成交端点。

### 8.2 备选源评估

| 备选 | 实测结果 | 结论 |
| --- | --- | --- |
| SQD Portal（`portal.sqd.dev`，免费无 Key） | `POST /datasets/solana-mainnet/stream` 可用，`instructions` 支持 `programId`、`mentionsAccount`、`transaction`、`transactionTokenBalances`；但返回约 868 个区块的小分片，并间歇出现 529，覆盖 24h 需约 250 次请求 | 放弃：请求数过多，Worker 请求路径不现实 |
| Solana Tracker / Mobula / Pump.fun / GMGN | 需 Key / 403 / TLS 握手被阻断 / Cloudflare 拦截 | 放弃 |
| drpc / Ankr / OnFinality / Helius | 需注册 Key 或付费方案；leorpc 对 `getTransaction` / `getSignaturesForAddress` 返回内部错误 | 放弃（可自备免费 Key 通过 `SOLANA_RPC_URLS` 替换） |
| `api.mainnet-beta.solana.com` | 官方公共节点，限流较紧（实测连续约 10–20 次即 429）；**2026-12-25 晚生产验证：Cloudflare Workers 出口返回 HTTP 403 `Your IP or provider is blocked from this endpoint`**（本地/经代理仍可用） | 保留为第三备用节点（本地或非 Workers 出口可用） |
| `solana-rpc.publicnode.com` | 免费无 Key，`getSignaturesForAddress` / `getTransaction` 稳定，实测 53 笔交易无失败；**2026-12-25 晚生产验证：Workers 出口 `getHealth` 200，但 `getSignaturesForAddress` 返回 429 `Rate limit exceeded`**（本地/经代理正常） | 保留为第二备用节点 |
| `api.zan.top/solana-mainnet` | ZAN 公共 Solana 节点，无 Key；**2026-12-25 晚从 Cloudflare Workers 出口实测 `getSignaturesForAddress`、`getTransaction`（`encoding: json`、`maxSupportedTransactionVersion: 1`）均 200**，延迟约 0.2–1.4 秒 | **选为 Workers 生产主节点**（公共额度有限，失败时继续故障转移） |

### 8.3 最终方案：Solana RPC 直连 + D1 增量缓存

- **默认节点**：`https://api.zan.top/solana-mainnet`（主，Workers 出口实测可用）→ `https://solana-rpc.publicnode.com`（备）→ `https://api.mainnet-beta.solana.com`（备），可用 `SOLANA_RPC_URLS` 覆盖，按顺序故障转移；单次 RPC 超时 10 秒。
- **增量同步流程**（`src/lib/market/chain-leaderboard.ts`、`solana-rpc.ts`、`trade-store.ts`）：
  1. `getSignaturesForAddress(pool, { limit: 1000 })` 取主池最近签名，过滤到近 24 小时；与 D1 `market_pool_trade_scans` 已扫描签名比对，只处理新增签名（失败交易与缺失区块时间的签名不落库）。
  2. 对最新至多 `SOLANA_RPC_BATCH_SIZE`（默认 25，上限 40）个新签名调用 `getTransaction(sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "finalized" })`，并发 4。**必须使用 `maxSupportedTransactionVersion: 1`**：链上已出现 v1 交易，传 `0` 会得到 JSON-RPC 错误 `-32015`。
  3. 解析 `meta.preTokenBalances` / `postTokenBalances` 中 `owner === pool` 的 V2EX 与 wrapped SOL 金库变化：V2EX 减少且 WSOL 增加 → `buy`；V2EX 增加且 WSOL 减少 → `sell`；其余（手续费提取、流动性存取、失败交易等）记为非成交 `is_trade = 0`。钱包取 `accountKeys[0]`（fee payer），与 GeckoTerminal `tx_from_address` 口径一致。成交数量取 |WSOL 变化量|，USD 成交额 = 数量 × 当前 SOL/USD。
  4. 批量写入 `market_pool_trade_scans`（每 10 行一条 `INSERT OR IGNORE`，90 个绑定参数 < D1 100 上限），并清理窗口 + 1 小时前的记录；RPC 尚未索引到的交易不落库，下次重试。
  5. 用 D1 窗口内成交组装三榜（`buildChainLeaderboard`，`source: "solana-rpc"`）。同步失败时优先使用已有 D1 缓存并写入 `meta.warnings`；无缓存、D1 不可用或缺少 SOL 价格时回退 GeckoTerminal（`source: "geckoterminal"`）。

### 8.4 验证结果

- **与 GeckoTerminal 对齐**：同一时段 GeckoTerminal 返回的 37 笔成交与 RPC 解析结果在签名者、买卖方向、成交数量上全部精确匹配；RPC 额外识别出 3 笔 GeckoTerminal 未收录的小额套利交易，共 40 笔。
- **实时同步**：首次同步拉取 53 条签名，扫描 40 笔成交（剩余 13 条留待下轮），第二轮补齐；共识别 25 个钱包，按 SOL = $61.25 折算总成交额约 $3,163。两轮同步合计约 5.8 秒（含本地代理开销）。
- **Worker 预算**：常规快照 1 次签名列表 + 0–2 次新交易详情，首次回填每轮最多 25 笔，单次调用子请求峰值约 34 次（含后台爬取），低于 Workers Free 50 次上限。
- **单元测试**：`solana-rpc.test.ts`、`chain-leaderboard.test.ts` 覆盖交易解析、故障转移、增量缓存、回填上限、截断与降级；全量 140 条用例通过。

### 8.5 口径与限制

- USD 成交额使用**当前** SOL/USD 折算（同一系数不影响排序），与 GeckoTerminal 按成交时价格计算的绝对 USD 值会有小幅差异。
- 首次部署或 D1 为空时需要多轮刷新回填近 24 小时成交（默认每轮 25 笔，约 3 轮），期间 `meta.warnings` 提示剩余笔数，榜单可能暂不完整。
- 近 24 小时签名超过 1000 条时截断（`truncated: true`）。
- 公共 RPC 仍可能限流或短暂不可用：自动切换备用节点、继续使用 D1 已缓存成交，最后回退 GeckoTerminal；也可通过 `SOLANA_RPC_URLS` 配置自己的免费节点（如 Helius 免费 Key）。Cloudflare Workers 出口访问 publicnode 的签名列表易被 429、官方 mainnet-beta 直接 403，因此生产主节点为 `api.zan.top/solana-mainnet`（见第 11.2 节）。

## 9. 追加调研：CoinGecko / DexScreener 替代方案（2026-12-25 晚）

### 9.1 触发

用户反馈 CoinGecko（SOL 24h 涨跌与市值）和 DexScreener（$V2EX 价格、24h 涨跌与市值）仍不稳定。重新探测免费无 Key 数据源（2026-12-25 约 11:30 UTC，经本地代理）。

### 9.2 实测与评估

| 数据源 | 实测结果 | 结论 |
| --- | --- | --- |
| **Jupiter Tokens v2**（`https://lite-api.jup.ag/tokens/v2/search?query={mint}`） | HTTP 200。返回 `usdPrice`、`stats24h`（`priceChange`、`buyVolume`、`sellVolume`、`numBuys`、`numSells`、`numTraders`）、`mcap`、`fdv`、`liquidity`、`circSupply`、`totalSupply`、`icon`、`twitter`、`website`、`graduatedPool`、`graduatedAt`、`launchpad`。查询 SOL mint 同样返回 `usdPrice`、`mcap ≈ 37.18B` 与 `stats24h.priceChange ≈ 3.19` | **选为代币概览与 SOL 现价 / 24h 统计主源**。免费无 Key，CloudFront 缓存 `max-age=10`；响应头 `x-ratelimit-*` 显示约 5 次/10 秒/IP，突发第 6 次会出现 429，配合 45 秒服务端缓存（SOL 统计兜底 CoinPaprika 5 分钟）后每 isolate 约 2.7 次/分钟，余量充足 |
| **CoinPaprika**（`/v1/tickers/sol-solana?quotes=USD`） | HTTP 200，`quotes.USD.percent_change_24h`、`market_cap` 可用；响应头 `ratelimit-limit: 20000`（月度配额）、`remaining` / `reset`；连续 5 次请求均 200（命中 CDN 缓存） | **选为 SOL 统计兜底**（仅 Jupiter 不可用时请求）。需注意 ID 为 `sol-solana`（不是 `solana`），20,000 次/月配额按 IP 计 |
| CoinGecko Simple Price | 经代理测试 6 次成功（Cloudflare 缓存 HIT），但共享出口 IP 下仍频繁 429，与用户反馈一致 | 先降为 SOL 统计最后兜底，后**已移除** |
| CryptoCompare（`pricemultifull`） | HTTP 401，`API key required` | 放弃 |
| CoinLore（`/api/ticker/?id=48543`） | HTTP 200，但 `csupply ≈ 543M`、`market_cap_usd ≈ 33.8B`，明显滞后（实际约 596M / 37B）；24h 涨跌可用 | 不用于市值，未采用 |
| CoinMarketCap 公共 `data-api/v3/cryptocurrency/detail` | HTTP 200，`statistics.priceChangePercentage24h`、`marketCap` 可用，5 次请求均 200（CloudFront 缓存）；非官方公开端点、无限流说明 | 评估后未采用（非官方接口，稳定性与条款风险） |
| Binance 24h Ticker | HTTP 200，有 `priceChangePercent`，无市值 | 未采用（缺市值） |
| CoinCap / Messari / CoinCodex / Pump.fun frontend API | TLS 握手失败 / 404 / 530（error 1016） | 放弃 |
| GeckoTerminal 主池端点（`/networks/solana/pools/{pool}`） | 突发第 5 次、第 7–10 次返回 429，限流与 `/trades` 相近 | 仅作为代币概览兜底 |
| DexScreener | 用户反馈不稳定 | 先保留为代币概览最后兜底，后**已移除** |

### 9.3 最终方案

- **代币概览降级链**：Jupiter → GeckoTerminal 主池 + token 元数据。
  - Jupiter 字段映射：`usdPrice` → `priceUsd`；`stats24h.priceChange` → `change24hPct`；`stats24h.buyVolume + sellVolume` → `volume24hUsd`；`mcap` / `fdv` → `marketCapUsd` / `fdvUsd`（缺失时用 `usdPrice × circSupply / totalSupply`）；`liquidity × 2` → `liquidityUsd`（Jupiter 为单边流动性，×2 与 GeckoTerminal `reserve_in_usd` 双边口径对齐）；`stats24h.numBuys / numSells / numTraders` → `txns24h`；`icon` / `website` / `twitter` → `imageUrl` / `websites` / `socials`；`graduatedAt` → `primaryPool.createdAt`；`graduatedPool === pool` 时 DEX 显示为 `PumpSwap`。
  - Jupiter 不返回 `priceSol`，由服务端用 `priceUsd / SOL 现价` 统一派生（`assembleSnapshot` 已有逻辑）。
- **SOL 行情降级链（现价 + 24h 涨跌 + 市值）**：Jupiter 主源——查询 SOL mint 一次同时返回 `usdPrice`、`stats24h.priceChange` 与 `mcap`，共用 45 秒缓存。仅当 Jupiter 失败时，SOL 现价回退 Kraken → Coinbase（45 秒缓存），24h 涨跌与市值回退 CoinPaprika（5 分钟缓存），带 30 分钟过期缓存兜底。
- **龙虎榜**：保持 Solana RPC + D1 增量缓存（第 8 节）不变；Jupiter 不提供按钱包聚合的逐笔成交。
- 用户进一步要求「除了 Jupiter 不能实现的，其他所有都用 Jupiter」：SOL 现价由 Kraken / Coinbase 主源改为 Jupiter 主源（与 SOL 统计合并为同一次请求），Kraken / Coinbase、CoinPaprika 仅在 Jupiter 不可用时兜底。
- **移除 DexScreener / CoinGecko**：应用户要求，二者不再作为兜底源，相关 provider 代码、测试、类型与文档说明已删除；$V2EX 概览仅保留 Jupiter → GeckoTerminal（均失败返回 503），SOL 统计失败时不再回退 CoinGecko（显示 `—`）。

### 9.4 验证结果

- 本地实测 `GET /api/market`：`meta.sources` 为 `{ overview: "jupiter", solana: "jupiter", solanaStats: "jupiter", leaderboard: "solana-rpc" }`，无 warnings（Jupiter 失败时 `solana` 为 `kraken` 或 `coinbase`、`solanaStats` 为 `coinpaprika` 或 `null`）。
- 数值对比（同一时段）：Jupiter `priceUsd 0.0017899`、`marketCapUsd 1,789,893.65`、`liquidityUsd 133,168.27`（×2 后）、`volume24hUsd 3,202.60`，与 GeckoTerminal（`marketCap 1,783,509`、`reserve 132,984`、`volume 3,153`）处于同一量级，差异来自采样时点与统计口径；SOL `change24hPct 3.11`、`marketCapUsd 37.16B` 与 CoinPaprika 一致。
- 单元测试：新增 `jupiter.test.ts` 与 CoinPaprika 解析用例，服务层覆盖降级链；移除 DexScreener / CoinGecko 相关测试后，全量 14 个测试文件、146 条用例通过。

### 9.5 注意事项

- Jupiter `lite-api.jup.ag` 与 CoinPaprika 均按出口 IP 限流；Cloudflare Workers 共享出口 IP 时仍可能偶发 429，因此保留 Jupiter 主源 + GeckoTerminal / CoinPaprika / Kraken / Coinbase 兜底与 30 分钟过期缓存兜底。SOL 现价也走 Jupiter 后，每个 isolate 每 45 秒最多 2 次 Jupiter 请求（代币概览 + SOL 行情，约 2.7 次/分钟），仍远低于实测约 5 次/10 秒/IP 的限制。
- Jupiter `stats24h` 的成交统计口径与主池链上逐笔统计（龙虎榜）不完全一致，页面价格卡片与龙虎榜的成交额/笔数可能存在小幅差异。
- Jupiter 的 `liquidity` 为单边流动性，展示时已 ×2；如后续 Jupiter 调整字段含义，需要重新核对。
- 未新增环境变量；所有新数据源均无需 Key。

## 10. 数据源限流调研与避免 429 策略（2026-12-25 晚）

> 应要求联网核对各数据源的官方限制 / 响应头，并把结论落到代码里，避免 30 秒轮询 + 多 isolate / 多访客时把免费公共 API 打到 429。结论：免费源都按 **出口 IP** 限流（Workers 共享出口 IP），单次查询本身不贵，**贵在失败后的反复重试**，所以核心是「先缓存 / 降级，再冷却（circuit breaker），绝不立即重试」。

### 10.1 官方文档 / 实测限流汇总

| 数据源 | 官方 / 实测限制 | 关键响应头 | 备注 |
| --- | --- | --- | --- |
| Jupiter Tokens v2（`lite-api.jup.ag`） | 无 Key；实测约 **5 次 / 10 秒 / IP**（`api.jup.ag` 无 Key 文档写 0.5 RPS） | `x-ratelimit-remaining`（实测 4）、`x-ratelimit-reset` | 应用只用它取 $V2EX 概览与 SOL 行情，45 秒缓存 → 每 isolate ≤2 次 / 45 秒 |
| GeckoTerminal / CoinGecko API v2 | CoinGecko 文档：Demo 套餐 **100 calls/min**，无 Key 为共享 IP 限流；GeckoTerminal 实测约 **5 次快速请求后 429**，无 `x-ratelimit-*` 响应头 | 无 | 仅作兜底；429 后必须冷却，否则每轮轮询都是 429 |
| Solana `api.mainnet-beta.solana.com` | 官方文档明示为共享公共节点、限流且不适合生产；实测响应头 `x-ratelimit-rps-limit=250`、`x-ratelimit-method-limit=150`、`x-ratelimit-conn-limit=40`、`tier=free`；短时间连续请求约 10–20 次即 429；Cloudflare Workers 出口直接返回 **403 `Your IP or provider is blocked`** | `x-ratelimit-rps-*`、`x-ratelimit-method-*`、`x-ratelimit-conn-*` | 第三备用节点 |
| `solana-rpc.publicnode.com` | 免费、由节点方按 IP / 负载限流；无固定额度与 `x-ratelimit-*` 响应头；Allnodes 付费 Token 可提高额度并开放归档；Workers 出口 `getHealth` 200 但 `getSignaturesForAddress` 常返回 **429 `Rate limit exceeded`** | 无 | 第二备用节点 |
| `api.zan.top/solana-mainnet` | ZAN 公共 Solana 节点，无 Key；Workers 出口实测签名列表与 `getTransaction` 均 200，延迟约 0.2–1.4 秒；公共额度仍有限，超限行为未在官方文档明确承诺 | 无 | **生产主节点**；由 Workers Cron 每 5 分钟同步一轮，每轮最多 1 次签名列表 + 25 笔新交易 |
| CoinPaprika | 免费 **20,000 次 / 月**；全局 **10 req/s / IP**；超限返回 429 / 402 | `ratelimit-limit`（实测 20000）、`ratelimit-remaining`、`ratelimit-reset` | 仅 Jupiter 失败时取 SOL 24h 统计，5 分钟缓存 |
| Kraken Spot REST | 调用计数器：Starter 上限 15，每秒衰减 0.33，每调用 +1（ledger/trades +2）；超限 `EAPI:Rate limit exceeded` | 无标准限流头 | SOL 现价第一兜底 |
| Coinbase Exchange REST | 公共端点 **10 req/s / IP**，允许突发到 15；超限 429 `Too Many Requests` | 无标准限流头 | SOL 现价第二兜底 |
| V2EX API 2.0 | **600 req / 小时 / IP**；响应头 `X-Rate-Limit-Limit` / `Reset` / `Remaining`（实测 remaining 596） | `X-Rate-Limit-*` | 慢速爬取器另有 180 秒批次间隔、每日预算与配额保护（见 README） |

### 10.2 策略与实现

1. **HTTP Provider 级冷却（`src/lib/market/http.ts`）**：`fetchJson` 收到 429 时按 `Retry-After`（缺省 30 秒）把该 provider 在 isolate 内冷却，收到 5xx 时按 10 秒（或缺省 10 秒）冷却，上限 15 分钟；冷却期内 `fetchJson` 直接抛出 `ProviderError`（带 `retryAfterMs`），不再发请求。调用方 `cached()` 因此直接返回未过期的 stale 缓存并给出提示，或由服务层切到下一兜底源；冷却结束自动恢复。普通 4xx 不冷却。`clearProviderCooldowns()` 供测试/运维重置。
2. **Solana RPC 节点级冷却（`src/lib/market/solana-rpc.ts`）**：每个 RPC URL 独立冷却——HTTP 429、JSON-RPC 错误码 429 / 含 rate limit 文案、5xx 分别冷却（`Retry-After` 或 30 秒 / 10 秒，上限 10 分钟）。`rpcCall` 先过滤掉冷却中的节点，当次请求内继续向下一个节点故障转移；如果所有节点都在冷却，直接失败（不发任何网络请求），cron 同步记录日志并在下一轮重试，已保存的 D1 快照不受影响；`clearRpcNodeCooldowns()` 用于测试。
3. **请求路径不调用 Solana RPC**：`/api/market` 与 SSR 只读取 D1 的每日 08:00 快照（isolate 内存缓存 5 分钟 + 并发去重），不会触发链上同步。链上同步由 Workers Cron 每 5 分钟执行一轮（见第 11 节），每轮最多 1 次 `getSignaturesForAddress` + `SOLANA_RPC_BATCH_SIZE`（默认 25）次 `getTransaction`，把上游请求固定在低频、可预测的节奏上。
4. **保留既有缓存与退避**：价格类 45 秒 TTL + 30 分钟 stale-on-error + 并发去重；SOL 统计兜底 5 分钟；绑定钱包查询 5 分钟 / 失败退避 60 秒；V2EX 慢速爬取器 180 秒批次间隔、401/403/429 退避与配额保护（cron 与访问触发共用 D1 `last_run_at` 占位）。客户端轮询间隔维持 30 秒，不直接请求任何上游。
5. **长区间按天累计（第 11 节）**：新增成交只重建受影响 UTC 日的钱包聚合；三个区间只在每天 08:00 边界从 `market_leaderboard_daily_stats` 的日桶求和并落库，当天其余请求只读 D1 / 内存快照；不一次性读取整个窗口的原始成交，也不为长周期额外调用任何外部接口。
6. **请求预算**：正常情况下每 45 秒 ≤2 次 Jupiter；Cron 每 5 分钟一轮，链上同步最多 26 次 RPC 子请求 + V2EX 爬取最多 4 次，合计 ≤30 次/调用；上游失败时优先命中缓存 / 兜底源，429 源在冷却期内零请求。

### 10.3 验证

- 新增 `http.test.ts`：429 按 `Retry-After` 冷却、冷却期内跳过请求且不影响其他 provider、无 `Retry-After` 默认 30 秒、5xx 10 秒、超长 `Retry-After` 封顶 15 分钟、4xx 不冷却、冷却到期恢复。
- `solana-rpc.test.ts`：429 节点在后续请求被跳过并遵守 `Retry-After`、到期恢复；全部节点冷却时直接失败且不再发网络请求。
- 全量 18 个测试文件、171 条用例通过；`npm run typecheck` 通过。

## 11. 日期区间龙虎榜：近 24 小时 / 7 天 / 1 个月（2026-12-25 晚，含后续调整）

### 11.1 需求与可行性

- 初始需求：龙虎榜支持近 24 小时、近 7 天、近 1 个月、近半年、近一年五个区间；如果长窗口会触发数据源限流，则改为每天早上 8 点统计。
- 后续调整：
  1. 不做实时同步：五个区间统一为每日 08:00 快照；
  2. 7 天 / 1 个月等长区间改为**按天累计**，不能一次性请求或汇总全部数据，避免触发上游 429；
  3. 时间维度只保留近 24 小时 / 近 7 天 / 近 1 个月，超出范围的数据不统计并从 D1 删除；
  4. 链上同步改为 **Workers Cron 定时执行**，不再依赖有人访问 `/api/market`。
- 历史深度实测（2026-12-25，经本地代理探测 `getSignaturesForAddress(pool, {limit: 1000})` 分页）：
  - `solana-rpc.publicnode.com`：只返回最近 **76 条签名 ≈ 1.2 天**（更早的被节点裁掉）；
  - `api.mainnet-beta.solana.com`：可翻到 **≥30,000 条签名**（最早至少 2026-05，且第 2–6 页是 12 月 9 日约 1.4 小时内 5,000 笔的密集成交），但逐笔 `getTransaction` 回填需要数千次请求，远超 Workers 免费子请求上限与时间预算，免费公共 RPC 也不允许这样跑。
- 结论：**长窗口不可能临时向上游拉取**；全部区间只基于 D1 中逐轮增量同步累积的按天聚合，在每天北京时间 **08:00** 结算一次快照。

### 11.2 设计

- **三个区间**（`src/lib/market/config.ts` 的 `LEADERBOARD_RANGES`）：`24h` 近 24 小时、`7d` 近 7 天、`30d` 近 1 个月，全部 `daily: true`；`180d` / `365d` 已移除，解析时按非法值回退到 `24h`。
- **按天累计**（`migrations/0005_market_leaderboard_daily_stats.sql`）：`market_leaderboard_daily_stats(pool_address, day_start, wallet_address, buy_volume_sol, sell_volume_sol, buy_count, sell_count, first_trade_at, last_trade_at, PRIMARY KEY(pool_address, day_start, wallet_address))`，按 `(pool_address, day_start)` 建索引。`insertTradeScans` 新增成交后只重算受影响的 UTC 日（通常 1 天，幂等 `DELETE` + `INSERT ... SELECT`）；迁移 `0005` 会从已有 `market_pool_trade_scans` 回填最近 31 天的日聚合。
- **数据保留与清理**：`TRADE_RETENTION_SECONDS = 31 天`（覆盖 30 天窗口 + 1 天缓冲）。每轮 cron 同步开始时清理：非成交标记 `24h + 1h` 前、原始成交与每日聚合 `31 天` 前、快照表中 `range_key` 不在 `24h/7d/30d` 的旧行；迁移 `0005` 同时删除 `range_key` 不在 `24h/7d/30d` 的旧快照以及超出 31 天的原始成交 / 日聚合。D1 不再保留半年 / 一年的过时数据。
- **08:00 边界**：北京时间固定 UTC+8 无夏令时，08:00 恰好等于 **00:00 UTC**，所以 `dailySnapshotBoundarySec(nowMs)` 就是当前 UTC 零点（`Math.floor(sec / 86400) * 86400`）。快照的 `as_of` 即该 UTC 零点的 ISO 字符串（页面上按北京时间显示为当天 08:00）。快照窗口取 UTC 日桶 `[asOf - windowSeconds, asOf)`（`block_time ∈ [asOf - 窗口, asOf)`）。
- **快照表**（`migrations/0004_market_leaderboard_snapshots.sql`）：`market_leaderboard_snapshots(pool_address, range_key, as_of, computed_at, payload, PRIMARY KEY(pool_address, range_key))`，每个主池 + 区间只保留最新一份快照。
- **快照内容与计价**：`payload` 是 `Leaderboard` JSON，金额以 **SOL 计价**；`buildLeaderboardFromTotals` 从日聚合汇总出的钱包总量构建三榜（Top 10、笔数、钱包数、覆盖时段固定在边界时刻）。读取时按**当前 SOL/USD** 统一缩放为 USD——排序完全不变（同一系数），金额与页面其他部分一样跟随行情。
- **触发方式**：
  - **Workers Cron（主）**：`src/worker.ts` 自定义入口包装 OpenNext 生成的 `.open-next/worker.js`，转发 `fetch` 并导出 `scheduled`；`wrangler.jsonc` 配置 `triggers.crons: ["*/5 * * * *"]`。每轮 `runScheduledMarketJob` 依次执行：① 限量链上同步（`runScheduledChainSync` → `syncPoolTrades`，1 次签名列表 + ≤25 笔新交易，新增成交只重建受影响 UTC 日，并清理过时数据）；② `ensureDailySnapshots` 检查并结算当前 08:00 边界快照；③ 运行一批 V2EX 慢速爬取（受 D1 `last_run_at` 3 分钟占位约束）。任一步失败只记日志，下一轮重试。
  - **请求惰性兜底**：`ensureDailySnapshots` 仍可由 08:00 后的首个请求触发（例如 cron 延迟时），但只读 `market_leaderboard_daily_stats` 的日聚合求和，不读原始成交、不调用 RPC；当天其余请求直接读快照（isolate 内存缓存 5 分钟，`cached()` 并发去重）。
- **历史是否完整**：`loadScanHistoryStart` 取该主池 D1 中最早一条记录（任意类型、`block_time > 0`）；`complete = historyFromSec <= windowStart`。刚部署 / 历史仍在累积时为 `false`，`meta.warnings` 提示「…龙虎榜的链上成交历史仍在累积（已覆盖 … 起），数据尚不完整。」。
- **RPC 节点顺序（2026-12-25 生产验证）**：Cloudflare Workers 出口请求 `solana-rpc.publicnode.com` 的 `getSignaturesForAddress` 返回 429、`api.mainnet-beta.solana.com` 返回 403 `Your IP or provider is blocked`，导致生产 Cron 链上同步失败；用临时 Worker 从 Cloudflare 出口实测 `api.zan.top/solana-mainnet` 的 `getSignaturesForAddress` / `getTransaction` 均正常，因此默认列表改为 **`api.zan.top`（主）→ `publicnode`（备）→ `mainnet-beta`（备）**；临时探测 Worker 验证后已删除。
- **接口**：`GET /api/market?range=7d`（`24h` / `30d`，缺省或未知值按 `24h`，`180d`/`365d` 视为未知值）；响应带 `meta.leaderboardRange`，`leaderboard` 带 `windowKey`、`asOf`、`daily`、`complete`。SSR 首页默认 `24h`。
- **降级**：所有区间都依赖 D1：未绑定 D1 / D1 读取失败 / 缺 SOL 价格 → `leaderboard: null` + warning；无捕获成交 → 空榜单 + warning；链上同步失败不影响已保存快照和 cron 中的快照结算（使用已有日聚合）。
- **前端**：龙虎榜卡片提供 `24 小时 / 7 天 / 1 个月` 三个区间标签（移动端 3 列等宽网格，无滚动条）；切换时 SWR 带旧数据等待新快照并显示「正在统计…」；展示「每日 08:00 统计」徽标、`本次截至 …（北京时间）`、覆盖时段与历史不完整提示；页脚 / 统计口径文案同步为三个区间。

### 11.3 验证与限制

- 本地验证：`npm run typecheck` 通过；`npm test` 18 个测试文件、171 条用例全部通过；`npm run cf:build` 成功生成 `.open-next/worker.js`；`npx wrangler deploy --dry-run` 成功打包自定义入口 `src/worker.ts`，`npx wrangler triggers deploy --dry-run` 显示 schedule `*/5 * * * *`。
- 新增 / 更新测试：
  - `leaderboard-snapshots.test.ts`：边界计算、三个区间标签与解析、按 UTC 日聚合构建 24h/7d/30d 快照、SOL→USD 缩放、缺失区间从日聚合补算、跨日覆盖、日聚合写入与读取；
  - `scheduled.test.ts`：无请求时 cron 完成同步 + 清理（31 天原始成交与日聚合）+ 快照结算 + V2EX 爬取；RPC 失败仍用已有日聚合结算；缺少 D1 绑定安全返回；
  - `chain-sync.test.ts`：Workers env 配置优先级、按配置的池 / RPC 发起同步、失败只记录日志；
  - `chain-leaderboard.test.ts`：成交保留与日聚合同步清理；
  - `service.test.ts`：请求只读 D1 不调用 RPC、三个区间独立窗口、历史不完整警告、D1 失败 / 未绑定 / 缺 SOL 价格降级、当日快照复用、mock 区间重标；
  - `leaderboard.test.ts` 等既有聚合 / 解析 / 缓存 / 爬取器用例保持通过。
- 限制：
  - 历史从部署 / 首次同步起累积——24 小时榜需 1 天、7 天榜需 7 天、1 个月榜需 30 天后 `complete: true`；
  - Cron 每 5 分钟一轮、每轮最多 25 笔新交易（约 7,200 笔/天）；若主池 24 小时新增成交长期超过这个速度，回填会滞后，超过 24 小时签名窗口的成交无法补抓；Cron 某轮失败 5 分钟后自动重试；生产主节点 `api.zan.top` 也是免费公共端点，若未来限流可通过 `SOLANA_RPC_URLS` 配置自己的免费节点（如 Helius）；
  - 08:00 边界前最后几分钟尚未同步入库的成交不会计入当日已固定的快照（仍保留在 D1，参与之后日期的 7 天 / 30 天窗口）；边界刚过时结算的 24 小时快照对应前一个完整 UTC 日；
  - 快照以 SOL 计价保存，USD 金额随当前 SOL 价格变化，但钱包排名固定在结算时刻。

## 12. V2EX 持有龙虎榜：绑定钱包 $V2EX 余额与每日 08:00 快照（2026-12-27）

### 12.1 需求与口径

- 需求：新增「V2EX 持有龙虎榜」，取持有 $V2EX 且已在 V2EX 绑定 Solana 钱包的前 10 名，展示钱包地址、V2EX 用户名、持有个数（$V2EX）与持有金额（按当前 $V2EX 价格折算的 USD，含 ≈ SOL 换算）。
- 更新节奏：与其他龙虎榜一致，**每天北京时间 08:00（= 00:00 UTC）结算一次快照**，当天复用；排名与持有数量固定在 08:00，USD / SOL 金额按当前价格折算。
- 统计范围：仅 D1 `v2ex_bound_wallets` 中由慢速爬取确认的「钱包 → V2EX 用户名」映射；未绑定钱包的用户不参与排名。
- 余额口径：$V2EX 是标准 SPL Token mint，每个持有者的余额都在其规范 **Associated Token Account (ATA)** 中。后台在本地按 Solana `findProgramAddress` 派生 ATA（seeds = `[owner, TOKEN_PROGRAM_ID, mint, bump]`，`bump` 从 255 递减，用 WebCrypto SHA-256 求 `sha256(seeds || bump || ASSOCIATED_TOKEN_PROGRAM_ID || "ProgramDerivedAddress")` 并做 ed25519 离曲线检查），再调用 `getAccountInfo(ata, { encoding: "jsonParsed", commitment: "finalized" })`，读取 `value.data.parsed.info.tokenAmount.uiAmount`（缺失时回退 `uiAmountString` 或 `amount / 10^decimals`）；账户不存在（`value: null`）或其他 mint 记 0。

### 12.2 公共 RPC 方法限制实测（2026-12-27）

- 原计划使用 `getTokenAccountsByOwner(owner, { mint }, { encoding: "jsonParsed", commitment: "finalized" })` 直接列出钱包的全部同 mint 代币账户，但实测：
  - `https://api.zan.top/solana-mainnet`（生产 Worker 出口可直连、链上同步主节点）：`getTokenAccountsByOwner`、`getTokenLargestAccounts`、`getMultipleAccounts` 均返回 JSON-RPC `-32012`（`not available for unregistered accounts`）；`getAccountInfo` 可正常调用。
  - `https://solana-rpc.publicnode.com`：索引类请求需要付费 token（`personal token` 限制）；`https://api.mainnet-beta.solana.com` 对索引类方法严格限流。
- 结论：只依赖 `getAccountInfo`（所有节点可用），本地派生 ATA 后读取单一账户余额；派生算法已用本地 D1 中真实绑定钱包对照链上 ATA 验证一致（owner、mint 与 `tokenAmount` 均匹配）。
- 副作用：只统计规范 ATA 中的余额；如果用户把 $V2EX 存在非规范代币账户（极少见），不会被计入。

### 12.3 实现与预算

- 迁移 `migrations/0006_v2ex_wallet_holdings.sql` 新建两张表：
  - `v2ex_wallet_holdings`：`wallet_address` 主键、`token_amount`（未成功获取为 `NULL`）、`fetched_at`（最近成功刷新）、`attempted_at`（最近尝试，成功或失败）、`updated_at`，按 `attempted_at` 建索引。
  - `market_holder_snapshots`：`mint` 主键、`as_of`（08:00 边界 ISO）、`computed_at`、`payload`（价格无关的 `HolderSnapshot` JSON：`entries[{rank,address,username,tokenAmount}]`、`boundWalletCount`、`holderCount`、`totalTokenAmount`、`balancesUpdatedAt`），每个代币保留最新一份。
- Workers Cron 每轮（`runScheduledMarketJob`，每 5 分钟）在交易快照结算之后、V2EX 爬取之前：
  1. `runScheduledHolderSync` → `syncBoundWalletBalances`：清理已不在 `v2ex_bound_wallets` 的余额行；从 `v2ex_bound_wallets LEFT JOIN v2ex_wallet_holdings` 按 `COALESCE(attempted_at, '') ASC, wallet_address ASC` 取至多 `SOLANA_HOLDER_BATCH_SIZE`（默认 10，上限 30）个钱包（新绑定 / 从未检查优先，其次最久未检查）；以并发 3 派生 ATA 并调用 `getAccountInfo`（复用 `rpcCall` 的节点故障转移与 429 / 5xx 冷却）；成功 `UPSERT` 余额与 `fetched_at` / `attempted_at`，失败只更新 `attempted_at`（保留旧余额，轮转到后面重试），单个钱包失败不影响同批其他钱包。
  2. `ensureHolderSnapshot(db, mint, nowMs)`：检查 `market_holder_snapshots` 是否已有 `as_of === 当前 08:00 边界` 的快照；缺失则从 `v2ex_bound_wallets LEFT JOIN v2ex_wallet_holdings` 读取正余额钱包，按余额降序（并列按地址）取前 10，写入价格无关快照并 `UPSERT`（`mint` 冲突时覆盖）；当天后续调用直接复用，下个 08:00 边界重新结算。**首次上线保护**：只有当所有绑定钱包都至少被尝试检查过一次（`attempted_at IS NOT NULL`，成功或失败均可）时才冻结并落库快照；此前请求按当前已缓存余额动态计算（仍是 5 分钟 isolate 缓存），避免余额缓存还是空表时首个请求把空榜冻结一整天。
- 请求路径（`/api/market`、SSR）只读 `market_holder_snapshots`（缺失时按同一逻辑惰性结算并落库，isolate 内存缓存 5 分钟 + 并发去重），再用当前 $V2EX 价格（与 SOL 价格）把 `tokenAmount` 折算为 `valueUsd` / `valueSol` / `totalValueUsd`；不查余额表、不调用任何 RPC。
- 每轮新增 RPC 请求最多 `SOLANA_HOLDER_BATCH_SIZE`（默认 10）次 `getAccountInfo`，加上链上同步的 1 次签名列表 + ≤25 笔新交易，每轮 ≤40 次子请求，仍在 Workers 免费 50 次/调用上限内；持有榜快照每天仅 1 行写入，请求读取 1 行（命中 isolate 缓存时 0 行）。

### 12.4 降级与验证

- 未绑定 D1 / D1 读取失败：`holders: null` 并在 `meta.warnings` 提示，页面持有榜显示不可用；价格与交易龙虎榜不受影响。尚未成功同步过余额的绑定钱包只计入 `boundWalletCount`，不显示在榜单。
- 余额刷新失败保留上一次成功获取的余额；RPC 节点冷却期间下一轮自动恢复。
- 测试：`holders.test.ts`（价格无关快照聚合 / 并列 / 限额 / 空表、按当前价格折算、D1 08:00 快照落库与当天冻结 / 次日重算、5 分钟 isolate 缓存、批量轮转、ATA 余额读取、失败保留旧余额、孤儿清理、定时器包装）、`solana-rpc.test.ts`（已知 owner + mint → ATA 向量、`parseTokenAccountInfo`、`getAccountInfo` 参数与空账户）、`service.test.ts`（D1 快照按当前价格折算、未绑定 D1 / D1 失败降级）、`scheduled.test.ts`（Cron 刷新余额、结算并写入持有快照）、`mock.test.ts`（演示持有榜）。
