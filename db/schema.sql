CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle_lookup TEXT UNIQUE NOT NULL,
  handle TEXT NOT NULL CHECK(substr(handle,1,3)='v1.'),
  name TEXT NOT NULL CHECK(substr(name,1,3)='v1.'),
  password TEXT NOT NULL CHECK(substr(password,1,3)='v1.')
) STRICT;

CREATE TABLE IF NOT EXISTS circles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(substr(name,1,3)='v1.'),
  time_zone TEXT NOT NULL CHECK(substr(time_zone,1,3)='v1.'),
  workspace TEXT NOT NULL CHECK(substr(workspace,1,3)='v1.')
) STRICT;

CREATE TABLE IF NOT EXISTS members (
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(substr(role,1,3)='v1.'),
  PRIMARY KEY (circle_id, user_id)
) STRICT;

CREATE INDEX IF NOT EXISTS members_by_user ON members(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(substr(role,1,3)='v1.'),
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS publications (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  date TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(substr(payload,1,3)='v1.'),
  UNIQUE(circle_id, record_id)
) STRICT;

CREATE INDEX IF NOT EXISTS publications_by_date ON publications(date, id) WHERE date<>'';
