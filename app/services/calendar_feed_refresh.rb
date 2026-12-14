class CalendarFeedRefresh
  INTERVAL = 60 * 60 * 1_000

  def self.claim(db, circle_id: nil, id: nil, now: Security.now)
    unless id
      db.execute("UPDATE calendar_feeds SET next_refresh_at=last_success_at+? WHERE id IN (SELECT id FROM calendar_feeds WHERE next_refresh_at IS NULL ORDER BY id LIMIT 100)", [INTERVAL])
    end
    row = if id
      db.get_first_row("SELECT * FROM calendar_feeds WHERE circle_id=? AND id=?", [circle_id, id])
    else
      db.get_first_row("SELECT * FROM calendar_feeds WHERE next_refresh_at<=? ORDER BY next_refresh_at,id LIMIT 1", [now])
    end
    return unless row
    Validation.require!(!id || !row["last_attempt_at"] || row.fetch("last_attempt_at") <= now - 60_000,
      429, "Too many attempts. Try again later.")
    circle_id = row.fetch("circle_id")
    zone = StorageEncryption.decrypt(db.get_first_value("SELECT time_zone FROM circles WHERE id=?", [circle_id]), "circles", circle_id, "time_zone")
    config = JSON.parse(StorageEncryption.decrypt(row.fetch("config"), "calendar_feeds", circle_id, row.fetch("id"), "config"))
    db.execute("UPDATE calendar_feeds SET refresh_attempt=refresh_attempt+1,last_attempt_at=?,last_due_at=next_refresh_at,next_refresh_at=?,last_check_status='checking' WHERE id=?",
      [now, now + INTERVAL, row.fetch("id")])
    { id: row.fetch("id"), circle_id: circle_id, generation: row.fetch("generation"),
      attempt: row.fetch("refresh_attempt") + 1, time_zone: zone, url: config.fetch("url") }
  end

  def self.fetch(claim, now: Security.now)
    events = CalendarFeedSchedule.load(claim.fetch(:url),
      time_zone: claim.fetch(:time_zone), now: Time.at(now / 1000.0).utc)
    { events: events }
  rescue DomainError
    { failed: true }
  end

  def self.finish(db, claim, result, now: Security.now)
    row = db.get_first_row("SELECT * FROM calendar_feeds WHERE circle_id=? AND id=?", [claim.fetch(:circle_id), claim.fetch(:id)])
    return :superseded unless row && row.fetch("generation") == claim.fetch(:generation) && row.fetch("refresh_attempt") == claim.fetch(:attempt)
    zone = StorageEncryption.decrypt(db.get_first_value("SELECT time_zone FROM circles WHERE id=?", [claim.fetch(:circle_id)]), "circles", claim.fetch(:circle_id), "time_zone")
    if result[:failed] || zone != claim.fetch(:time_zone)
      db.execute("UPDATE calendar_feeds SET last_check_status='failed' WHERE id=?", [claim.fetch(:id)])
      :failed
    else
      CalendarFeedStore.new(db, claim.fetch(:circle_id)).replace_snapshot(claim.fetch(:id), result.fetch(:events), now: now)
      :success
    end
  end

  def self.refresh_due
    claim = Database.write { |db| claim(db) }
    return false unless claim
    result = fetch(claim)
    Database.write { |db| finish(db, claim, result) }
    true
  end
end
