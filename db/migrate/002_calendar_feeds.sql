CREATE TABLE calendar_feeds (
  id TEXT PRIMARY KEY NOT NULL,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  config TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  generation INTEGER NOT NULL DEFAULT 1,
  refresh_attempt INTEGER NOT NULL DEFAULT 0,
  next_refresh_at BIGINT,
  last_attempt_at BIGINT,
  last_success_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX calendar_feeds_circle ON calendar_feeds(circle_id);
CREATE INDEX calendar_feeds_due ON calendar_feeds(next_refresh_at);
