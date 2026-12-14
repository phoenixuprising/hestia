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
    object.define_singleton_method(method) { |*args| replacement.call(*args) }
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
