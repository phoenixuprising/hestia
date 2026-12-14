ALTER TABLE calendar_feeds ADD COLUMN last_check_status TEXT NOT NULL DEFAULT 'success' CHECK (last_check_status IN ('success', 'failed', 'checking'));
ALTER TABLE calendar_feeds ADD COLUMN last_due_at BIGINT;
CREATE INDEX calendar_feeds_due_order ON calendar_feeds(next_refresh_at,id);
