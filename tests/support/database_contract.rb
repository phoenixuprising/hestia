require_relative "../../config/application"
File.umask(0o077)
Rails.application.initialize!
config = ActiveRecord::Base.connection_db_config
FileUtils.mkdir_p(File.dirname(config.database)) if config.adapter == "sqlite3"
Database.prepare!

Database.write do |db|
  value = "fixture ' ? ; -- value"
  raise "Parameter binding failed" unless db.get_first_value("SELECT ? AS value", [value]) == value
  raise "SQL literal changed" unless db.get_first_row("SELECT '?' AS literal, CAST(? AS BIGINT) AS value", [7]) == { "literal" => "?", "value" => 7 }
  db.execute("INSERT INTO users VALUES (?,?,?,?)", ["fixture-owner", "fixture-owner", value, "fixture-hash"])
  db.execute("INSERT INTO circles VALUES (?,?,?,?)", ["fixture-circle", "Synthetic circle", "UTC", '{"records":[],"messages":[],"commitments":[]}'])
  db.execute("INSERT INTO members VALUES (?,?,'organizer')", ["fixture-circle", "fixture-owner"])
  db.execute("INSERT INTO sessions VALUES (?,?,?)", ["fixture-session", "fixture-owner", 2_000_000_000_123])
  raise "64-bit timestamp changed" unless db.get_first_value("SELECT expires_at FROM sessions") == 2_000_000_000_123
  db.execute("INSERT INTO invites VALUES (?,?,?,? ,?)", ["fixture-invite", "synthetic-invite-hash", "fixture-circle", "member", 2_000_000_000_456])
  db.execute("INSERT INTO publications VALUES (?,?,?,?,?,?,?,?)", ["fixture-listing", "fixture-circle", "fixture-record", "events", "Fixture café & aid", "Public fixture", "2027-12-01", "12:30"])
end

begin
  Database.write do |db|
    db.execute("INSERT INTO users VALUES (?,?,?,?)", ["rolled-back", "rolled-back", "Member", "fixture-hash"])
    raise ArgumentError, "intentional rollback"
  end
rescue ArgumentError
end
Database.with_connection { |db| raise "Rollback failed" if db.get_first_value("SELECT 1 FROM users WHERE id='rolled-back'") }

begin
  Database.write do |db|
    db.execute_batch("CREATE TABLE failed_migration_fixture (id TEXT PRIMARY KEY);")
    db.execute("INSERT INTO hestia_schema_migrations VALUES ('failed_migration_fixture')")
    raise ArgumentError, "intentional migration rollback"
  end
rescue ArgumentError
end
ActiveRecord::Base.connection_pool.with_connection do |connection|
  raise "Migration DDL rollback failed" if connection.table_exists?("failed_migration_fixture")
end
Database.with_connection { |db| raise "Migration version rollback failed" if db.get_first_value("SELECT 1 FROM hestia_schema_migrations WHERE version='failed_migration_fixture'") }

begin
  Database.write { |db| db.execute("INSERT INTO members VALUES ('fixture-circle','missing','member')") }
  raise "Foreign key was not enforced"
rescue ActiveRecord::InvalidForeignKey
end
begin
  Database.write { |db| db.execute("UPDATE circles SET workspace='not-json'") }
  raise "JSON constraint was not enforced"
rescue ActiveRecord::StatementInvalid
end

Database.write do |db|
  db.execute("INSERT INTO users VALUES ('cascade-user','cascade-user','Member','')")
  db.execute("INSERT INTO members VALUES ('fixture-circle','cascade-user','member')")
  db.execute("DELETE FROM users WHERE id='cascade-user'")
  raise "Affected row count changed" unless db.changes == 1
  raise "Cascade failed" if db.get_first_value("SELECT 1 FROM members WHERE user_id='cascade-user'")
end
Database.prepare!
Database.with_connection { |db| raise "Migration rerun changed data" unless db.get_first_value("SELECT count(*) FROM users") == 1 }
Database.write { |db| db.execute("INSERT INTO hestia_schema_migrations VALUES ('999_future_fixture')") }
begin
  Database.prepare!
  raise "Unknown future migration was accepted"
rescue ArgumentError => error
  raise unless error.message.include?("migrations unknown")
end
Database.write { |db| db.execute("DELETE FROM hestia_schema_migrations WHERE version='999_future_fixture'") }
Database.prepare!
puts "Backend contract passed."
