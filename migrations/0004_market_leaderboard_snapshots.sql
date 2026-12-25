-- 龙虎榜长周期每日快照（Cloudflare D1）

-- 近 7 天 / 近 1 个月 / 近半年 / 近一年榜单每天北京时间 08:00（= UTC 00:00）
-- 结算一次：统计截至该时刻的窗口成交并保存结果，当天其余请求直接读快照，
-- 避免每次轮询都重算长窗口，也不再额外请求任何上游接口。
-- 每个主池 + 周期保留最新一份快照；payload 为 JSON（金额以 SOL 计价，
-- 读取时按当前 SOL/USD 折算为 USD，因此排序稳定、金额随行情更新）。
CREATE TABLE IF NOT EXISTS market_leaderboard_snapshots (
  pool_address TEXT NOT NULL,
  range_key TEXT NOT NULL,
  as_of TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (pool_address, range_key)
);
