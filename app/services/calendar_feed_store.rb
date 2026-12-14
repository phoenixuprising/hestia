class CalendarFeedStore
  include Validation

  MAX_FEEDS = 8
  EVENT_FIELDS = %w[id key title description location videoLink date time allDay endDate endTime startsAt endsAt restricted].freeze

  def initialize(db, circle_id)
    @db, @circle_id = db, circle_id
  end

  def validate_name(value, url: nil)
    name = text(value, 200, "Source name", required: true)
    require!(!name.match?(%r{(?:https?|webcal)://}i) && (!url || !name.include?(url)), 400, "Do not put a calendar feed URL in the source name.")
    name
  end

  def check_capacity!
    require!(@db.get_first_value("SELECT count(*) FROM calendar_feeds WHERE circle_id=?", [@circle_id]) < MAX_FEEDS,
      409, "A circle can have at most #{MAX_FEEDS} calendar feeds.")
  end

  def create(url, name, events)
    check_capacity!
    name = validate_name(name, url: url)
    require!(CalendarFeedSchedule.serialized_bytes(events) <= CalendarFeedSchedule::MAX_SNAPSHOT_BYTES, 422, "Calendar snapshot is too large.")
    id = SecureRandom.uuid
    now = Security.now
    @db.execute("INSERT INTO calendar_feeds (id,circle_id,config,snapshot,last_success_at,created_at) VALUES (?,?,?,?,?,?)",
      [id, @circle_id, encrypt(id, "config", { "url" => url, "name" => name }), encrypt(id, "snapshot", events), now, now])
    id
  end

  def details(id)
    config = decrypt(find(id), "config")
    { id: id, name: config.fetch("name"), url: config.fetch("url"), visibility: "private" }
  end

  def rename(id, value)
    row = find(id)
    config = decrypt(row, "config")
    config["name"] = validate_name(value, url: config.fetch("url"))
    @db.execute("UPDATE calendar_feeds SET config=? WHERE circle_id=? AND id=?", [encrypt(id, "config", config), @circle_id, id])
  end

  def remove(id)
    find(id)
    @db.execute("DELETE FROM calendar_feeds WHERE circle_id=? AND id=?", [@circle_id, id])
  end

  def projection(organizer:, time_zone:)
    zone = TZInfo::Timezone.get(time_zone)
    summaries = []
    events = []
    @db.execute("SELECT * FROM calendar_feeds WHERE circle_id=? ORDER BY created_at,id", [@circle_id]).each do |row|
      config = decrypt(row, "config")
      summaries << { id: row.fetch("id"), name: config.fetch("name"), visibility: "private", lastSuccessAt: row.fetch("last_success_at") } if organizer
      decrypt(row, "snapshot").each do |event|
        projected = event.slice(*EVENT_FIELDS)
        unless projected.fetch("allDay")
          start = zone.utc_to_local(Time.iso8601(projected.fetch("startsAt")))
          finish = zone.utc_to_local(Time.iso8601(projected.fetch("endsAt")))
          projected.merge!("date" => start.strftime("%F"), "time" => start.strftime("%H:%M"), "endDate" => finish.strftime("%F"), "endTime" => finish.strftime("%H:%M"))
        end
        projected["id"] = "#{row.fetch('id')}:#{event.fetch('id')}"
        projected["key"] = projected.fetch("id")
        events << projected.merge("sourceName" => config.fetch("name"), "visibility" => "private")
      end
    end
    { calendarEvents: events, **(organizer ? { calendarFeeds: summaries } : {}) }
  end

  private

  def find(id)
    row = @db.get_first_row("SELECT * FROM calendar_feeds WHERE circle_id=? AND id=?", [@circle_id, id])
    require!(row, 404, "Calendar feed not found.")
    row
  end

  def encrypt(id, column, value)
    StorageEncryption.encrypt(JSON.generate(value), "calendar_feeds", @circle_id, id, column)
  end

  def decrypt(row, column)
    JSON.parse(StorageEncryption.decrypt(row.fetch(column), "calendar_feeds", @circle_id, row.fetch("id"), column))
  end
end
