class PublicationStore
  include Validation

  COLUMNS = "id, circle_id, record_id, date, payload".freeze
  PAGE_SIZE = 50

  def initialize(db)
    @db = db
  end

  def browse(after, calendar:)
    cursor = text(after, 47, "page cursor")
    rows = if calendar
      date, id = cursor.split("/", 2)
      require!(cursor.empty? || (date?(date) && id.present?), 400, "Invalid page cursor.")
      @db.execute(<<~SQL, [date.to_s, id.to_s, Time.now.to_i, date.to_s, id.to_s, PAGE_SIZE + 1])
        SELECT #{COLUMNS}, '' AS feed_id, '' AS event_key FROM publications
        WHERE date<>'' AND (date,id)>(?,?)
        UNION ALL
        SELECT e.id, '' AS circle_id, '' AS record_id, e.date, e.payload, e.feed_id, e.event_key
        FROM public_calendar_events e JOIN calendar_feeds f ON f.id=e.feed_id
        WHERE f.visibility='public' AND e.expires_at>=? AND (e.date,e.id)>(?,?)
        ORDER BY date,id LIMIT ?
      SQL
    else
      @db.execute("SELECT #{COLUMNS} FROM publications WHERE id>? ORDER BY id LIMIT ?",
        [cursor, PAGE_SIZE + 1])
    end
    listings = rows.first(PAGE_SIZE).map { |row| public_data(row) }
    next_page = if rows.size > PAGE_SIZE
      last = listings.last
      calendar ? last.values_at("date", "id").join("/") : last.fetch("id")
    end
    { listings: listings, next: next_page }
  end

  def find(id)
    row = @db.get_first_row("SELECT #{COLUMNS} FROM publications WHERE id=?", [id])
    row ||= @db.get_first_row(<<~SQL, [id, Time.now.to_i])
      SELECT e.* FROM public_calendar_events e JOIN calendar_feeds f ON f.id=e.feed_id
      WHERE e.id=? AND f.visibility='public' AND e.expires_at>=?
    SQL
    require!(row, 404, "Public listing not found.")
    public_data(row)
  end

  def for_circle(circle_id)
    @db.execute("SELECT #{COLUMNS} FROM publications WHERE circle_id=?", [circle_id]).map do |row|
      public_data(row).merge("recordId" => row.fetch("record_id"))
    end
  end

  def self.publishable?(plugin) = plugin&.fetch("workflow") != "lending"

  def publish(circle_id, record_id, plugin_id, input)
    require!(self.class.publishable?(PluginCatalog.find(plugin_id)), 403,
      "Item-sharing listings stay within the circle and cannot be published.")
    require!((input.keys - %w[title summary date time]).empty?, 400, "Choose only public listing fields.")
    title = text(input["title"], 110, "Public title", required: true)
    summary = text(input["summary"], 1_000, "Public summary")
    date = text(input["date"], 10, "Public date")
    time = text(input["time"], 5, "Public time")
    require!(date.empty? || date?(date), 400, "Choose a valid public date.")
    require!(time.empty? || (date.present? && /\A([01]\d|2[0-3]):[0-5]\d\z/.match?(time)),
      400, "Choose a valid date and time.")

    payload = StorageEncryption.encrypt({ "title" => title, "summary" => summary, "time" => time }, "publications", circle_id, record_id, date)
    @db.execute(<<~SQL, [SecureRandom.uuid, circle_id, record_id, plugin_id, date, payload])
      INSERT INTO publications (id, circle_id, record_id, plugin_id, date, payload)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (circle_id, record_id) DO UPDATE SET
        date=excluded.date, payload=excluded.payload
    SQL
  end

  def unpublish(circle_id, record_id)
    @db.execute("DELETE FROM publications WHERE circle_id=? AND record_id=?", [circle_id, record_id])
  end

  def unpublish_utility(circle_id, plugin_id)
    @db.execute("DELETE FROM publications WHERE circle_id=? AND plugin_id=?", [circle_id, plugin_id])
  end

  private def public_data(row)
    if row["feed_id"].present?
      payload = StorageEncryption.decrypt(row.fetch("payload"), "public_calendar_events", *row.values_at("feed_id", "event_key", "id"))
      return payload.slice("sourceName", "title", "summary", "time", "allDay", "endDate", "endTime", "startsAt", "endsAt", "timeZone", "location", "videoLink")
        .merge("id" => row.fetch("id"), "date" => row.fetch("date"), "visibility" => "public")
    end
    payload = StorageEncryption.decrypt(row.fetch("payload"), "publications", *row.values_at("circle_id", "record_id", "date"))
    row.slice("id", "date").merge(payload.slice("title", "summary", "time"))
  end
end
