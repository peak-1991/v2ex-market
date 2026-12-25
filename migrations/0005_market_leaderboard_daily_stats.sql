-- 龙虎榜每日累计统计：按 UTC 日（= 北京时间 08:00 边界）和钱包地址
-- 汇总主池成交（以 SOL 计价），后台同步新增成交时只重建受影响的那一天。
-- 长期区间（7 天 / 1 个月）在每天 08:00 直接累加按天聚合结果，不再一次性
-- 读取整个窗口的原始成交。
CREATE TABLE IF NOT EXISTS market_leaderboard_daily_stats (
  pool_address TEXT NOT NULL,
  day_start INTEGER NOT NULL,
  wallet_address TEXT NOT NULL,
  buy_volume_sol REAL NOT NULL DEFAULT 0,
  sell_volume_sol REAL NOT NULL DEFAULT 0,
  buy_count INTEGER NOT NULL DEFAULT 0,
  sell_count INTEGER NOT NULL DEFAULT 0,
  first_trade_at INTEGER NOT NULL DEFAULT 0,
  last_trade_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (pool_address, day_start, wallet_address)
);

CREATE INDEX IF NOT EXISTS idx_market_leaderboard_daily_stats_window
  ON market_leaderboard_daily_stats (pool_address, day_start);

-- 从迁移前已缓存的原始成交回填最近 31 天（只保留当前支持的 24h / 7d / 30d）。
INSERT OR REPLACE INTO market_leaderboard_daily_stats
  (pool_address, day_start, wallet_address, buy_volume_sol, sell_volume_sol,
   buy_count, sell_count, first_trade_at, last_trade_at)
SELECT
  pool_address,
  (block_time / 86400) * 86400 AS day_start,
  wallet_address,
  SUM(CASE WHEN side = 'buy' THEN quote_amount_sol ELSE 0 END) AS buy_volume_sol,
  SUM(CASE WHEN side = 'sell' THEN quote_amount_sol ELSE 0 END) AS sell_volume_sol,
  SUM(CASE WHEN side = 'buy' THEN 1 ELSE 0 END) AS buy_count,
  SUM(CASE WHEN side = 'sell' THEN 1 ELSE 0 END) AS sell_count,
  MIN(block_time) AS first_trade_at,
  MAX(block_time) AS last_trade_at
FROM market_pool_trade_scans
WHERE is_trade = 1
  AND block_time >= unixepoch() - 31 * 86400
  AND wallet_address IS NOT NULL
  AND wallet_address != ''
  AND side IN ('buy', 'sell')
GROUP BY pool_address, day_start, wallet_address;

-- 不再统计半年 / 一年区间：删除对应快照与超出 31 天的过时数据。
DELETE FROM market_leaderboard_snapshots
WHERE range_key NOT IN ('24h', '7d', '30d');

DELETE FROM market_pool_trade_scans
WHERE is_trade = 1 AND block_time < unixepoch() - 31 * 86400;

DELETE FROM market_pool_trade_scans
WHERE is_trade = 0 AND block_time < unixepoch() - 86400 - 3600;

DELETE FROM market_leaderboard_daily_stats
WHERE day_start < unixepoch() - 31 * 86400;
