require "tmpdir"
require_relative "../../config/database_settings"

root = File.expand_path("../..", __dir__)
sqlite = DatabaseSettings.load(root, {})
raise "SQLite is not the default" unless sqlite["adapter"] == "sqlite3" && sqlite["database"] == File.join(root, "data/common-ground.sqlite")
raise "DB_PATH changed" unless DatabaseSettings.load(root, { "DB_PATH" => "/fixture/example.sqlite" })["database"] == "/fixture/example.sqlite"
pg = DatabaseSettings.load(root, { "DB_ADAPTER" => "postgresql", "PGHOST" => "fixture.example", "PGPORT" => "5543", "PGDATABASE" => "fixture_db", "PGUSER" => "fixture_user" })
raise "PostgreSQL configuration changed" unless pg.values_at("host", "port", "database", "username", "sslmode") == ["fixture.example", 5543, "fixture_db", "fixture_user", "verify-full"]

Dir.mktmpdir("hestia-settings-test-") do |dir|
  path = File.join(dir, "password")
  value = " synthetic fixture credential with spaces "
  File.write(path, value + "\r\n", mode: "w", perm: 0o600)
  settings = { "DB_ADAPTER" => "postgresql", "PGPASSWORD_FILE" => path }
  raise "Secret file changed password bytes" unless DatabaseSettings.load(root, settings)["password"] == value
  begin
    DatabaseSettings.load(root, settings.merge("PGPASSWORD" => "conflicting fixture"))
    raise "Conflicting password sources accepted"
  rescue ArgumentError => error
    raise "Password leaked in error" if error.message.include?(value) || error.message.include?("conflicting fixture")
  end
end

[{ "DB_ADAPTER" => "unsupported" }, { "DATABASE_URL" => "fixture://not-a-real-credential" }, { "TEST_DATABASE_URL" => "" }, { "DB_POOL" => "0" }, { "DB_ADAPTER" => "postgresql", "PGPORT" => "65536" }].each do |env|
  begin
    DatabaseSettings.load(root, env)
    raise "Invalid database settings were accepted"
  rescue ArgumentError
  end
end
puts "Database settings contract passed."
