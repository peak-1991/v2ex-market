-- 龙虎榜链上成交增量同步缓存（Cloudflare D1）

-- 每一条已通过 Solana RPC 检查过的主池签名对应一行：
--   is_trade = 1 时记录钱包、方向与 V2EX / SOL 成交数量；
--   is_trade = 0 表示该签名不是主池成交（如手续费提取、流动性存取、失败交易），
--   仅用于避免重复请求 getTransaction。
CREATE TABLE IF NOT EXISTS market_pool_trade_scans (
  pool_address TEXT NOT NULL,
  signature TEXT NOT NULL,
  block_time INTEGER,
  is_trade INTEGER NOT NULL DEFAULT 0 CHECK (is_trade IN (0, 1)),
  wallet_address TEXT,
  side TEXT CHECK (side IN ('buy', 'sell')),
  base_amount REAL,
  quote_amount_sol REAL,
  scanned_at TEXT NOT NULL,
  PRIMARY KEY (pool_address, signature)
);

-- 按主池 + 时间窗口读取已同步成交 / 已扫描签名。
CREATE INDEX IF NOT EXISTS idx_market_pool_trade_scans_window
  ON market_pool_trade_scans (pool_address, block_time);
