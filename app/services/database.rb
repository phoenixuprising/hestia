module Database
  def self.prepare!
    path = ActiveRecord::Base.connection_db_config.database
    FileUtils.mkdir_p(File.dirname(path))
    with_connection do |db|
      db.transaction(:immediate) { db.execute_batch(Rails.root.join("db/schema.sql").read) }
    end
  end

  def self.with_connection
    ActiveRecord::Base.connection_pool.with_connection do |connection|
      yield connection.raw_connection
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
