require "openssl"

module Security
  TOKEN = /\A[A-Za-z0-9_-]{43}\z/
  DUMMY_HASH = "#{"00" * 16}.#{"00" * 64}".freeze
  ATTEMPTS = {}
  LOCK = Mutex.new

  module_function

  def prepare!
    raw = ENV.fetch("APP_ORIGIN", "http://localhost:#{ENV.fetch("PORT", 8080)}")
    uri = URI.parse(raw)
    loopback = uri.scheme == "http" && %w[localhost 127.0.0.1 [::1]].include?(uri.host)
    unless (uri.scheme == "https" || loopback) && uri.host.present? && ["", "/"].include?(uri.path) &&
        !uri.userinfo && !uri.query && !uri.fragment
      raise ArgumentError, "Set APP_ORIGIN to an HTTPS origin or a loopback HTTP origin."
    end
    @origin = "#{uri.scheme}://#{uri.host.downcase}"
    @origin += ":#{uri.port}" if uri.port != uri.default_port
    @secure = uri.scheme == "https"
    @cookie = @secure ? "__Host-cg_session" : "cg_session"
    return unless Database.with_connection { |db| setup_required?(db) }

    @bootstrap = ENV.fetch("BOOTSTRAP_TOKEN") { token }
    raise ArgumentError, "BOOTSTRAP_TOKEN must be at least 24 characters." if @bootstrap.length < 24
    $stdout.puts("First-run setup code: #{@bootstrap}") unless ENV.key?("BOOTSTRAP_TOKEN")
  end

  def origin = @origin
  def secure? = @secure
  def cookie = @cookie
  def token = SecureRandom.urlsafe_base64(32)
  def digest(value) = Digest::SHA256.hexdigest(value)
  def now = (Time.now.to_r * 1_000).to_i
  def setup_required?(db) = !db.get_first_value("SELECT 1 FROM users LIMIT 1")

  def bootstrap_matches?(code)
    @bootstrap && code.is_a?(String) && ActiveSupport::SecurityUtils.secure_compare(digest(code), digest(@bootstrap))
  end

  def handle(value)
    handle = value.is_a?(String) ? value.strip.downcase : ""
    Validation.require!(/\A[a-z0-9][a-z0-9_.-]{2,31}\z/.match?(handle), 400,
      "Use 3–32 letters, numbers, periods, hyphens, or underscores for your username.")
    handle
  end

  def password(value, first_use:)
    minimum = first_use ? 12 : 1
    message = first_use ? "Use a password with 12–128 characters." : "Enter your password."
    Validation.require!(value.is_a?(String) && (minimum..128).cover?(Validation.length(value)), 400, message)
    value
  end

  def hash_password(password)
    salt = SecureRandom.random_bytes(16)
    [salt, derive(password, salt)].map { |value| value.unpack1("H*") }.join(".")
  end

  def match_password?(password, hash)
    valid = hash.is_a?(String) && /\A[0-9a-f]{32}\.[0-9a-f]{128}\z/.match?(hash)
    salt, expected = (valid ? hash : DUMMY_HASH).split(".").map { |value| [value].pack("H*") }
    ActiveSupport::SecurityUtils.secure_compare(derive(password, salt), expected) && valid
  end

  def derive(password, salt)
    OpenSSL::KDF.scrypt(password, salt: salt, N: 32_768, r: 8, p: 3, length: 64)
  end

  def throttle!(key, limit, window)
    current = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    LOCK.synchronize do
      if ATTEMPTS.size >= 2_000
        ATTEMPTS.delete_if { |_name, entry| entry.last <= current }
        Validation.require!(ATTEMPTS.size < 2_000 || ATTEMPTS.key?(key), 429, "Too many attempts. Try again later.")
      end
      entry = ATTEMPTS[key]
      entry = ATTEMPTS[key] = [0, current + window] if !entry || entry.last <= current
      Validation.require!(entry.first < limit, 429, "Too many attempts. Try again later.")
      entry[0] += 1
    end
  end
end
