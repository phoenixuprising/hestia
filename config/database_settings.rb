module DatabaseSettings
  def self.load(root, env = ENV)
    if %w[DATABASE_URL DEVELOPMENT_DATABASE_URL TEST_DATABASE_URL PRODUCTION_DATABASE_URL].any? { |name| env.key?(name) }
      raise ArgumentError, "Use DB_ADAPTER and PG connection settings instead of DATABASE_URL."
    end

    adapter = env.fetch("DB_ADAPTER", "sqlite3")
    pool = Integer(env.fetch("DB_POOL", "5"))
    raise ArgumentError, "DB_POOL must be positive." unless pool.positive?
    common = { "adapter" => adapter, "pool" => pool }
    case adapter
    when "sqlite3"
      common.merge("database" => env.fetch("DB_PATH", File.join(root, "data/common-ground.sqlite")), "timeout" => 5000)
    when "postgresql"
      port = Integer(env.fetch("PGPORT", "5432"))
      raise ArgumentError, "PGPORT must be between 1 and 65535." unless (1..65535).cover?(port)
      common.merge(
        "host" => env.fetch("PGHOST", "localhost"),
        "port" => port,
        "database" => env.fetch("PGDATABASE", "hestia"),
        "username" => env.fetch("PGUSER", "hestia"),
        "schema_search_path" => env.fetch("PGSCHEMA", "public"),
        "password" => password(env),
        "sslmode" => env.fetch("PGSSLMODE", "verify-full"),
        "sslrootcert" => env["PGSSLROOTCERT"],
        "connect_timeout" => 5,
        "variables" => { "lock_timeout" => "5s" }
      ).compact
    else
      raise ArgumentError, "DB_ADAPTER must be sqlite3 or postgresql."
    end
  end

  def self.password(env)
    if env["PGPASSWORD_FILE"] && !env["PGPASSWORD_FILE"].empty?
      raise ArgumentError, "Set only one of PGPASSWORD and PGPASSWORD_FILE." if env["PGPASSWORD"] && !env["PGPASSWORD"].empty?
      File.binread(env.fetch("PGPASSWORD_FILE")).delete_suffix("\n").delete_suffix("\r")
    else
      env["PGPASSWORD"]
    end
  end
end
