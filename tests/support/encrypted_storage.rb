require_relative "../../config/application"
File.umask(0o077)
Rails.application.initialize!

mode = ARGV.fetch(0)
if %w[fresh upgrade].include?(mode)
  previous_workspace = nil
  if mode == "upgrade"
    StorageEncryption.prepare!
    Database.write do |db|
      db.execute("CREATE TABLE hestia_schema_migrations (version TEXT PRIMARY KEY NOT NULL)")
      db.execute("CREATE TABLE hestia_storage_key (id INTEGER PRIMARY KEY CHECK(id=1), verifier TEXT NOT NULL)")
      db.execute("INSERT INTO hestia_storage_key (id,verifier) VALUES (1,?)", [StorageEncryption.encrypt(Database::KEY_CHECK, "key check")])
      baseline = db.adapter == "PostgreSQL" ? "db/schema.postgresql.sql" : "db/schema.sql"
      db.execute_batch(Rails.root.join(baseline).read)
      db.execute("INSERT INTO hestia_schema_migrations VALUES (?)", [Database::BASELINE])
      CircleStore.new(db).insert("synthetic-preserved-circle", "Synthetic circle", "UTC", { "synthetic" => [] })
      previous_workspace = db.get_first_value("SELECT workspace FROM circles WHERE id='synthetic-preserved-circle'")
    end
  end
  2.times { Database.prepare! }
  Database.with_connection do |db|
    raise "Wrong baseline" unless db.execute("SELECT version FROM hestia_schema_migrations ORDER BY version").pluck("version") == ["001_encrypted", "002_calendar_feeds", "003_public_calendar_events", "004_calendar_feed_refresh"]
    if mode == "upgrade"
      raise "Existing encrypted workspace changed" unless db.get_first_value("SELECT workspace FROM circles WHERE id='synthetic-preserved-circle'") == previous_workspace
      raise "Feed table missing" unless db.get_first_value("SELECT count(*) FROM calendar_feeds") == 0
    end
  end
else
  if %w[wrong-key unknown-version].include?(mode)
    Database.prepare!
  end
  Database.write do |db|
    if mode == "wrong-key"
      path = ENV.fetch("HESTIA_STORAGE_KEY_FILE") + ".wrong"
      File.write(path, SecureRandom.hex(32))
      ENV["HESTIA_STORAGE_KEY_FILE"] = path
      next
    elsif mode == "unknown-version"
      db.execute("INSERT INTO hestia_schema_migrations VALUES ('999_future')")
      next
    elsif mode == "missing-key"
      ENV.delete("HESTIA_STORAGE_KEY_FILE")
      next
    end
    db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, content TEXT NOT NULL)")
    db.execute("INSERT INTO users VALUES ('synthetic-account','synthetic-preserved-content')") unless %w[empty-unversioned empty-encrypted].include?(mode)
    if %w[tracked empty-encrypted plaintext].include?(mode)
      db.execute("CREATE TABLE hestia_schema_migrations (version TEXT PRIMARY KEY NOT NULL)")
      db.execute("INSERT INTO hestia_schema_migrations VALUES (?)", [mode == "tracked" ? "001_initial" : "001_plaintext"])
    end
    if mode == "empty-encrypted" || mode == "untracked-encrypted"
      db.execute("CREATE TABLE account_encryption_keys (user_id TEXT PRIMARY KEY, public_key TEXT NOT NULL)")
    end
  end
  snapshot = lambda do
    ActiveRecord::Base.connection_pool.with_connection do |connection|
      db = Database::Connection.new(connection)
      connection.tables.sort.to_h do |table|
        columns = connection.columns(table).map { |column| [column.name, column.sql_type, column.null, column.default] }
        rows = db.execute("SELECT * FROM #{connection.quote_table_name(table)}").sort_by(&:to_json)
        [table, [columns, rows]]
      end
    end
  end
  before = snapshot.call
  2.times do
    begin
      Database.prepare!
      raise "Incompatible storage accepted"
    rescue ArgumentError => error
      expected = case mode
      when "unknown-version" then "migrations unknown"
      when "wrong-key" then "does not unlock this database"
      when "missing-key" then "must contain a 32-byte key"
      else "requires a fresh encrypted database"
      end
      raise unless error.message.include?(expected)
    end
    raise "Existing database changed" unless snapshot.call == before
  end
end
puts "Encrypted storage contract passed: #{mode}."
