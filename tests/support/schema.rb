require "pg"
require_relative "../../config/database_settings"

operation, name = ARGV
abort "Invalid test schema command." unless %w[create drop].include?(operation) && /\Ahestia_test_[a-f0-9]{32}\z/.match?(name.to_s)
settings = DatabaseSettings.load(File.expand_path("../..", __dir__))
connection = PG.connect(
  host: settings.fetch("host"), port: settings.fetch("port"), dbname: settings.fetch("database"),
  user: settings.fetch("username"), password: settings["password"], sslmode: settings.fetch("sslmode"),
  sslrootcert: settings["sslrootcert"], connect_timeout: 5
)
quoted = connection.quote_ident(name)
connection.exec(operation == "create" ? "CREATE SCHEMA #{quoted}" : "DROP SCHEMA #{quoted} CASCADE")
connection.close
