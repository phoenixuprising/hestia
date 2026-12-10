require "uri"
require "net/http"
require "json"
require "securerandom"
require "time"
require "thread"

class ErrorReporter
  CAPACITY = 32
  TIMEOUT = 2
  APP_ROOT = File.expand_path("../..", __dir__)

  def self.configure(raw = ENV["ERROR_REPORTING_DSN"].to_s)
    return nil if raw.empty?

    uri = URI.parse(raw)
    bundled = uri.scheme == "http" && uri.host == "glitchtip" && uri.port == 8000
    external = uri.scheme == "https" && !uri.host.to_s.empty? && uri.port.between?(1, 65_535)
    valid_path = uri.path.match?(%r{\A(?:/[A-Za-z0-9_-]{1,64}){0,8}/[0-9]{1,20}/?\z}) && uri.path.bytesize <= 600
    valid_key = uri.user&.match?(/\A[A-Za-z0-9_-]{1,128}\z/)
    valid = (bundled || external) && valid_key && !uri.password && valid_path && !uri.query && !uri.fragment && !uri.host.to_s.include?("%")
    raise "Invalid ERROR_REPORTING_DSN", cause: nil unless valid

    new(uri)
  rescue URI::InvalidURIError, ArgumentError
    raise "Invalid ERROR_REPORTING_DSN", cause: nil
  end

  def initialize(uri)
    @uri = uri
    @project_id = uri.path.split("/").reject(&:empty?).last
    @prefix = uri.path.sub(%r{/\d+/?\z}, "")
    @public_key = uri.user
    @queue = SizedQueue.new(CAPACITY)
    @worker = Thread.new do
      loop do
        event = @queue.pop
        deliver(event)
      end
    end
    @worker.abort_on_exception = false
  end

  def report_status(status, exception: nil)
    status = Integer(status)
    return unless (400..599).cover?(status)

    event_id = SecureRandom.hex(16)
    event = {
      "event_id" => event_id,
      "timestamp" => Time.now.utc.iso8601,
      "platform" => "ruby",
      "level" => status >= 500 ? "error" : "warning",
      "message" => "HTTP #{status}",
      "tags" => { "http.status_code" => status.to_s }
    }
    if status >= 500 && exception.is_a?(Exception)
      event["exception"] = { "values" => [{ "type" => safe_class(exception), "value" => "", "stacktrace" => { "frames" => safe_frames(exception) } }] }
    else
      event["fingerprint"] = ["http", status.to_s]
    end
    envelope = { "event_id" => event_id }
    item = { "type" => "event", "content_type" => "application/json" }
    @queue.push([envelope, item, event], true)
  rescue ThreadError, StandardError
    nil
  end

  def report(exception)
    report_status(500, exception: exception)
  end

  private

  def safe_class(exception)
    name = exception.class.name.to_s
    name.match?(/\A[A-Z][A-Za-z0-9_:]{0,119}\z/) ? name : "Error"
  end

  def safe_frames(exception)
    exception.backtrace.to_a.first(200).filter_map do |line|
      match = /\A(.+?):(\d+)(?::in .*)?\z/.match(line)
      next unless match
      absolute = File.expand_path(match[1])
      next unless absolute.start_with?(APP_ROOT + File::SEPARATOR)
      relative = absolute.delete_prefix(APP_ROOT + File::SEPARATOR)
      next unless relative.match?(%r{\Aapp/(?:controllers|models|services)/[A-Za-z0-9_/-]+\.rb\z})
      next unless File.file?(absolute)
      { "filename" => relative, "lineno" => match[2].to_i }
    end.first(40).reverse
  end

  def deliver(tuple)
    header, item, event = tuple
    path = "#{@prefix}/api/#{@project_id}/envelope/"
    body = [JSON.generate(header), JSON.generate(item), JSON.generate(event)].join("\n") + "\n"
    http = Net::HTTP.new(@uri.host, @uri.port, nil)
    http.use_ssl = @uri.scheme == "https"
    http.max_retries = 0
    http.open_timeout = TIMEOUT
    http.read_timeout = TIMEOUT
    http.write_timeout = TIMEOUT if http.respond_to?(:write_timeout=)
    request = Net::HTTP::Post.new(path, "Content-Type" => "application/x-sentry-envelope", "X-Sentry-Auth" => "Sentry sentry_version=7, sentry_client=hestia/1, sentry_key=#{@public_key}")
    request.body = body
    http.request(request)
  rescue StandardError
    nil
  end
end
