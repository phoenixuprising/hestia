CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS account_encryption_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS account_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK(json_valid(content))
) STRICT;

CREATE TABLE IF NOT EXISTS circles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  workspace TEXT NOT NULL CHECK(json_valid(workspace))
) STRICT;

CREATE TABLE IF NOT EXISTS circle_settings (
  circle_id TEXT PRIMARY KEY REFERENCES circles(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK(json_valid(content))
) STRICT;

CREATE TABLE IF NOT EXISTS members (
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('organizer', 'member')),
  PRIMARY KEY (circle_id, user_id)
) STRICT;

CREATE INDEX IF NOT EXISTS members_by_user ON members(user_id);

CREATE TABLE IF NOT EXISTS member_profiles (
  circle_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  content TEXT NOT NULL CHECK(json_valid(content)),
  PRIMARY KEY (circle_id, user_id),
  FOREIGN KEY (circle_id,user_id) REFERENCES members(circle_id,user_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS circle_key_grants (
  circle_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  wrapped_key TEXT NOT NULL,
  PRIMARY KEY (circle_id, user_id, epoch),
  FOREIGN KEY (circle_id, user_id) REFERENCES members(circle_id, user_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('organizer', 'member')),
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS publications (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  UNIQUE(circle_id, record_id)
) STRICT;

CREATE TABLE IF NOT EXISTS invite_key_packets (
  invite_id TEXT PRIMARY KEY REFERENCES invites(id) ON DELETE CASCADE,
  packet TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS publications_by_date ON publications(date, id) WHERE date<>'';
