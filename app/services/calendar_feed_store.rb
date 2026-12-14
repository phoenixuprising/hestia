class CalendarFeedStore
  include Validation

  MAX_FEEDS = 8
  EVENT_FIELDS = %w[id key title description location videoLink date time allDay endDate endTime startsAt endsAt timeZone restricted].freeze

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

  def create(url, name, events, visibility = "private")
    check_capacity!
    name = validate_name(name, url: url)
    require!(CalendarFeedSchedule.serialized_bytes(events) <= CalendarFeedSchedule::MAX_SNAPSHOT_BYTES, 422, "Calendar snapshot is too large.")
    validate_visibility(visibility)
    id = SecureRandom.uuid
    now = Security.now
    @db.execute("INSERT INTO calendar_feeds (id,circle_id,config,snapshot,last_success_at,created_at,visibility,next_refresh_at) VALUES (?,?,?,?,?,?,?,?)",
      [id, @circle_id, encrypt(id, "config", { "url" => url, "name" => name }), encrypt(id, "snapshot", events), now, now, visibility, now + CalendarFeedRefresh::INTERVAL])
    reconcile(id)
    id
  end

  def details(id)
    row = find(id)
    config = decrypt(row, "config")
    { id: id, name: config.fetch("name"), url: config.fetch("url"), visibility: row.fetch("visibility") }
  end

  def rename(id, value, visibility = nil)
    row = find(id)
    visibility ||= row.fetch("visibility")
    validate_visibility(visibility)
    config = decrypt(row, "config")
    config["name"] = validate_name(value, url: config.fetch("url"))
    @db.execute("UPDATE calendar_feeds SET config=?,visibility=?,generation=generation+1 WHERE circle_id=? AND id=?", [encrypt(id, "config", config), visibility, @circle_id, id])
    reconcile(id)
  end

  def remove(id)
    find(id)
    @db.execute("DELETE FROM calendar_feeds WHERE circle_id=? AND id=?", [@circle_id, id])
  end

  def reconcile(id)
    row = find(id)
    unless row.fetch("visibility") == "public"
      @db.execute("DELETE FROM public_calendar_events WHERE feed_id=?", [id])
      return
    end
    config = decrypt(row, "config")
    existing = @db.execute("SELECT id,event_key FROM public_calendar_events WHERE feed_id=?", [id]).to_h { |copy| [copy.fetch("event_key"), copy.fetch("id")] }
    decrypt(row, "snapshot").each do |event|
      next unless event["restricted"] == false
      expiry = Time.iso8601(event.fetch("endsAt")).to_i
      next if expiry < Time.now.to_i
      key = event.fetch("id")
      copy_id = existing.delete(key) || SecureRandom.uuid
      payload = event.slice("title", "date", "time", "allDay", "endDate", "endTime", "startsAt", "endsAt", "timeZone", "location", "videoLink").merge("sourceName" => config.fetch("name"), "summary" => event.fetch("description", ""))
      encrypted = StorageEncryption.encrypt(payload, "public_calendar_events", id, key, copy_id)
      @db.execute(<<~SQL, [copy_id, id, key, event.fetch("date"), expiry, encrypted])
        INSERT INTO public_calendar_events (id,feed_id,event_key,date,expires_at,payload) VALUES (?,?,?,?,?,?)
        ON CONFLICT (feed_id,event_key) DO UPDATE SET date=excluded.date,expires_at=excluded.expires_at,payload=excluded.payload
      SQL
    end
    existing.each_value { |copy_id| @db.execute("DELETE FROM public_calendar_events WHERE id=?", [copy_id]) }
  end

  def replace_snapshot(id, events, now:)
    require!(CalendarFeedSchedule.serialized_bytes(events) <= CalendarFeedSchedule::MAX_SNAPSHOT_BYTES, 422, "Calendar snapshot is too large.")
    @db.execute("UPDATE calendar_feeds SET snapshot=?,last_success_at=?,last_check_status='success' WHERE circle_id=? AND id=?",
      [encrypt(id, "snapshot", events), now, @circle_id, id])
    reconcile(id)
  end

  def projection(organizer:, time_zone:)
    zone = TZInfo::Timezone.get(time_zone)
    summaries = []
    events = []
    @db.execute("SELECT * FROM calendar_feeds WHERE circle_id=? ORDER BY created_at,id", [@circle_id]).each do |row|
      config = decrypt(row, "config")
      summaries << { id: row.fetch("id"), name: config.fetch("name"), visibility: row.fetch("visibility"), lastSuccessAt: row.fetch("last_success_at"), lastAttemptAt: row["last_attempt_at"], lastCheckStatus: row.fetch("last_check_status") } if organizer
      decrypt(row, "snapshot").each do |event|
        projected = event.slice(*EVENT_FIELDS)
        unless projected.fetch("allDay")
          start = zone.utc_to_local(Time.iso8601(projected.fetch("startsAt")))
          finish = zone.utc_to_local(Time.iso8601(projected.fetch("endsAt")))
          projected.merge!("date" => start.strftime("%F"), "time" => start.strftime("%H:%M"), "endDate" => finish.strftime("%F"), "endTime" => finish.strftime("%H:%M"), "timeZone" => time_zone)
        end
        projected["id"] = "#{row.fetch('id')}:#{event.fetch('id')}"
        projected["key"] = projected.fetch("id")
        events << projected.merge("sourceName" => config.fetch("name"), "visibility" => (row.fetch("visibility") == "public" && !event.fetch("restricted") ? "public" : "private"))
      end
    end
    { calendarEvents: events, **(organizer ? { calendarFeeds: summaries } : {}) }
  end

  private

  def validate_visibility(value)
    require!(%w[private public].include?(value), 400, "Choose Private or Public visibility.")
  end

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
