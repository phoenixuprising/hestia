class PublicationStore
  include Validation

  PUBLIC_COLUMNS = "id, title, summary, date, time".freeze
  PAGE_SIZE = 50

  def initialize(db)
    @db = db
  end

  def browse(after, calendar:)
    cursor = text(after, 47, "page cursor")
    rows = if calendar
      date, id = cursor.split("/", 2)
      require!(cursor.empty? || (date?(date) && id.present?), 400, "Invalid page cursor.")
      @db.execute(<<~SQL, [date.to_s, id.to_s, PAGE_SIZE + 1])
        SELECT #{PUBLIC_COLUMNS} FROM publications
        WHERE date<>'' AND (date,id)>(?,?) ORDER BY date,id LIMIT ?
      SQL
    else
      @db.execute("SELECT #{PUBLIC_COLUMNS} FROM publications WHERE id>? ORDER BY id LIMIT ?",
        [cursor, PAGE_SIZE + 1])
    end
    listings = rows.first(PAGE_SIZE)
    next_page = if rows.size > PAGE_SIZE
      last = listings.last
      calendar ? last.values_at("date", "id").join("/") : last.fetch("id")
    end
    { listings: listings, next: next_page }
  end

  def find(id)
    row = @db.get_first_row("SELECT #{PUBLIC_COLUMNS} FROM publications WHERE id=?", [id])
    require!(row, 404, "Public listing not found.")
    row
  end

  def for_circle(circle_id)
    @db.execute("SELECT #{PUBLIC_COLUMNS}, record_id AS \"recordId\" FROM publications WHERE circle_id=?", [circle_id])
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

    @db.execute(<<~SQL, [SecureRandom.uuid, circle_id, record_id, plugin_id, title, summary, date, time])
      INSERT INTO publications (id, circle_id, record_id, plugin_id, title, summary, date, time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (circle_id, record_id) DO UPDATE SET
        title=excluded.title, summary=excluded.summary, date=excluded.date, time=excluded.time
    SQL
  end

  def unpublish(circle_id, record_id)
    @db.execute("DELETE FROM publications WHERE circle_id=? AND record_id=?", [circle_id, record_id])
  end

  def unpublish_utility(circle_id, plugin_id)
    @db.execute("DELETE FROM publications WHERE circle_id=? AND plugin_id=?", [circle_id, plugin_id])
  end
end
