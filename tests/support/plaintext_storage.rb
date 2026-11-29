require_relative "../../config/application"
File.umask(0o077)
Rails.application.initialize!

mode = ARGV.fetch(0)
if mode == "fresh"
  2.times { Database.prepare! }
  Database.with_connection do |db|
    raise "Wrong baseline" unless db.execute("SELECT version FROM hestia_schema_migrations").pluck("version") == ["001_plaintext"]
  end
else
  Database.write do |db|
    db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, content TEXT NOT NULL)")
    db.execute("INSERT INTO users VALUES ('synthetic-account','synthetic-preserved-content')") unless %w[empty-unversioned empty-encrypted].include?(mode)
    if %w[tracked empty-encrypted unknown-version].include?(mode)
      db.execute("CREATE TABLE hestia_schema_migrations (version TEXT PRIMARY KEY NOT NULL)")
      db.execute("INSERT INTO hestia_schema_migrations VALUES (?)", [mode == "tracked" ? "001_initial" : "001_plaintext"])
      db.execute("INSERT INTO hestia_schema_migrations VALUES ('999_future')") if mode == "unknown-version"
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
      raise unless error.message.include?(mode == "unknown-version" ? "migrations unknown" : "requires a fresh plaintext database")
    end
    raise "Existing database changed" unless snapshot.call == before
  end
end
puts "Plaintext storage contract passed: #{mode}."
