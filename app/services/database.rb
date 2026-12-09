module Database
  WRITE_LOCK = 1_213_385_556
  BASELINE = "001_encrypted".freeze
  KEY_CHECK = "Hestia storage key".freeze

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
    StorageEncryption.prepare!
    config = ActiveRecord::Base.connection_db_config
    FileUtils.mkdir_p(File.dirname(config.database)) if config.adapter == "sqlite3"
    write do |db|
      tables = db.execute(db.adapter == "PostgreSQL" ?
        "SELECT tablename AS name FROM pg_tables WHERE schemaname=current_schema()" :
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck("name")
      versions = tables.include?("hestia_schema_migrations") ? db.execute("SELECT version FROM hestia_schema_migrations").pluck("version") : []
      if tables.any? && !versions.include?(BASELINE)
        raise ArgumentError, "Incompatible database: this version requires a fresh encrypted database. Configure a separate empty database."
      end

      baseline = db.adapter == "PostgreSQL" ? "db/schema.postgresql.sql" : "db/schema.sql"
      migrations = [[BASELINE, Rails.root.join(baseline)]]
      Rails.root.glob("db/migrate/*.sql").sort.each do |path|
        migrations << [path.basename(".sql").to_s, path]
      end
      raise ArgumentError, "Database has migrations unknown to this Hestia version." unless (versions - migrations.map(&:first)).empty?
      if tables.empty?
        db.execute("CREATE TABLE hestia_schema_migrations (version TEXT PRIMARY KEY NOT NULL)")
        db.execute("CREATE TABLE hestia_storage_key (id INTEGER PRIMARY KEY CHECK(id=1), verifier TEXT NOT NULL)")
        db.execute("INSERT INTO hestia_storage_key (id,verifier) VALUES (1,?)", [StorageEncryption.encrypt(KEY_CHECK, "key check")])
      else
        verifier = db.get_first_value("SELECT verifier FROM hestia_storage_key WHERE id=1")
        raise StorageEncryption::Invalid unless StorageEncryption.decrypt(verifier, "key check") == KEY_CHECK
      end
      migrations.each do |version, file|
        next if versions.include?(version)
        db.execute_batch(file.read)
        db.execute("INSERT INTO hestia_schema_migrations (version) VALUES (?)", [version])
      end
    end
  rescue StorageEncryption::Invalid
    raise ArgumentError, "HESTIA_STORAGE_KEY_FILE does not unlock this database."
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
