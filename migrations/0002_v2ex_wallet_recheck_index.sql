-- Speed up stale-member recheck queries (WHERE status = 'unbound'/'bound' AND checked_at <= ?)
-- so each crawl batch only scans rows that are actually due for recheck.
CREATE INDEX IF NOT EXISTS idx_v2ex_wallet_crawl_members_recheck
  ON v2ex_wallet_crawl_members (status, checked_at);
