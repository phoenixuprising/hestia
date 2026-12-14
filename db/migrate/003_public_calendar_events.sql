CREATE TABLE public_calendar_events (
  id TEXT PRIMARY KEY NOT NULL,
  feed_id TEXT NOT NULL REFERENCES calendar_feeds(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  date TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE (feed_id, event_key)
);
CREATE INDEX public_calendar_events_page ON public_calendar_events(date,id);
CREATE INDEX public_calendar_events_expiry ON public_calendar_events(expires_at);
