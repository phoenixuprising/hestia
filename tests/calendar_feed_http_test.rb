require "minitest/autorun"
require "tmpdir"
require "fileutils"

SANDBOX = Dir.mktmpdir("hestia-calendar-http-test")
ENV["DB_ADAPTER"] = "sqlite3"
ENV["DB_PATH"] = File.join(SANDBOX, "test.sqlite")
ENV["PLUGIN_DIR"] = File.join(SANDBOX, "plugins")
ENV["APP_ORIGIN"] = "http://localhost:8080"
ENV["BOOTSTRAP_TOKEN"] = "synthetic-calendar-bootstrap"
ENV["HESTIA_STORAGE_KEY_FILE"] = File.join(SANDBOX, "storage-key")
File.write(ENV.fetch("HESTIA_STORAGE_KEY_FILE"), "a" * 64 + "\n", mode: "w", perm: 0o600)
Minitest.after_run { FileUtils.remove_entry(SANDBOX) }
require_relative "../config/environment"

class CalendarFeedHttpTest < Minitest::Test
  def stub(object, method, replacement)
    original = object.method(method)
    object.define_singleton_method(method) { |*args, &block| replacement.call(*args, &block) }
    yield
  ensure
    object.define_singleton_method(method, original)
  end

  def setup
    Database.write do |db|
      %w[publications invites sessions members circles users].each { |table| db.execute("DELETE FROM #{table}") }
    end
    Security::ATTEMPTS.clear
    response = post("/api/setup", { code: ENV.fetch("BOOTSTRAP_TOKEN"), handle: "fixture", name: "Fixture organizer",
      password: "synthetic calendar password", circleName: "Fixture circle", timeZone: "UTC" }, cookie: nil)
    assert_equal 200, response.status, response.body
    @cookie = response["set-cookie"].split(";").first
    @circle = JSON.parse(response.body).fetch("selectedCircle")
    @path = "/api/circles/#{@circle}/calendar-feeds/preview"
    @user = Database.with_connection { |db| db.get_first_value("SELECT id FROM users") }
  end

  def post(path, input, cookie: @cookie)
    Rack::MockRequest.new(Rails.application).post(path, "HTTP_HOST" => "localhost:8080",
      "HTTP_ORIGIN" => ENV.fetch("APP_ORIGIN"), "CONTENT_TYPE" => "application/json",
      "HTTP_COOKIE" => cookie.to_s, input: JSON.generate(input))
  end

  def calendar(name = nil)
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:synthetic\r\n#{name ? "NAME:#{name}\r\n" : ""}END:VCALENDAR\r\n".b
  end

  def set_role(role)
    Database.write do |db|
      db.execute("UPDATE members SET role=? WHERE circle_id=? AND user_id=?",
        [StorageEncryption.encrypt(role, "members", @circle, @user), @circle, @user])
    end
  end

  def get(path, cookie: @cookie)
    Rack::MockRequest.new(Rails.application).get(path, "HTTP_HOST" => "localhost:8080", "HTTP_COOKIE" => cookie.to_s)
  end

  def subscription_path = @path.delete_suffix("/preview")

  def scheduled_calendar
    start = (Time.now.utc + 86_400).strftime("%Y%m%dT120000Z")
    finish = (Time.now.utc + 86_400).strftime("%Y%m%dT130000Z")
    calendar.sub("END:VCALENDAR", "BEGIN:VEVENT\r\nUID:synthetic-event\r\nDTSTART:#{start}\r\nDTEND:#{finish}\r\nSUMMARY:Synthetic gathering\r\nDESCRIPTION:Private notes https://calendar.example.test/private-token\r\nCONFERENCE;VALUE=URI:https://video.example.test/room\r\nEND:VEVENT\r\nEND:VCALENDAR")
  end

  def save_feed(name = "Synthetic source")
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      refute ActiveRecord::Base.connection_pool.active_connection?, "save fetch must not hold a connection"
      scheduled_calendar
    }) do
      post(subscription_path, { url: "https://calendar.example.test/private-token", name: name })
    end
  end

  def refresh_row(feed)
    Database.with_connection { |db| db.get_first_row("SELECT * FROM calendar_feeds WHERE id=?", [feed]) }
  end

  def test_redirect_credentials_are_transient_and_public_link_survives_single_event_move
    urls = (0..3).map { |index| "https://calendar.example.test/feed-#{index}?bearer=synthetic-#{index}" }
    configured_url = urls.first.sub(".test/", ".test:443/")
    bytes = scheduled_calendar
    fetcher = ->(url, &target) do
      assert_equal configured_url, url
      urls.each { |value| target&.call(value) }
      bytes
    end
    stub(CalendarFeedFetcher, :fetch, fetcher) do
      [false, true, true].each_with_index do |refresh, index|
        aliases = (urls + [configured_url]).flat_map { |url| [url, url.sub("https:", "webcal:")] }
        protected = aliases[index * 2]
        nested = protected.sub("calendar", "cal#{protected}endar")
        bytes = scheduled_calendar.sub("SUMMARY:Synthetic gathering", "SUMMARY:#{nested}")
          .sub(/DESCRIPTION:[^\r]+/, "DESCRIPTION:#{aliases.join(' ')}")
          .sub(/CONFERENCE[^\r]+/, "LOCATION:#{protected}\r\nCONFERENCE;VALUE=URI:#{protected}")
        if refresh
          bytes = bytes.sub("T120000Z", "T160000Z").sub("T130000Z", "T170000Z")
          Database.write { |db| db.execute("UPDATE calendar_feeds SET last_attempt_at=NULL,next_refresh_at=0 WHERE id=?", [@redirect_feed]) }
          if index == 1
            response = post("#{subscription_path}/#{@redirect_feed}/refresh", {})
            assert_equal 200, response.status, response.body
          else
            assert CalendarFeedRefresh.refresh_due
          end
        else
          response = post(subscription_path, { url: configured_url, name: "Synthetic redirect", visibility: "public" })
          assert_equal 200, response.status, response.body
          @redirect_feed = JSON.parse(response.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
        end
        member = get("/api/circles/#{@circle}").body
        public_body = get("/api/public-listings?calendar=1", cookie: nil).body
        listing = JSON.parse(public_body).fetch("listings").first
        @redirect_direct ||= "/api/public-listings/#{listing.fetch('id')}"
        direct = get(@redirect_direct, cookie: nil)
        assert_equal 200, direct.status
        assert_equal listing, JSON.parse(direct.body)
        assert_equal "Untitled event", listing.fetch("title")
        %w[summary location videoLink].each { |field| assert_equal "", listing.fetch(field) }
        aliases.each { |secret| [member, public_body, direct.body].each { |payload| refute_includes payload, secret } }
        assert_equal "16:00", JSON.parse(direct.body).fetch("time") if refresh
        Database.with_connection do |db|
          row = db.get_first_row("SELECT * FROM calendar_feeds WHERE id=?", [@redirect_feed])
          config = StorageEncryption.decrypt(row.fetch("config"), "calendar_feeds", @circle, @redirect_feed, "config")
          snapshot = StorageEncryption.decrypt(row.fetch("snapshot"), "calendar_feeds", @circle, @redirect_feed, "snapshot")
          urls.drop(1).each { |secret| refute_includes config, secret }
          aliases.each { |secret| refute_includes snapshot, secret }
        end
      end
    end
  end

  def test_manual_refresh_updates_without_exposing_urls_and_is_throttled
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    before = refresh_row(feed)
    assert_equal before.fetch("last_success_at") + CalendarFeedRefresh::INTERVAL, before.fetch("next_refresh_at")
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      refute ActiveRecord::Base.connection_pool.active_connection?
      scheduled_calendar.sub("Synthetic gathering", "Updated synthetic gathering")
    }) do
      response = post("#{subscription_path}/#{feed}/refresh", {})
      assert_equal 200, response.status, response.body
      assert_includes response.body, "Updated synthetic gathering"
      refute_includes response.body, "private-token"
      summary = JSON.parse(response.body).fetch("circle").fetch("calendarFeeds").first
      assert_equal "success", summary.fetch("lastCheckStatus")
      assert summary.fetch("lastAttemptAt")
      assert_equal 429, post("#{subscription_path}/#{feed}/refresh", {}).status
      Security::ATTEMPTS.clear
      assert_equal 429, post("#{subscription_path}/#{feed}/refresh", {}).status
    end
  end

  def test_refresh_authorization_before_fetch_and_after_revocation
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    path = "#{subscription_path}/#{feed}/refresh"
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "Unauthorized fetch" }) do
      assert_equal 401, post(path, {}, cookie: nil).status
      assert_equal 400, post(path, { url: "https://example.test" }).status
      assert_equal 400, post(path + "?extra=1", {}).status
      assert_equal 404, post("#{subscription_path}/missing/refresh", {}).status
      set_role("member")
      assert_equal 403, post(path, {}).status
      set_role("organizer")
    end
    original = refresh_row(feed).fetch("snapshot")
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      set_role("member")
      calendar
    }) { assert_equal 403, post(path, {}).status }
    assert_equal original, refresh_row(feed).fetch("snapshot")
    set_role("organizer")
    Security::ATTEMPTS.clear
    Database.write { |db| db.execute("UPDATE calendar_feeds SET last_attempt_at=NULL WHERE id=?", [feed]) }
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      Database.write { |db| db.execute("DELETE FROM sessions") }
      calendar
    }) { assert_equal 401, post(path, {}).status }
    assert_equal original, refresh_row(feed).fetch("snapshot")
  end

  def test_scheduled_claims_recovery_failures_and_public_withdrawal
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    post("#{subscription_path}/#{feed}/edit", { name: "Synthetic public", visibility: "public" })
    due = refresh_row(feed).fetch("next_refresh_at")
    assert_nil Database.write { |db| CalendarFeedRefresh.claim(db, now: due - 1) }
    claim = Database.write { |db| CalendarFeedRefresh.claim(db, now: due) }
    assert_equal due, refresh_row(feed).fetch("last_due_at")
    assert_nil Database.write { |db| CalendarFeedRefresh.claim(db, now: due) }
    assert_equal due + CalendarFeedRefresh::INTERVAL, refresh_row(feed).fetch("next_refresh_at")
    snapshot = refresh_row(feed).fetch("snapshot")
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      refute ActiveRecord::Base.connection_pool.active_connection?
      "not a calendar"
    }) do
      failure = CalendarFeedRefresh.fetch(claim, now: due)
      assert_equal({ failed: true }, failure)
      assert_equal :failed, Database.write { |db| CalendarFeedRefresh.finish(db, claim, failure, now: due) }
    end
    assert_equal snapshot, refresh_row(feed).fetch("snapshot")
    assert_equal "failed", refresh_row(feed).fetch("last_check_status")
    assert_equal 1, Database.with_connection { |db| db.get_first_value("SELECT count(*) FROM public_calendar_events") }
    retry_at = due + CalendarFeedRefresh::INTERVAL
    crashed = Database.write { |db| CalendarFeedRefresh.claim(db, now: retry_at) }
    recovered = Database.write { |db| CalendarFeedRefresh.claim(db, now: retry_at + CalendarFeedRefresh::INTERVAL) }
    assert_equal :superseded, Database.write { |db| CalendarFeedRefresh.finish(db, crashed, { events: [] }) }
    assert_equal :success, Database.write { |db| CalendarFeedRefresh.finish(db, recovered, { events: [] }) }
    assert_equal 0, Database.with_connection { |db| db.get_first_value("SELECT count(*) FROM public_calendar_events") }
    assert_equal retry_at + 2 * CalendarFeedRefresh::INTERVAL, refresh_row(feed).fetch("next_refresh_at")
  end

  def test_edit_remove_and_newer_attempt_supersede_inflight_results
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    now = Security.now
    claim = Database.write { |db| CalendarFeedRefresh.claim(db, circle_id: @circle, id: feed, now: now) }
    newer = Database.write { |db| CalendarFeedRefresh.claim(db, circle_id: @circle, id: feed, now: now + 60_000) }
    assert_equal :superseded, Database.write { |db| CalendarFeedRefresh.finish(db, claim, { events: [] }) }
    post("#{subscription_path}/#{feed}/edit", { name: "Edited", visibility: "private" })
    assert_equal :superseded, Database.write { |db| CalendarFeedRefresh.finish(db, newer, { events: [] }) }
    assert_equal "Edited", JSON.parse(get("#{subscription_path}/#{feed}").body).fetch("name")
    removed = Database.write { |db| CalendarFeedRefresh.claim(db, circle_id: @circle, id: feed, now: now + 120_000) }
    post("#{subscription_path}/#{feed}/remove", {})
    assert_equal :superseded, Database.write { |db| CalendarFeedRefresh.finish(db, removed, { events: [] }) }
    assert_nil refresh_row(feed)
  end

  def test_scheduled_refresh_runs_without_browser_and_loading_environment_does_not_start_worker
    refute Thread.list.any? { |thread| thread.name == "calendar-feed-refresh" }
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    Database.write { |db| db.execute("UPDATE calendar_feeds SET next_refresh_at=0 WHERE id=?", [feed]) }
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      refute ActiveRecord::Base.connection_pool.active_connection?
      scheduled_calendar.sub("Synthetic gathering", "Scheduled synthetic update")
    }) { assert CalendarFeedRefresh.refresh_due }
    assert_includes get("/api/circles/#{@circle}").body, "Scheduled synthetic update"
    refute CalendarFeedRefresh.refresh_due
    set_role("member")
    response = get("/api/circles/#{@circle}").body
    refute_includes response, "lastCheckStatus"
    refute_includes response, "lastAttemptAt"
  end

  def test_refresh_reconciles_updates_restrictions_cancellations_and_failures
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    post("#{subscription_path}/#{feed}/edit", { name: "Public synthetic", visibility: "public" })
    copy_id = Database.with_connection { |db| db.get_first_value("SELECT id FROM public_calendar_events") }
    [
      [scheduled_calendar.sub("Synthetic gathering", "Changed synthetic title"), "success", 1],
      [CalendarFeedFetcher::Error.new(:temporary), "failed", 1],
      [scheduled_calendar.sub("END:VEVENT", "RRULE:FREQ=MONTHLY\r\nEND:VEVENT"), "failed", 1],
      [scheduled_calendar.sub("SUMMARY:", "CLASS:PRIVATE\r\nSUMMARY:"), "success", 0],
      [scheduled_calendar, "success", 1],
      [scheduled_calendar.sub("SUMMARY:", "STATUS:CANCELLED\r\nSUMMARY:"), "success", 0]
    ].each do |bytes, status, copies|
      before = refresh_row(feed)
      Database.write { |db| db.execute("UPDATE calendar_feeds SET next_refresh_at=0 WHERE id=?", [feed]) }
      stub(CalendarFeedFetcher, :fetch, ->(_) { raise bytes if bytes.is_a?(Exception); bytes }) { assert CalendarFeedRefresh.refresh_due }
      after = refresh_row(feed)
      assert_equal status, after.fetch("last_check_status")
      assert_equal after.fetch("last_attempt_at") + CalendarFeedRefresh::INTERVAL, after.fetch("next_refresh_at")
      assert_equal copies, Database.with_connection { |db| db.get_first_value("SELECT count(*) FROM public_calendar_events") }
      if status == "failed"
        assert_equal before.fetch("snapshot"), after.fetch("snapshot")
        assert_equal before.fetch("last_success_at"), after.fetch("last_success_at")
      elsif copies == 1 && bytes.include?("Changed synthetic title")
        copy = get("/api/public-listings/#{copy_id}", cookie: nil)
        assert_equal 200, copy.status
        assert_includes copy.body, "Changed synthetic title"
      end
    end
    assert_equal 404, get("/api/public-listings/#{copy_id}", cookie: nil).status
  end

  def test_refresh_denies_removed_members_even_when_fetch_fails
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    snapshot = refresh_row(feed).fetch("snapshot")
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      Database.write { |db| db.execute("DELETE FROM members") }
      raise CalendarFeedFetcher::Error.new(:temporary)
    }) { assert_equal 404, post("#{subscription_path}/#{feed}/refresh", {}).status }
    assert_equal snapshot, refresh_row(feed).fetch("snapshot")
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "Nonmember must not fetch" }) do
      assert_equal 404, post("#{subscription_path}/#{feed}/refresh", {}).status
      assert_equal 404, post("/api/circles/missing/calendar-feeds/#{feed}/refresh", {}).status
    end
  end

  def test_scheduler_shutdown_waits_for_inflight_work_and_stops_claiming
    started = Queue.new
    release = Queue.new
    calls = 0
    scheduler = CalendarFeedRefreshScheduler.new
    stub(CalendarFeedRefresh, :refresh_due, -> {
      calls += 1
      started << true
      release.pop
      true
    }) do
      scheduler.start
      Timeout.timeout(2) { started.pop }
      stopper = Thread.new { scheduler.stop }
      refute stopper.join(0.02), "shutdown must wait for the in-flight operation"
      release << true
      assert stopper.join(2), "shutdown must join its worker"
      assert_equal 1, calls
      refute Thread.list.any? { |thread| thread.name == "calendar-feed-refresh" }
    end
  ensure
    release << true if release
    scheduler&.stop
  end

  def test_backfill_is_bounded_and_due_selection_is_indexed
    now = Security.now
    Database.write do |db|
      103.times do |index|
        id = "synthetic-backfill-#{index}"
        config = StorageEncryption.encrypt(JSON.generate({ url: "https://calendar.example.test/feed", name: "Synthetic backfill" }), "calendar_feeds", @circle, id, "config")
        snapshot = StorageEncryption.encrypt("[]", "calendar_feeds", @circle, id, "snapshot")
        db.execute("INSERT INTO calendar_feeds (id,circle_id,config,snapshot,last_success_at,created_at) VALUES (?,?,?,?,?,?)", [id, @circle, config, snapshot, now, now])
      end
      assert_nil CalendarFeedRefresh.claim(db, now: now)
      assert_equal 3, db.get_first_value("SELECT count(*) FROM calendar_feeds WHERE next_refresh_at IS NULL")
      assert_nil CalendarFeedRefresh.claim(db, now: now)
      assert_equal 0, db.get_first_value("SELECT count(*) FROM calendar_feeds WHERE next_refresh_at IS NULL")
      assert_equal 103, db.get_first_value("SELECT count(*) FROM calendar_feeds WHERE next_refresh_at=?", [now + CalendarFeedRefresh::INTERVAL])
      plan = db.execute("EXPLAIN QUERY PLAN SELECT * FROM calendar_feeds WHERE next_refresh_at<=? ORDER BY next_refresh_at,id LIMIT 1", [now])
      assert_includes JSON.generate(plan), "calendar_feeds_due_order"
    end
  end

  def test_actual_puma_boot_refreshes_without_http_and_shuts_down
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    Database.write { |db| db.execute("UPDATE calendar_feeds SET next_refresh_at=NULL,last_success_at=0 WHERE id=?", [feed]) }
    children = []
    2.times do |index|
      log = File.join(SANDBOX, "puma-smoke-#{index}.log")
      pid = Process.spawn({ "RUBYOPT" => "-r#{Rails.root.join('tests/support/calendar_refresh_puma_fetch.rb')}", "PORT" => "0" },
        "bundle", "exec", "puma", "-C", "config/puma.rb", out: log, err: log)
      children << [pid, log]
    end
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 12
    loop do
      booted = children.all? { |_, log| File.exist?(log) && File.read(log).include?("Use Ctrl-C to stop") }
      break if booted && refresh_row(feed).fetch("last_check_status") == "success" && refresh_row(feed).fetch("refresh_attempt") > 0
      flunk "Puma hooks did not refresh the due synthetic feed" if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
      sleep 0.05
    end
    assert_includes get("/api/circles/#{@circle}").body, "Offline Puma scheduled update"
    assert_equal 1, refresh_row(feed).fetch("refresh_attempt")
    until children.empty?
      pid, log = children.first
      Process.kill("TERM", pid)
      Timeout.timeout(5) { Process.wait(pid) }
      children.shift
      assert($?.success? || $?.termsig == Signal.list.fetch("TERM"), File.read(log))
      refute_includes File.read(log), "ThreadError"
    end
  ensure
    children&.each do |pid, _|
      Process.kill("TERM", pid) rescue nil
      Process.wait(pid) rescue nil
    end
  end

  def test_create_public_feed_and_enforce_organizer_controls
    stub(CalendarFeedFetcher, :fetch, ->(_) { scheduled_calendar }) do
      response = post(subscription_path, { url: "https://calendar.example.test/private-token", name: "Public source", visibility: "public" })
      assert_equal 200, response.status, response.body
      feed = JSON.parse(response.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
      assert_equal "public", JSON.parse(get("#{subscription_path}/#{feed}").body).fetch("visibility")
      set_role("member")
      assert_equal 403, post(subscription_path, { url: "https://calendar.example.test/other", name: "Other", visibility: "public" }).status
      assert_equal 403, post("#{subscription_path}/#{feed}/edit", { name: "Changed", visibility: "private" }).status
      assert_equal 403, post("#{subscription_path}/#{feed}/remove", {}).status
      assert_equal 403, get("#{subscription_path}/#{feed}").status
      assert_equal 200, get("/api/public-listings?calendar=1", cookie: nil).status
      assert_equal 401, get("/api/circles/#{@circle}", cookie: nil).status
    end
  end

  def test_public_copies_are_calendar_only_and_revoke_immediately
    feed = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    assert_equal 200, post("#{subscription_path}/#{feed}/edit", { name: "Public source", visibility: "public" }).status
    list = JSON.parse(get("/api/public-listings?calendar=1", cookie: nil).body).fetch("listings")
    assert_equal 1, list.length
    copy = list.first
    assert_equal "Public source", copy.fetch("sourceName")
    member = JSON.parse(get("/api/circles/#{@circle}").body).fetch("calendarEvents").first
    assert_equal member.fetch("startsAt"), copy.fetch("startsAt")
    assert_equal member.fetch("endsAt"), copy.fetch("endsAt")
    assert_equal member.fetch("timeZone"), copy.fetch("timeZone")
    local = TZInfo::Timezone.get(copy.fetch("timeZone")).utc_to_local(Time.iso8601(copy.fetch("startsAt")))
    assert_equal member.fetch("date"), local.strftime("%F")
    assert_equal member.fetch("time"), local.strftime("%H:%M")
    assert_equal "public", copy.fetch("visibility")
    assert_equal "https://video.example.test/room", copy.fetch("videoLink")
    refute_includes JSON.generate(copy), "private-token"
    refute_includes JSON.generate(copy), feed
    refute_includes JSON.generate(copy), "synthetic-event"
    refute copy.key?("event_key")
    assert_empty JSON.parse(get("/api/public-listings", cookie: nil).body).fetch("listings")
    direct = "/api/public-listings/#{copy.fetch('id')}"
    assert_equal 200, get(direct, cookie: nil).status
    assert_equal 404, get("/api/public-listings/#{feed}", cookie: nil).status
    assert_equal 200, post("#{subscription_path}/#{feed}/edit", { name: "Renamed public", visibility: "public" }).status
    assert_equal "Renamed public", JSON.parse(get(direct, cookie: nil).body).fetch("sourceName")
    Database.with_connection do |db|
      row = db.get_first_row("SELECT * FROM public_calendar_events")
      refute_includes row.fetch("payload"), "Synthetic"
      assert_raises(StorageEncryption::Invalid) { StorageEncryption.decrypt(row.fetch("payload"), "public_calendar_events", feed, row.fetch("event_key"), "wrong-id") }
      assert_equal 3, db.get_first_value("SELECT generation FROM calendar_feeds WHERE id=?", [feed])
    end
    assert_equal 200, post("#{subscription_path}/#{feed}/edit", { name: "Private again", visibility: "private" }).status
    assert_equal 404, get(direct, cookie: nil).status
    assert_empty JSON.parse(get("/api/public-listings?calendar=1", cookie: nil).body).fetch("listings")
    post("#{subscription_path}/#{feed}/edit", { name: "Public again", visibility: "public" })
    next_id = JSON.parse(get("/api/public-listings?calendar=1", cookie: nil).body).fetch("listings").first.fetch("id")
    assert_equal 200, post("#{subscription_path}/#{feed}/remove", {}).status
    assert_equal 404, get("/api/public-listings/#{next_id}", cookie: nil).status
    Database.with_connection { |db| assert_equal 0, db.get_first_value("SELECT count(*) FROM public_calendar_events") }
  end

  def test_reconciliation_handles_cancellation_classes_expiry_and_empty_public_feeds
    Database.write do |db|
      store = CalendarFeedStore.new(db, @circle)
      events = CalendarFeedSchedule.parse(scheduled_calendar, time_zone: "UTC", source_url: "https://calendar.example.test/private-token")
      id = store.create("https://calendar.example.test/private-token", "Public fixture", events, "public")
      first_id = db.get_first_value("SELECT id FROM public_calendar_events")
      store.reconcile(id)
      assert_equal first_id, db.get_first_value("SELECT id FROM public_calendar_events")
      %w[PRIVATE CONFIDENTIAL UNKNOWN].each do |classification|
        changed = scheduled_calendar.sub("SUMMARY:", "CLASS:#{classification}\r\nSUMMARY:")
        snapshot = CalendarFeedSchedule.parse(changed, time_zone: "UTC", source_url: "https://calendar.example.test/private-token")
        db.execute("UPDATE calendar_feeds SET snapshot=? WHERE id=?", [StorageEncryption.encrypt(JSON.generate(snapshot), "calendar_feeds", @circle, id, "snapshot"), id])
        store.reconcile(id)
        assert_equal 0, db.get_first_value("SELECT count(*) FROM public_calendar_events")
      end
      db.execute("UPDATE calendar_feeds SET snapshot=? WHERE id=?", [StorageEncryption.encrypt(JSON.generate(events), "calendar_feeds", @circle, id, "snapshot"), id])
      store.reconcile(id)
      assert_equal 1, db.get_first_value("SELECT count(*) FROM public_calendar_events")
      cancelled = scheduled_calendar.sub("SUMMARY:", "STATUS:CANCELLED\r\nSUMMARY:")
      snapshot = CalendarFeedSchedule.parse(cancelled, time_zone: "UTC", source_url: "https://calendar.example.test/private-token")
      assert_empty snapshot
      db.execute("UPDATE calendar_feeds SET snapshot=? WHERE id=?", [StorageEncryption.encrypt(JSON.generate(snapshot), "calendar_feeds", @circle, id, "snapshot"), id])
      store.reconcile(id)
      assert_equal 0, db.get_first_value("SELECT count(*) FROM public_calendar_events")
      empty_id = store.create("https://calendar.example.test/empty", "Empty public", [], "public")
      assert_equal "public", store.details(empty_id).fetch(:visibility)
      db.execute("UPDATE calendar_feeds SET snapshot=? WHERE id=?", [StorageEncryption.encrypt(JSON.generate(events), "calendar_feeds", @circle, id, "snapshot"), id])
      store.reconcile(id)
      db.execute("UPDATE public_calendar_events SET expires_at=?", [Time.now.to_i - 1])
    end
    assert_empty JSON.parse(get("/api/public-listings?calendar=1", cookie: nil).body).fetch("listings")
    id = Database.with_connection { |db| db.get_first_value("SELECT id FROM public_calendar_events") }
    assert_equal 404, get("/api/public-listings/#{id}", cookie: nil).status
  end

  def test_mixed_calendar_pagination_does_not_read_private_snapshots
    Database.write do |db|
      store = CalendarFeedStore.new(db, @circle)
      events = CalendarFeedSchedule.parse(scheduled_calendar, time_zone: "UTC", source_url: "https://calendar.example.test/private-token")
      store.create("https://calendar.example.test/private-token", "Public source", events, "public")
      store.create("https://calendar.example.test/private", "Private source", events)
      db.execute("UPDATE calendar_feeds SET config='unreadable',snapshot='unreadable' WHERE circle_id=?", [@circle])
      55.times do |n|
        id = SecureRandom.uuid
        date = events.first.fetch("date")
        payload = StorageEncryption.encrypt({ "title" => "Publication #{n}", "summary" => "", "time" => "" }, "publications", @circle, id, date)
        db.execute("INSERT INTO publications (id,circle_id,record_id,plugin_id,date,payload) VALUES (?,?,?,?,?,?)", [id, @circle, id, "events", date, payload])
      end
    end
    first = JSON.parse(get("/api/public-listings?calendar=1", cookie: nil).body)
    assert_equal 50, first.fetch("listings").length
    second = JSON.parse(get("/api/public-listings?calendar=1&after=#{first.fetch('next')}", cookie: nil).body)
    combined = first.fetch("listings") + second.fetch("listings")
    assert_equal 56, combined.length
    assert_equal 56, combined.map { |item| item.fetch("id") }.uniq.length
    assert_equal combined, combined.sort_by { |item| item.values_at("date", "id") }
    assert_equal 1, combined.count { |item| item["sourceName"] }
    assert_nil second.fetch("next")
  end

  def test_private_subscriptions_are_separate_encrypted_rows_with_allowlisted_projections
    response = save_feed
    assert_equal 200, response.status, response.body
    view = JSON.parse(response.body).fetch("circle")
    assert_empty view.fetch("records")
    assert_equal 1, view.fetch("calendarFeeds").length
    event = view.fetch("calendarEvents").first
    assert_equal "Synthetic gathering", event.fetch("title")
    assert_equal "Synthetic source", event.fetch("sourceName")
    assert_equal "private", event.fetch("visibility")
    assert_equal "https://video.example.test/room", event.fetch("videoLink")
    refute_includes response.body, "private-token"
    refute_includes get("/api/circles/#{@circle}").body, "private-token"
    id = view.fetch("calendarFeeds").first.fetch("id")
    details = get("#{subscription_path}/#{id}")
    assert_equal 200, details.status
    assert_equal "no-store", details["cache-control"]
    assert_equal "https://calendar.example.test/private-token", JSON.parse(details.body).fetch("url")
    Database.with_connection do |db|
      row = db.get_first_row("SELECT * FROM calendar_feeds WHERE id=?", [id])
      assert_equal "private", row.fetch("visibility")
      assert_equal 1, row.fetch("generation")
      assert_equal row.fetch("last_success_at") + CalendarFeedRefresh::INTERVAL, row.fetch("next_refresh_at")
      assert_equal 0, row.fetch("refresh_attempt")
      %w[config snapshot].each do |column|
        refute_includes row.fetch(column), "Synthetic"
        refute_includes row.fetch(column), "private-token"
        assert_raises(StorageEncryption::Invalid) { StorageEncryption.decrypt(row.fetch(column), "calendar_feeds", @circle, "wrong-row", column) }
        assert_raises(StorageEncryption::Invalid) { StorageEncryption.decrypt(row.fetch(column), "calendar_feeds", "wrong-circle", id, column) }
      end
      assert_raises(StorageEncryption::Invalid) { StorageEncryption.decrypt(row.fetch("config"), "calendar_feeds", @circle, id, "snapshot") }
      assert_empty JSON.parse(CircleStore.new(db).membership(@circle, @user).fetch("workspace")).fetch("records")
    end
    set_role("member")
    member = get("/api/circles/#{@circle}")
    assert_equal 200, member.status
    refute JSON.parse(member.body).key?("calendarFeeds")
    assert_equal 1, JSON.parse(member.body).fetch("calendarEvents").length
    refute_includes member.body, "private-token"
    assert_equal 403, get("#{subscription_path}/#{id}").status
    assert_equal 403, post("#{subscription_path}/#{id}/edit", { name: "Changed" }).status
    assert_equal 403, post("#{subscription_path}/#{id}/remove", {}).status
    assert_equal 401, get("#{subscription_path}/#{id}", cookie: nil).status
  end

  def test_multiple_feeds_rename_remove_and_cross_circle_isolation_without_network
    first = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    second = JSON.parse(save_feed("Another source").body).fetch("circle").fetch("calendarFeeds").find { |feed| feed.fetch("id") != first }.fetch("id")
    other = JSON.parse(post("/api/circles", { name: "Other synthetic circle", timeZone: "UTC" }).body).fetch("selectedCircle")
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "edit/remove/details must not fetch" }) do
      %w[edit remove].each do |action|
        body = action == "edit" ? { name: "Cross-circle" } : {}
        assert_equal 404, post("/api/circles/#{other}/calendar-feeds/#{first}/#{action}", body).status
      end
      assert_equal 404, get("/api/circles/#{other}/calendar-feeds/#{first}").status
      result = post("#{subscription_path}/#{first}/edit", { name: "Renamed source" })
      assert_equal 200, result.status, result.body
      refute_includes result.body, "private-token"
      assert_equal "Renamed source", JSON.parse(get("#{subscription_path}/#{first}").body).fetch("name")
      assert_equal 200, post("#{subscription_path}/#{first}/remove", {}).status
      remaining = JSON.parse(get("/api/circles/#{@circle}").body)
      assert_equal [second], remaining.fetch("calendarFeeds").map { |feed| feed.fetch("id") }
      assert_equal 1, remaining.fetch("calendarEvents").length
      assert_equal 404, get("#{subscription_path}/#{first}").status
    end
  end

  def test_projection_uses_current_circle_zone_without_fetching_again
    result = save_feed
    assert_equal 200, result.status
    before = JSON.parse(result.body).fetch("circle").fetch("calendarEvents").first
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "time zone changes do not fetch" }) do
      response = post("/api/circles/#{@circle}/settings", { name: "Fixture circle", timeZone: "America/Denver" })
      assert_equal 200, response.status, response.body
      event = JSON.parse(response.body).fetch("circle").fetch("calendarEvents").first
      local = TZInfo::Timezone.get("America/Denver").utc_to_local(Time.iso8601(event.fetch("startsAt")))
      assert_equal local.strftime("%F"), event.fetch("date")
      assert_equal local.strftime("%H:%M"), event.fetch("time")
      assert_equal before.fetch("id"), event.fetch("id")
      refute_equal before.fetch("time"), event.fetch("time")
      refute_includes response.body, "private-token"
    end
  end

  def test_save_checks_authorization_names_and_capacity_before_network
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "must reject before fetching" }) do
      ["", "  ", "https://calendar.example.test/private-token", "Use webcal://example.test/x"].each do |name|
        assert_equal 400, post(subscription_path, { url: "https://calendar.example.test/private-token", name: name }).status
      end
      assert_equal 401, post(subscription_path, {}, cookie: nil).status
      set_role("member")
      assert_equal 403, post(subscription_path, { url: "synthetic input", name: "Source" }).status
      assert_equal 404, post("/api/circles/missing/calendar-feeds", { url: "synthetic input", name: "Source" }).status
    end
    set_role("organizer")
    8.times { |i| assert_equal 200, save_feed("Source #{i}").status }
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "capacity must precede fetch" }) do
      assert_equal 409, post(subscription_path, { url: "synthetic input", name: "Ninth source" }).status
    end
  end

  def test_nonmembers_cannot_read_or_mutate_feeds_or_start_a_fetch
    id = JSON.parse(save_feed.body).fetch("circle").fetch("calendarFeeds").first.fetch("id")
    Database.write { |db| db.execute("DELETE FROM members WHERE circle_id=? AND user_id=?", [@circle, @user]) }
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "nonmembers must not fetch" }) do
      assert_equal 404, get("#{subscription_path}/#{id}").status
      assert_equal 404, post("#{subscription_path}/#{id}/edit", { name: "Source" }).status
      assert_equal 404, post("#{subscription_path}/#{id}/remove", {}).status
      assert_equal 404, post(subscription_path, { url: "synthetic input", name: "Source" }).status
    end
  end

  def test_save_rechecks_capacity_inside_write
    stub(CalendarFeedFetcher, :fetch, ->(_) {
      Database.write do |db|
        store = CalendarFeedStore.new(db, @circle)
        8.times { |i| store.create("https://calendar.example.test/#{i}", "Source #{i}", []) }
      end
      scheduled_calendar
    }) do
      assert_equal 409, post(subscription_path, { url: "synthetic input", name: "Source" }).status
    end
    Database.with_connection { |db| assert_equal 8, db.get_first_value("SELECT count(*) FROM calendar_feeds") }
  end

  def test_save_rechecks_live_membership_session_and_zone_inside_write
    [:role, :session, :zone, :failure].each do |kind|
      set_role("organizer")
      stub(CalendarFeedFetcher, :fetch, ->(_) {
        refute ActiveRecord::Base.connection_pool.active_connection?
        if kind == :session
          Database.write { |db| db.execute("DELETE FROM sessions") }
        elsif kind == :zone
          Database.write { |db| CircleStore.new(db).settings(CircleStore.new(db).membership(@circle, @user), { "name" => "Fixture circle", "timeZone" => "America/Denver" }) }
        else
          set_role("member")
        end
        raise CalendarFeedFetcher::Error.new(:temporary) if kind == :failure
        scheduled_calendar
      }) do
        expected = kind == :session ? 401 : kind == :zone ? 409 : 403
        assert_equal expected, post(subscription_path, { url: "synthetic input", name: "Source" }).status
      end
      if kind == :session
        login = post("/api/login", { handle: "fixture", password: "synthetic calendar password" }, cookie: nil)
        @cookie = login["set-cookie"].split(";").first
      end
      Database.with_connection { |db| assert_equal 0, db.get_first_value("SELECT count(*) FROM calendar_feeds") }
    end
  end

  def test_oversized_expansion_is_rejected_without_storage
    bytes = scheduled_calendar.sub("SUMMARY:Synthetic gathering", "SUMMARY:#{'x' * 400}").sub("END:VEVENT", "RRULE:FREQ=DAILY;COUNT=366\r\nEND:VEVENT")
    stub(CalendarFeedFetcher, :fetch, ->(_) { bytes }) do
      result = post(subscription_path, { url: "synthetic input", name: "Source" })
      assert_equal 422, result.status
      refute_includes result.body, "synthetic input"
    end
    Database.with_connection { |db| assert_equal 0, db.get_first_value("SELECT count(*) FROM calendar_feeds") }
  end

  def test_named_empty_unnamed_and_url_named_calendars_return_only_safe_name_without_storage
    before = Database.with_connection { |db| db.get_first_value("SELECT workspace FROM circles WHERE id=?", [@circle]) }
    [ [calendar("Synthetic calendar"), "Synthetic calendar"], [calendar, ""],
      [calendar("https://calendar.example.test/"), ""], [calendar("webcal://calendar.example.test/"), ""] ].each do |bytes, expected|
      stub(CalendarFeedFetcher, :fetch, ->(url) {
        assert_equal "synthetic input", url
        refute ActiveRecord::Base.connection_pool.active_connection?, "network must not hold a connection"
        bytes
      }) do
        response = post(@path, { url: "synthetic input" })
        assert_equal 200, response.status, response.body
        assert_equal({ "name" => expected }, JSON.parse(response.body))
        assert_equal "no-store", response["cache-control"]
      end
    end
    after = Database.with_connection { |db| db.get_first_value("SELECT workspace FROM circles WHERE id=?", [@circle]) }
    assert_equal before, after
  end

  def test_distinct_sanitized_failures
    cases = [
      ["<html><title>synthetic sign-in</title></html>".b, 422, /webpage or sign-in/],
      ["invalid synthetic data".b, 422, /valid iCalendar/],
      [CalendarFeedFetcher::Error.new(:inaccessible), 422, /inaccessible/],
      [CalendarFeedFetcher::Error.new(:temporary), 503, /temporarily unavailable/],
      [CalendarFeedFetcher::Error.new(:oversized), 413, /too large/]
    ]
    cases.each do |result, status, message|
      stub(CalendarFeedFetcher, :fetch, ->(_) { raise result if result.is_a?(Exception); result }) do
        response = post(@path, { url: "synthetic input" })
        assert_equal status, response.status
        assert_match message, JSON.parse(response.body).fetch("error")
        refute_includes response.body, "synthetic input"
      end
    end
  end

  def test_denies_missing_session_member_nonmember_and_missing_circle_before_fetch
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "must not fetch" }) do
      assert_equal 401, post(@path, { url: "synthetic input" }, cookie: nil).status
      set_role("member")
      assert_equal 403, post(@path, { url: "synthetic input" }).status
      Database.write { |db| db.execute("DELETE FROM members") }
      assert_equal 404, post(@path, { url: "synthetic input" }).status
      assert_equal 404, post("/api/circles/missing/calendar-feeds/preview", { url: "synthetic input" }).status
    end
  end

  def test_exact_request_and_throttle_before_fetch
    stub(CalendarFeedFetcher, :fetch, ->(_) { flunk "must not fetch" }) do
      [{}, { url: "synthetic input", name: "unexpected" }].each do |body|
        assert_equal 400, post(@path, body).status
      end
      assert_equal 400, post(@path + "?url=synthetic", { url: "synthetic input" }).status
      stub(Security, :throttle!, ->(*_) { raise DomainError.new(429, "Too many attempts. Try again later.") }) do
        assert_equal 429, post(@path, { url: "synthetic input" }).status
      end
    end
    filtered = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters).filter("url" => "synthetic")
    assert_equal "[FILTERED]", filtered.fetch("url")
  end

  def test_real_per_account_throttle_stops_fetching
    calls = 0
    stub(CalendarFeedFetcher, :fetch, ->(_) { calls += 1; calendar }) do
      20.times { assert_equal 200, post(@path, { url: "synthetic input" }).status }
      assert_equal 429, post(@path, { url: "synthetic input" }).status
      assert_equal 20, calls
    end
  end

  def test_live_role_and_session_are_rechecked_after_fetch_even_on_failure
    [:role, :error, :session].each do |kind|
      set_role("organizer")
      stub(CalendarFeedFetcher, :fetch, ->(_) {
        if kind == :session
          Database.write { |db| db.execute("DELETE FROM sessions") }
        else
          set_role("member")
        end
        raise CalendarFeedFetcher::Error.new(:temporary) if kind == :error
        calendar("Synthetic calendar")
      }) do
        assert_equal(kind == :session ? 401 : 403, post(@path, { url: "synthetic input" }).status)
      end
    end
  end
end
