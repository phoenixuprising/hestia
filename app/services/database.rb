module Database
  WRITE_LOCK = 1_213_385_556

  class Connection
    attr_reader :changes, :adapter

    def initialize(connection)
      @connection = connection
      @adapter = connection.adapter_name
    end

    def execute(sql, values = [])
      index = 0
      statement = sql.gsub(/'(?:''|[^'])*'|"(?:""|[^"])*"|(\?)/) do |part|
        if Regexp.last_match(1)
          index += 1
          adapter == "PostgreSQL" ? "$#{index}" : "?"
        else
          part
        end
      end
      raise ArgumentError, "Incorrect number of SQL parameters." unless index == values.length
      binds = values.map { |value| ActiveRecord::Relation::QueryAttribute.new(nil, value, ActiveRecord::Type::Value.new) }
      result = @connection.exec_query(statement, "Hestia", binds)
      @changes = result.affected_rows
      result.to_a
    end

    def get_first_row(sql, values = []) = execute(sql, values).first
    def get_first_value(sql, values = []) = get_first_row(sql, values)&.values&.first

    def execute_batch(sql)
      if adapter == "SQLite"
        @connection.raw_connection.execute_batch(sql)
      else
        @connection.execute(sql)
      end
    end

    def transaction(mode = :immediate)
      if adapter == "SQLite"
        if mode == :deferred
          @connection.raw_connection.transaction(:deferred) { yield }
        else
          @connection.transaction { yield }
        end
      else
        isolation = mode == :deferred ? :repeatable_read : :read_committed
        @connection.transaction(isolation: isolation) do
          execute("SELECT 1 FROM pg_advisory_xact_lock(?)", [WRITE_LOCK]) unless mode == :deferred
          yield
        end
      end
    end
  end

  def self.prepare!
    config = ActiveRecord::Base.connection_db_config
    FileUtils.mkdir_p(File.dirname(config.database)) if config.adapter == "sqlite3"
    write do |db|
      tables = db.execute(db.adapter == "PostgreSQL" ?
        "SELECT tablename AS name FROM pg_tables WHERE schemaname=current_schema()" :
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck("name")
      versions = tables.include?("hestia_schema_migrations") ? db.execute("SELECT version FROM hestia_schema_migrations").pluck("version") : []
      encrypted = %w[account_encryption_keys account_profiles member_profiles circle_settings circle_key_grants invite_key_packets]
      if (tables & encrypted).any? || (tables.any? && !versions.include?("001_plaintext"))
        raise ArgumentError, "Incompatible database: this version requires a fresh plaintext database. Existing data was not converted or deleted; preserve it and configure a separate database."
      end
      db.execute("CREATE TABLE IF NOT EXISTS hestia_schema_migrations (version TEXT PRIMARY KEY NOT NULL)")
      baseline = db.adapter == "PostgreSQL" ? "db/schema.postgresql.sql" : "db/schema.sql"
      migrations = [["001_plaintext", Rails.root.join(baseline)]]
      Rails.root.glob("db/migrate/*.sql").sort.each do |path|
        migrations << [path.basename(".sql").to_s, path]
      end
      applied = db.execute("SELECT version FROM hestia_schema_migrations").pluck("version")
      raise ArgumentError, "Database has migrations unknown to this Hestia version." unless (applied - migrations.map(&:first)).empty?
      migrations.each do |version, file|
        next if applied.include?(version)
        db.execute_batch(file.read)
        db.execute("INSERT INTO hestia_schema_migrations (version) VALUES (?)", [version])
      end
    end
  end

  def self.with_connection
    ActiveRecord::Base.connection_pool.with_connection do |connection|
      yield Connection.new(connection)
    end
  end

  def self.write
    with_connection do |db|
      result = nil
      db.transaction(:immediate) { result = yield db }
      result
    end
  end
end
