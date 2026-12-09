require_relative "../../config/application"
File.umask(0o077)
Rails.application.initialize!
config = ActiveRecord::Base.connection_db_config
FileUtils.mkdir_p(File.dirname(config.database)) if config.adapter == "sqlite3"
Database.prepare!
PluginCatalog.prepare!

Database.write do |db|
  value = "fixture ' ? ; -- value"
  raise "Parameter binding failed" unless db.get_first_value("SELECT ? AS value", [value]) == value
  raise "SQL literal changed" unless db.get_first_row("SELECT '?' AS literal, CAST(? AS BIGINT) AS value", [7]) == { "literal" => "?", "value" => 7 }
  accounts = AccountStore.new(db)
  circles = CircleStore.new(db)
  owner_id = accounts.create("fixture-owner", value, "fixture-hash")
  circles.insert("fixture-circle", "Synthetic circle", "UTC", Workspace.empty)
  circles.add_member("fixture-circle", owner_id, "organizer")
  db.execute("INSERT INTO sessions VALUES (?,?,?)", ["fixture-session", owner_id, 2_000_000_000_123])
  raise "64-bit timestamp changed" unless db.get_first_value("SELECT expires_at FROM sessions") == 2_000_000_000_123
  circles.new_invite("fixture-circle", { "role" => "member" })
  PublicationStore.new(db).publish("fixture-circle", "fixture-record", "events",
    { "title" => "Fixture café & aid", "summary" => "Public fixture", "date" => "2027-12-01", "time" => "12:30" })

  raw = db.get_first_row("SELECT * FROM users WHERE id=?", [owner_id])
  raise "Clear account fields at rest" unless %w[handle name password].all? { |field| raw.fetch(field).start_with?("v1.") }
  raise "Account fields failed to round trip" unless accounts.user_view(owner_id).fetch(:account).fetch("name") == value
  begin
    StorageEncryption.decrypt(raw.fetch("name"), "users", "wrong-owner", "name")
    raise "Ciphertext could be moved to another account"
  rescue StorageEncryption::Invalid
  end
end

begin
  Database.write do |db|
    AccountStore.new(db).create("rolled-back", "Member", "fixture-hash")
    raise ArgumentError, "intentional rollback"
  end
rescue ArgumentError
end
Database.with_connection { |db| raise "Rollback failed" if AccountStore.new(db).find("rolled-back") }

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
  Database.write { |db| CircleStore.new(db).add_member("fixture-circle", "missing", "member") }
  raise "Foreign key was not enforced"
rescue ActiveRecord::InvalidForeignKey
end
begin
  Database.write { |db| db.execute("UPDATE circles SET workspace='plaintext-fixture'") }
  raise "Ciphertext constraint was not enforced"
rescue ActiveRecord::StatementInvalid
end

Database.write do |db|
  id = AccountStore.new(db).create("cascade-user", "Member", "")
  CircleStore.new(db).add_member("fixture-circle", id, "member")
  db.execute("DELETE FROM users WHERE id=?", [id])
  raise "Affected row count changed" unless db.changes == 1
  raise "Cascade failed" if db.get_first_value("SELECT 1 FROM members WHERE user_id=?", [id])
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
