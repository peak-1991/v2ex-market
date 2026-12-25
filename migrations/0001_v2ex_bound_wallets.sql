-- V2EX 绑定钱包映射 + 慢速爬取队列（Cloudflare D1）

-- 已确认绑定 Solana 钱包的 V2EX 用户（用于和龙虎榜钱包地址比对展示用户名）。
CREATE TABLE IF NOT EXISTS v2ex_bound_wallets (
  wallet_address TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'member-page',
  first_seen_at TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_v2ex_bound_wallets_username
  ON v2ex_bound_wallets (username);

-- 从 V2EX API 发现、等待慢速检查主页的用户队列。
CREATE TABLE IF NOT EXISTS v2ex_wallet_crawl_members (
  username TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'bound', 'unbound', 'failed')),
  wallet_address TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'member-page',
  discovered_from TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_v2ex_wallet_crawl_members_queue
  ON v2ex_wallet_crawl_members (status, priority DESC, created_at);

-- 爬取节流状态（上次运行时间、退避截止时间、分页游标、配额保护等）。
CREATE TABLE IF NOT EXISTS v2ex_crawl_state (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
