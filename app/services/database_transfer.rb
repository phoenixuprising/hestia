module DatabaseTransfer
  class Invalid < StandardError; end

  def self.tables(connection)
    connection.tables.sort - %w[hestia_schema_migrations hestia_storage_key ar_internal_metadata schema_migrations]
  end

  def self.versions(db)
    db.execute("SELECT version FROM hestia_schema_migrations ORDER BY version").pluck("version")
  end

  def self.export(path)
    File.open(path, File::WRONLY | File::CREAT | File::EXCL, 0o600) do |file|
      ActiveRecord::Base.connection_pool.with_connection do |connection|
        db = Database::Connection.new(connection)
        db.transaction do
          data = tables(connection).to_h do |table|
            columns = connection.columns(table).map(&:name)
            rows = db.execute("SELECT * FROM #{connection.quote_table_name(table)}")
            [table, { "columns" => columns, "rows" => rows.map { |row| row.values_at(*columns) } }]
          end
          file.write(StorageEncryption.export("format" => 2, "migrations" => versions(db), "tables" => data))
        end
      end
    end
  end

  def self.import(path)
    snapshot = StorageEncryption.import(File.binread(path))
    raise Invalid, "Unsupported transfer file." unless snapshot.is_a?(Hash) && snapshot["format"] == 2 && snapshot["tables"].is_a?(Hash)
    ActiveRecord::Base.connection_pool.with_connection do |connection|
      db = Database::Connection.new(connection)
      db.transaction do
        names = tables(connection)
        raise Invalid, "Source and destination migrations or tables differ; use the same Hestia version." unless
          snapshot["migrations"] == versions(db) && snapshot["tables"].keys.sort == names
        names.each do |table|
          raise Invalid, "Destination must be empty; no data was imported." if db.get_first_value("SELECT 1 FROM #{connection.quote_table_name(table)} LIMIT 1")
          entry = snapshot.fetch("tables").fetch(table)
          columns = connection.columns(table).map(&:name)
          raise Invalid, "Transfer columns or rows are invalid." unless entry.is_a?(Hash) && entry["columns"] == columns &&
            entry["rows"].is_a?(Array) && entry["rows"].all? { |row| row.is_a?(Array) && row.length == columns.length && row.all? { |value| value.nil? || value.is_a?(String) || value.is_a?(Integer) } }
        end
        pending = names.dup
        until pending.empty?
          table = pending.find { |name| (connection.foreign_keys(name).map(&:to_table) & pending).empty? }
          raise Invalid, "Transfer schema has circular foreign keys." unless table
          entry = snapshot.fetch("tables").fetch(table)
          columns = entry.fetch("columns").map { |column| connection.quote_column_name(column) }.join(",")
          placeholders = Array.new(entry.fetch("columns").length, "?").join(",")
          entry.fetch("rows").each do |row|
            db.execute("INSERT INTO #{connection.quote_table_name(table)} (#{columns}) VALUES (#{placeholders})", row)
          end
          pending.delete(table)
        end
      end
    end
  rescue StorageEncryption::Invalid
    raise Invalid, "The transfer could not be unlocked. Use an encrypted transfer and the source storage key."
  end
end
