require_relative "../../config/application"
File.umask(0o077)
Rails.application.initialize!
Database.prepare!

case ARGV.first
when "increment"
  5.times do
    Database.write do |db|
      store = CircleStore.new(db)
      value = store.load_workspace("fixture-circle")
      value["counter"] = value.fetch("counter", 0) + 1
      sleep 0.01
      store.save_workspace("fixture-circle", value)
    end
  end
when "verify"
  Database.with_connection do |db|
    value = CircleStore.new(db).load_workspace("fixture-circle")
    raise "Concurrent processes lost writes" unless value["counter"] == 20
  end
else
  abort "Invalid concurrency fixture command."
end
