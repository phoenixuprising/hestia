require_relative "../../config/application"
File.umask(0o077)
Rails.application.initialize!
Database.prepare!

case ARGV.first
when "increment"
  5.times do
    Database.write do |db|
      value = JSON.parse(db.get_first_value("SELECT workspace FROM circles WHERE id='fixture-circle'"))
      value["counter"] = value.fetch("counter", 0) + 1
      sleep 0.01
      db.execute("UPDATE circles SET workspace=? WHERE id='fixture-circle'", [JSON.generate(value)])
    end
  end
when "verify"
  Database.with_connection do |db|
    value = JSON.parse(db.get_first_value("SELECT workspace FROM circles WHERE id='fixture-circle'"))
    raise "Concurrent processes lost writes" unless value["counter"] == 20
  end
else
  abort "Invalid concurrency fixture command."
end
