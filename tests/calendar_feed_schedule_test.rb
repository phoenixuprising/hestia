require "minitest/autorun"
require "json"
require_relative "../app/services/calendar_feed_schedule"

class CalendarFeedScheduleTest < Minitest::Test
  SOURCE = "https://calendar.example.invalid/private/synthetic-token.ics"
  NOW = Time.utc(2026, 1, 1)

  def calendar(*items)
    ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Synthetic Tests//EN", *items, "END:VCALENDAR", ""].join("\r\n")
  end

  def event(*items, uid: "synthetic-series", start: "20260105T150000Z")
    ["BEGIN:VEVENT", "UID:#{uid}", *(start ? ["DTSTART:#{start}"] : []), *items, "END:VEVENT"]
  end

  def parse(bytes, zone: "UTC", now: NOW)
    CalendarFeedSchedule.parse(bytes, time_zone: zone, source_url: SOURCE, now: now)
  end

  def invalid(bytes, **options)
    error = assert_raises(DomainError) { parse(bytes, **options) }
    assert_equal 422, error.status
    assert_equal CalendarFeedSchedule::ERROR_MESSAGE, error.message
    assert_nil error.cause
    refute_includes error.full_message, SOURCE
    refute_includes error.full_message, "PRIVATE-SENTINEL"
  end

  def test_serialized_byte_budget_matches_json_and_stops_expansion_incrementally
    values = [[], {}, "Café 😀\n\t\"\\\u0000", [true, false, nil], { "nested" => ["a", "b"], "id" => "synthetic" }]
    values.each { |value| assert_equal JSON.generate(value).bytesize, CalendarFeedSchedule.serialized_bytes(value) }
    parser = CalendarFeedSchedule.new
    projected_count = 0
    original = parser.method(:project)
    parser.define_singleton_method(:project) do |*args|
      projected_count += 1
      original.call(*args)
    end
    bytes = calendar(*event("SUMMARY:Synthetic recurring event", "DESCRIPTION:#{'a' * 8000}", "RRULE:FREQ=DAILY;COUNT=366"))
    error = assert_raises(DomainError) { parser.parse(bytes, time_zone: "UTC", source_url: SOURCE, now: NOW) }
    assert_equal 422, error.status
    assert_operator projected_count, :>, 1
    assert_operator projected_count, :<, 40
  end

  def test_projects_only_allowlisted_fields_and_redacts_feed_url
    bytes = calendar(*event("SUMMARY:Café\\, pantry", "DESCRIPTION:Line one\\nLine two #{SOURCE}",
      "LOCATION:Fixture hall #{SOURCE}", "URL:https://unrelated.example.invalid/meeting",
      "ATTENDEE;CN=Synthetic Person:mailto:person@example.invalid", "ORGANIZER:mailto:organizer@example.invalid",
      "X-SECRET:PRIVATE-SENTINEL", "CONFERENCE;VALUE=URI;FEATURE=VIDEO:https://meet.example.invalid/room"))
    row = parse(bytes).fetch(0)
    assert_equal "Café, pantry", row["title"]
    assert_equal "", row["description"]
    assert_equal "", row["location"]
    assert_equal "https://meet.example.invalid/room", row["videoLink"]
    assert_equal false, row["restricted"]
    assert_equal %w[allDay date description endDate endTime endsAt id key location restricted startsAt time timeZone title videoLink], row.keys.sort
    assert_equal "2026-01-05", row["date"]
    assert_equal "15:00", row["time"]
    assert_equal row["id"], row["key"]
    assert_match(/\A[0-9a-f]{64}\z/, row["id"])
    [SOURCE, "synthetic-series", "person@", "organizer@", "PRIVATE-SENTINEL"].each { |secret| refute_includes row.inspect, secret }
    assert_equal row, parse(bytes.freeze).first
  end

  def test_redacts_both_url_schemes_before_and_after_removing_invisible_characters
    [SOURCE, SOURCE.sub("https:", "webcal:")].each do |source|
      urls = [SOURCE, SOURCE.sub("https:", "webcal:")]
      disguised = urls.map { |url| url.sub("calendar", "cal\u200bendar") }
      bytes = calendar(*event("SUMMARY:Safe #{(urls + disguised).join(' ')}",
        "DESCRIPTION:Safe #{disguised.join(' ')}", "LOCATION:Safe #{urls.join(' ')}"))
      row = CalendarFeedSchedule.parse(bytes, time_zone: "UTC", source_url: source, now: NOW).first
      assert_equal "Untitled event", row.fetch("title")
      %w[description location].each { |field| assert_equal "", row.fetch(field) }
      urls.each { |url| refute_includes JSON.generate(row), url }
    end
  end

  def test_single_event_identity_survives_reschedule_but_recurring_occurrences_remain_distinct
    first = parse(calendar(*event("SUMMARY:Synthetic"))).first
    moved = parse(calendar(*event("SUMMARY:Moved", start: "20260106T180000Z"))).first
    assert_equal first.fetch("id"), moved.fetch("id")
    refute_equal first.fetch("startsAt"), moved.fetch("startsAt")
    recurring = parse(calendar(*event("RRULE:FREQ=DAILY;COUNT=2")))
    assert_equal 2, recurring.map { |row| row.fetch("id") }.uniq.length
  end

  def test_redaction_drops_whole_fields_instead_of_recreating_protected_urls
    nested = SOURCE.sub("calendar", "cal#{SOURCE}endar")
    row = parse(calendar(*event("SUMMARY:#{nested}", "DESCRIPTION:#{nested}", "LOCATION:#{nested}"))).first
    assert_equal "Untitled event", row.fetch("title")
    assert_equal "", row.fetch("description")
    assert_equal "", row.fetch("location")
  end

  def test_unfolds_utf8_and_keeps_nested_component_fields_out_of_events
    bytes = calendar(*event("SUMMARY:Café\\, pan", " try", "DESCRIPTION:Fixture text",
      "BEGIN:VALARM", "SUMMARY:PRIVATE-SENTINEL", "DTSTART:20000101T000000Z",
      "CONFERENCE:https://alarm.example.invalid/secret", "END:VALARM")).b
    bytes = bytes.sub("é".b, "\xc3\r\n \xa9".b)
    row = parse(bytes).first
    assert_equal "Café, pantry", row["title"]
    assert_equal "2026-01-05", row["date"]
    assert_equal "", row["videoLink"]
    refute_includes row.inspect, "PRIVATE-SENTINEL"
    all_day = parse(calendar(*event("DTSTART;VALUE=DATE:20260105", "DURATION:P1W", start: nil))).first
    assert_equal "2026-01-12", all_day["endDate"]
  end

  def test_video_links_are_not_scraped_and_unsafe_or_ambiguous_links_are_omitted
    ["http://meet.example.invalid/room", "https://user:pass@meet.example.invalid/room", "javascript:alert(1)",
      "https://meet.example.invalid/room#secret", "https://meet.example.invalid:444/room", SOURCE,
      "https://meet.example.invalid/room #{SOURCE}", "https://[::1]/room", "https://meet.example.invalid/\\room"].each do |link|
      row = parse(calendar(*event("CONFERENCE:#{link}"))).first
      assert_equal "", row["videoLink"], link
    end
    row = parse(calendar(*event("URL:https://meet.example.invalid/room", "DESCRIPTION:Join https://meet.example.invalid/room",
      "LOCATION:https://meet.example.invalid/room"))).first
    assert_equal "", row["videoLink"]
    assert_equal "", parse(calendar(*event("CONFERENCE:https://meet.example.invalid/a", "CONFERENCE:https://meet.example.invalid/b"))).first["videoLink"]
  end

  def test_class_is_scoped_fail_closed_and_never_promoted_by_an_override
    [[], ["CLASS:PUBLIC"], ["CLASS:PRIVATE"], ["CLASS:CONFIDENTIAL"], ["CLASS:UNKNOWN"], ["CLASS:"],
      ["CLASS:PUBLIC", "CLASS:PUBLIC"], ["CLASS;X-SYNTHETIC=yes:PUBLIC"], ["CLASS:public"]].each do |classes|
      restricted = !classes.empty? && classes != ["CLASS:PUBLIC"]
      bytes = calendar(*event(*classes, "RRULE:FREQ=DAILY;COUNT=2",
        "BEGIN:VALARM", "ACTION:DISPLAY", "CLASS:PUBLIC", "DESCRIPTION:PRIVATE-SENTINEL", "END:VALARM"),
        *event("RECURRENCE-ID:20260106T150000Z", "CLASS:PUBLIC", start: "20260106T160000Z"))
      assert_equal [restricted, restricted], parse(bytes).map { |row| row["restricted"] }, classes.inspect
    end
    zone = ["BEGIN:VTIMEZONE", "TZID:America/New_York", "CLASS:PRIVATE", "SUMMARY:PRIVATE-SENTINEL",
      "BEGIN:STANDARD", "CLASS:PUBLIC", "END:STANDARD", "END:VTIMEZONE"]
    row = parse(calendar(*zone, *event("BEGIN:VALARM", "CLASS:PRIVATE", "END:VALARM"))).first
    assert_equal false, row["restricted"]
    refute_includes row.inspect, "PRIVATE-SENTINEL"
  end

  def test_private_override_restricts_only_its_occurrence
    rows = parse(calendar(*event("RRULE:FREQ=DAILY;COUNT=3"),
      *event("RECURRENCE-ID:20260106T150000Z", "CLASS:CONFIDENTIAL", start: "20260106T170000Z")))
    assert_equal [false, true, false], rows.map { |row| row["restricted"] }
  end

  def test_weekly_interval_byday_exclusions_moves_and_cancellations_have_stable_identity
    master = event("SUMMARY:Synthetic pantry", "DTEND:20260105T160000Z", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6", "EXDATE:20260107T150000Z")
    initial = parse(calendar(*master))
    changed = parse(calendar(*master,
      *event("RECURRENCE-ID:20260112T150000Z", "SUMMARY:Moved pantry", start: "20260113T170000Z"),
      *event("RECURRENCE-ID:20260114T150000Z", "STATUS:CANCELLED", start: nil)))
    assert_equal %w[2026-01-05 2026-01-13 2026-01-19 2026-01-21], changed.map { |row| row["date"] }
    moved = changed[1]
    assert_equal initial.find { |row| row["date"] == "2026-01-12" }["id"], moved["id"]
    assert_equal "Moved pantry", moved["title"]
    assert_equal "18:00", moved["endTime"]
    assert_equal changed.length, changed.map { |row| row["key"] }.uniq.length
    assert_equal initial[0]["id"], changed[0]["id"]
  end

  def test_changed_series_retains_occurrence_ids_and_drops_deleted_occurrences
    original = parse(calendar(*event("SUMMARY:Before", "RRULE:FREQ=DAILY;COUNT=3")))
    changed = parse(calendar(*event("SUMMARY:After", "RRULE:FREQ=DAILY;COUNT=2")))
    assert_equal original.take(2).map { |row| row["id"] }, changed.map { |row| row["id"] }
    assert_equal ["After", "After"], changed.map { |row| row["title"] }
  end

  def test_cancelled_series_and_method_cancel_return_no_events
    assert_empty parse(calendar(*event("STATUS:CANCELLED", "RRULE:FREQ=DAILY;COUNT=3")))
    assert_empty parse(calendar("METHOD:CANCEL", *event(start: nil)))
    assert_empty parse(calendar(*event("STATUS:CANCELLED", start: nil)))
    invalid(calendar("METHOD:REPLY", *event))
  end

  def test_all_day_exclusive_end_and_date_exclusions
    rows = parse(calendar(*event("DTSTART;VALUE=DATE:20260105", "DTEND;VALUE=DATE:20260107",
      "RRULE:FREQ=DAILY;COUNT=3", "EXDATE;VALUE=DATE:20260106", start: nil)), zone: "America/New_York")
    assert_equal %w[2026-01-05 2026-01-07], rows.map { |row| row["date"] }
    assert_equal "2026-01-07", rows[0]["endDate"]
    assert_equal "2026-01-05T05:00:00Z", rows[0]["startsAt"]
    assert_equal true, rows[0]["allDay"]
    assert_equal "", rows[0]["time"]
    assert_equal "", rows[0]["endTime"]
  end

  def test_floating_utc_and_known_tzid_in_circle_zone_and_dst
    floating = parse(calendar(*event(start: "20260105T150000")), zone: "America/Denver").first
    assert_equal "2026-01-05T22:00:00Z", floating["startsAt"]
    assert_equal "15:00", floating["time"]
    utc = parse(calendar(*event), zone: "America/Denver").first
    assert_equal "08:00", utc["time"]
    rows = parse(calendar(*event("DTSTART;TZID=America/New_York:20260302T100000", "RRULE:FREQ=WEEKLY;COUNT=2", start: nil)))
    assert_equal %w[2026-03-02T15:00:00Z 2026-03-09T14:00:00Z], rows.map { |row| row["startsAt"] }
    ["20260308T023000", "20261101T013000"].each do |date|
      invalid(calendar(*event("DTSTART;TZID=America/New_York:#{date}", start: nil)))
    end
    invalid(calendar(*event("DTSTART;TZID=Synthetic/Unknown:20260105T150000", start: nil)))
    invalid(calendar(*event), zone: "Synthetic/Unknown")
  end

  def test_until_intervals_and_week_start
    rows = parse(calendar(*event("RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20260109T150000Z")))
    assert_equal %w[2026-01-05 2026-01-07 2026-01-09], rows.map { |row| row["date"] }
    rows = parse(calendar(*event("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU;COUNT=4")))
    assert_equal %w[2026-01-05 2026-01-18 2026-01-19 2026-02-01], rows.map { |row| row["date"] }
    rows = parse(calendar(*event("RRULE:FREQ=DAILY;BYDAY=MO,WE;COUNT=3")))
    assert_equal %w[2026-01-05 2026-01-07 2026-01-12], rows.map { |row| row["date"] }
  end

  def test_current_future_filtering_uses_end_timing_and_horizon
    now = Time.utc(2026, 1, 5, 15, 30)
    assert_equal 1, parse(calendar(*event("DURATION:PT1H")), now: now).length
    assert_empty parse(calendar(*event("DURATION:PT30M")), now: now)
    assert_empty parse(calendar(*event), now: now)
    assert_empty parse(calendar(*event(start: "20280101T000000Z")))
    moved = parse(calendar(*event("RRULE:FREQ=DAILY;COUNT=2", start: "20251201T150000Z"),
      *event("RECURRENCE-ID:20251202T150000Z", start: "20260105T180000Z")))
    assert_equal ["2026-01-05"], moved.map { |row| row["date"] }
    assert_equal 366, parse(calendar(*event("RRULE:FREQ=DAILY", start: "20260101T000000Z"))).length - 1
  end

  def test_rejects_unsupported_or_malformed_patterns_atomically_with_fixed_error
    ["RRULE:FREQ=MONTHLY", "RRULE:FREQ=YEARLY", "RRULE:FREQ=HOURLY", "RRULE:FREQ=DAILY;BYHOUR=3",
      "RRULE:FREQ=WEEKLY;BYDAY=1MO", "RRULE:FREQ=DAILY;COUNT=0", "RRULE:FREQ=DAILY;INTERVAL=0",
      "RRULE:FREQ=DAILY;COUNT=2=PRIVATE-SENTINEL", "RRULE:FREQ=DAILY;COUNT=2;UNTIL=20260201T000000Z",
      "RRULE:FREQ=DAILY;FREQ=WEEKLY", "RRULE:FREQ=WEEKLY;BYDAY=TU", "RRULE:FREQ=DAILY;UNTIL=20260110T150000",
      "RDATE:20260106T150000Z", "EXRULE:FREQ=DAILY", "DURATION:P999999D", "DURATION:P1D", "DURATION:PT", "DURATION:P1DT",
      "DTEND:20260104T150000Z", "EXDATE;VALUE=DATE:20260106", "DTSTART:20261305T150000Z",
      "DTSTART:20260105T250000Z", "DTSTART:20260105T150000Z", "STATUS:UNKNOWN"].each do |property|
      invalid(calendar(*event(uid: "valid"), *event(property)))
    end
    invalid(calendar(*event("RECURRENCE-ID;RANGE=THISANDFUTURE:20260105T150000Z")))
    invalid(calendar(*event, *event))
    invalid(calendar(*event("RECURRENCE-ID:20260106T150000Z")))
    invalid(calendar(*event("RRULE:FREQ=DAILY;COUNT=2"), *event("RECURRENCE-ID:20260110T150000Z")))
    invalid(calendar(*event("RRULE:FREQ=DAILY;COUNT=2"), *event("RECURRENCE-ID:20260106T150000Z"), *event("RECURRENCE-ID:20260106T150000Z")))
    invalid("<html>PRIVATE-SENTINEL</html>")
    invalid(calendar(*event).sub("END:VCALENDAR", "END:VEVENT"))
    invalid("x" * (CalendarFeedPreview::MAX_BYTES + 1))
  end

  def test_input_work_and_output_are_bounded
    invalid(calendar(*Array.new(CalendarFeedSchedule::MAX_EVENTS + 1) { |index| event(uid: "synthetic-#{index}") }.flatten))
    invalid(calendar(*Array.new(7) { |index| event("RRULE:FREQ=DAILY", uid: "synthetic-#{index}", start: "20260101T000000Z") }.flatten))
    invalid(calendar(*event("RRULE:FREQ=DAILY", start: "19000101T000000Z"),
      *event("RRULE:FREQ=DAILY", start: "19000101T000000Z", uid: "synthetic-second-series")))
  end
end
