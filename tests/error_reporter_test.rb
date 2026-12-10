require "minitest/autorun"
require "socket"
require "timeout"
require "tmpdir"
require "fileutils"

TEST_SANDBOX = Dir.mktmpdir("hestia-error-reporter-test")
ENV["DB_ADAPTER"] = "sqlite3"
ENV["DB_PATH"] = File.join(TEST_SANDBOX, "test.sqlite")
ENV["PLUGIN_DIR"] = File.join(TEST_SANDBOX, "plugins")
ENV["APP_ORIGIN"] = "http://localhost:8080"
ENV["BOOTSTRAP_TOKEN"] = "synthetic-error-reporter-test-token"
ENV["HESTIA_STORAGE_KEY_FILE"] = File.join(TEST_SANDBOX, "test-storage-key")
File.write(ENV.fetch("HESTIA_STORAGE_KEY_FILE"), "a" * 64 + "\n", mode: "w", perm: 0o600)
ENV["ERROR_REPORTING_DSN"] = "http://synthetic-key@glitchtip:8000/42"
Minitest.after_run { FileUtils.remove_entry(TEST_SANDBOX) if File.exist?(TEST_SANDBOX) }

require_relative "../config/environment"
require_relative "../app/services/error_reporter"

class ErrorReporterTest < Minitest::Test
  def with_receiver(request_count: 1)
    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    received = Queue.new
    worker = Thread.new do
      request_count.times do
        socket = server.accept
        request = +""
        request << socket.readpartial(4096) until request.include?("\r\n\r\n")
        headers, body = request.split("\r\n\r\n", 2)
        length = headers[/Content-Length: (\d+)/i, 1].to_i
        body ||= +""
        body << socket.readpartial(4096) while body.bytesize < length
        received << [headers, body]
        socket.write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        socket.close
      end
    end
    yield port, received
  ensure
    server&.close
    worker&.join(3)
  end

  def test_posts_sentry_envelope_with_prefix_and_safe_payload
    with_receiver do |port, received|
      reporter = ErrorReporter.configure("http://public-key@glitchtip:8000/prefix/42")
      reporter.instance_variable_get(:@uri).host = "127.0.0.1"
      reporter.instance_variable_get(:@uri).port = port
      reporter.report(RuntimeError.new("SECRET-MESSAGE"))
      headers, body = Timeout.timeout(4) { received.pop }
      assert_match(%r{POST /prefix/api/42/envelope/ HTTP/1\.1}, headers)
      assert_match(/Content-Type: application\/x-sentry-envelope/i, headers)
      envelope, item, event = body.lines.map { |line| JSON.parse(line) }
      refute envelope.key?("dsn")
      assert_equal "event", item.fetch("type")
      assert_equal "application/json", item.fetch("content_type")
      assert_equal envelope.fetch("event_id"), event.fetch("event_id")
      assert_equal %w[event_id exception level message platform tags], event.keys.sort
      assert_equal({ "http.status_code" => "500" }, event.fetch("tags"))
      refute_includes body, "SECRET-MESSAGE"
      assert_includes headers, "sentry_key=public-key"
    end
  end

  def test_reports_distinct_events_for_duplicate_exceptions
    with_receiver(request_count: 2) do |port, received|
      reporter = ErrorReporter.configure("http://public-key@glitchtip:8000/42")
      reporter.instance_variable_get(:@uri).host = "127.0.0.1"
      reporter.instance_variable_get(:@uri).port = port
      exception = RuntimeError.new("synthetic")
      reporter.report(exception)
      reporter.report(exception)
      first = Timeout.timeout(4) { received.pop }
      second = Timeout.timeout(4) { received.pop }
      first_event = JSON.parse(first[1].lines.last)
      second_event = JSON.parse(second[1].lines.last)
      refute_equal first_event.fetch("event_id"), second_event.fetch("event_id")
    end
  end

  def test_safe_frames_keeps_only_existing_app_relative_frames
    reporter = ErrorReporter.configure("http://public-key@glitchtip:8000/42")
    exception = RuntimeError.new
    exception.set_backtrace([
      "#{ErrorReporter::APP_ROOT}/app/services/error_reporter.rb:10:in `report'",
      "/tmp/outside.rb:20:in `call'"
    ])
    frames = reporter.send(:safe_frames, exception)
    assert_equal [{ "filename" => "app/services/error_reporter.rb", "lineno" => 10 }], frames
  end

  def test_invalid_dsn_has_generic_error_without_cause_or_secret
    secret = "https://secret-value@invalid.example/42?SECRET-SENTINEL"
    error = assert_raises(RuntimeError) { ErrorReporter.configure(secret) }
    assert_equal "Invalid ERROR_REPORTING_DSN", error.message
    assert_nil error.cause
    refute_includes error.full_message, "SECRET-SENTINEL"
  end

  def test_normal_endpoint_includes_api_segment
    with_receiver do |port, received|
      reporter = ErrorReporter.configure("http://public-key@glitchtip:8000/42")
      reporter.instance_variable_get(:@uri).host = "127.0.0.1"
      reporter.instance_variable_get(:@uri).port = port
      reporter.report(RuntimeError.new("sentinel"))
      headers, = Timeout.timeout(4) { received.pop }
      assert_match(%r{POST /api/42/envelope/ HTTP/1\.1}, headers)
    end
  end
end

class ProbeController < ApiController
    def domain_error
      raise DomainError.new(422, "expected")
    end

    def busy
      raise ActiveRecord::LockWaitTimeout
    end

    def unavailable
      render plain: "unavailable", status: 503
    end

    def ok
      render plain: "ok"
    end

    def unexpected
      raise RuntimeError, "SECRET-SENTINEL"
    end
end

class ErrorReporterRailsTest < Minitest::Test
  Rails.application.routes.draw do
    get "/__error_probe/domain", to: "probe#domain_error"
    get "/__error_probe/busy", to: "probe#busy"
    get "/__error_probe/unavailable", to: "probe#unavailable"
    get "/__error_probe/ok", to: "probe#ok"
    get "/__error_probe/unexpected", to: "probe#unexpected"
  end

  def setup
    @reporter = Rails.application.config.x.error_reporter
    @uri = @reporter.instance_variable_get(:@uri)
    @original_host = @uri.host
    @original_port = @uri.port
  end

  def teardown
    @uri.host = @original_host
    @uri.port = @original_port
  end

  def test_final_4xx_and_5xx_statuses_are_reported_without_request_context
    with_http_receiver(request_count: 4) do |port, received|
      point_reporter_at(port)
      ["/__error_probe/domain", "/__error_probe/busy", "/__error_probe/unavailable", "/missing-probe-route"].each do |path|
        response = Rack::MockRequest.new(Rails.application).get(path, "HTTP_HOST" => "example.test")
        expected_status = case path
        when "/__error_probe/domain" then 422
        when "/__error_probe/busy", "/__error_probe/unavailable" then 503
        else 404
        end
        assert_equal expected_status, response.status
      end
      events = 4.times.map { JSON.parse(Timeout.timeout(4) { received.pop }[1].lines.last) }
      assert_equal %w[404 422 503 503], events.map { |event| event.fetch("tags").fetch("http.status_code") }.sort
      events.each do |event|
        assert_equal %w[event_id fingerprint level message platform tags], event.keys.sort
        assert_equal ["http.status_code"], event.fetch("tags").keys
      end
    end
  end

  def test_unexpected_500_is_reported_without_exception_or_request_secrets
    with_http_receiver(request_count: 2) do |port, received|
      point_reporter_at(port)
      response = Rack::MockRequest.new(Rails.application).get(
        "/__error_probe/unexpected?token=QUERY-SECRET", "HTTP_HOST" => "example.test", "HTTP_X_SENTINEL" => "HEADER-SECRET"
      )
      assert_equal 500, response.status
      headers, body = Timeout.timeout(4) { received.pop }
      refute_includes headers, "SECRET-SENTINEL"
      refute_includes headers, "HEADER-SECRET"
      refute_includes headers, "QUERY-SECRET"
      refute_includes body, "SECRET-SENTINEL"
      refute_includes body, "HEADER-SECRET"
      refute_includes body, "QUERY-SECRET"
      event = JSON.parse(body.lines.last)
      assert_equal %w[event_id exception level message platform tags], event.keys.sort
      assert_equal({ "http.status_code" => "500" }, event.fetch("tags"))
      assert_equal "HTTP 500", event.fetch("message")
      assert_equal "ruby", event.fetch("platform")
      assert_equal "error", event.fetch("level")
      exception = event.fetch("exception").fetch("values").first
      assert_equal "RuntimeError", exception.fetch("type")
      assert_equal "", exception.fetch("value")
      assert_no_connection(received)
    end
  end

  def test_boundary_rejection_is_reported_once_and_response_is_preserved
    with_http_receiver(request_count: 2) do |port, received|
      point_reporter_at(port)
      response = Rack::MockRequest.new(Rails.application).post(
        "/api/example", "HTTP_HOST" => "example.test", "CONTENT_TYPE" => "application/json", "CONTENT_LENGTH" => "2", "rack.input" => StringIO.new("{}")
      )
      assert_equal 403, response.status
      assert_equal "application/json", response.headers.fetch("content-type")
      assert_equal 403, JSON.parse(Timeout.timeout(4) { received.pop }[1].lines.last).fetch("tags").fetch("http.status_code").to_i
      assert_no_connection(received)
    end
  end

  def test_successful_response_is_not_reported
    with_http_receiver do |port, received|
      point_reporter_at(port)
      response = Rack::MockRequest.new(Rails.application).get("/__error_probe/ok", "HTTP_HOST" => "example.test")
      assert_equal [200, "ok"], [response.status, response.body]
      assert_no_connection(received)
    end
  end

  def test_closed_receiver_does_not_change_500_response
    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    server.close
    point_reporter_at(port)
    response = Rack::MockRequest.new(Rails.application).get(
      "/__error_probe/unexpected", "HTTP_HOST" => "example.test"
    )
    assert_equal 500, response.status
  end

  private

  def point_reporter_at(port)
    @uri.host = "127.0.0.1"
    @uri.port = port
  end

  def with_http_receiver(request_count: 1)
    server = TCPServer.new("127.0.0.1", 0)
    received = Queue.new
    worker = Thread.new do
      request_count.times do
        socket = server.accept
        request = +""
        request << socket.readpartial(4096) until request.include?("\r\n\r\n")
        headers, body = request.split("\r\n\r\n", 2)
        length = headers[/Content-Length: (\d+)/i, 1].to_i
        body ||= +""
        body << socket.readpartial(4096) while body.bytesize < length
        received << [headers, body]
        socket.write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        socket.close
      end
    rescue IOError, EOFError
      nil
    end
    yield server.addr[1], received
  ensure
    server&.close
    worker&.join(3)
  end

  def assert_no_connection(received)
    assert_raises(Timeout::Error) { Timeout.timeout(0.2) { received.pop } }
  end
end
