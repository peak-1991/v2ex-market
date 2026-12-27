-- V2EX 持有龙虎榜：绑定钱包的 $V2EX 余额缓存 + 每日 08:00 快照（Cloudflare D1）
--
-- 1. v2ex_wallet_holdings：后台 Cron 每轮通过 Solana RPC（getAccountInfo 读取
--    派生出的 Associated Token Account）限量刷新最久未检查的绑定钱包余额
--    （v2ex_bound_wallets），请求路径不调用任何 RPC。
--      token_amount IS NULL：尚未成功获取过余额（新绑定 / 刷新失败且无历史数据）；
--      fetched_at：最近一次成功获取余额的时间；
--      attempted_at：最近一次尝试（成功或失败），用于轮转选中最久未检查的钱包。
CREATE TABLE IF NOT EXISTS v2ex_wallet_holdings (
  wallet_address TEXT PRIMARY KEY NOT NULL,
  token_amount REAL,
  fetched_at TEXT,
  attempted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_v2ex_wallet_holdings_attempted
  ON v2ex_wallet_holdings (attempted_at);

-- 2. market_holder_snapshots：持有龙虎榜每日北京时间 08:00（= UTC 00:00）结算一次
--    的前 10 名快照（只保存用户名 / 钱包地址 / $V2EX 持有数量等价格无关数据），
--    当天其余请求直接复用，读取时再按当前 $V2EX 与 SOL 价格折算 USD / SOL。
--    每个代币保留最新一份快照。
CREATE TABLE IF NOT EXISTS market_holder_snapshots (
  mint TEXT PRIMARY KEY NOT NULL,
  as_of TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  payload TEXT NOT NULL
);
