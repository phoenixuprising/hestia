require "ipaddr"
require "openssl"
require "resolv"
require "socket"
require "timeout"
require "uri"
require_relative "domain_error"

class CalendarFeedFetcher
  MAX_BYTES = 1_048_576
  MAX_HEADER_BYTES = 16_384
  MAX_REDIRECTS = 3
  DEADLINE_SECONDS = 10
  MAX_URL_BYTES = 4096
  Response = Data.define(:status, :headers, :body)
  class DeadlineExceeded < StandardError; end

  class Error < DomainError
    attr_reader :code

    def initialize(code)
      @code = code
      status, message = {
        inaccessible: [422, "Calendar feed is inaccessible."],
        temporary: [503, "Calendar feed is temporarily unavailable."],
        oversized: [413, "Calendar feed is too large."]
      }.fetch(code)
      super(status, message)
    end
  end

  IPV4_DENIED = %w[
    0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16
    172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.52.193.0/24 192.88.99.0/24
    192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24
    224.0.0.0/3
  ].map { |range| IPAddr.new(range) }.freeze
  IPV6_GLOBAL = IPAddr.new("2000::/3")
  IPV6_DENIED = %w[2001::/23 2001:db8::/32 2002::/16 3fff::/20].map { |range| IPAddr.new(range) }.freeze

  def self.fetch(url, resolver: nil, transport: nil, &block)
    new(resolver: resolver, transport: transport).fetch(url, &block)
  end

  def initialize(resolver: nil, transport: nil)
    @resolver = resolver || ->(host) { Resolv::DNS.open { |dns| dns.getaddresses(host).map(&:to_s) } }
    @transport = transport || Transport.new
  end

  def fetch(url)
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + DEADLINE_SECONDS
    Timeout.timeout(DEADLINE_SECONDS, DeadlineExceeded) do
      uri = parse_url(url)
      redirects = 0
      loop do
        addresses = resolve(uri.hostname)
        yield uri.to_s if block_given?
        response = @transport.request(uri: uri, ip: addresses.first, deadline: deadline)
        headers = response.headers
        encoding = headers["content-encoding"]
        fail_with(:inaccessible) if encoding && encoding.downcase != "identity"
        if [301, 302, 303, 307, 308].include?(response.status)
          fail_with(:inaccessible) if redirects >= MAX_REDIRECTS
          location = headers["location"]
          fail_with(:inaccessible) unless location.is_a?(String) && location.bytesize <= MAX_URL_BYTES
          uri = parse_url(URI.join(uri.to_s, location).to_s)
          redirects += 1
          next
        end
        fail_with(:temporary) if response.status == 429 || response.status.between?(500, 599)
        fail_with(:inaccessible) unless response.status == 200
        fail_with(:oversized) if response.body.bytesize > MAX_BYTES
        return response.body.b
      end
    end
  rescue Error => error
    raise error, cause: nil
  rescue DeadlineExceeded, Timeout::Error, SocketError, SystemCallError, EOFError, IOError
    raise Error.new(:temporary), cause: nil
  rescue StandardError
    raise Error.new(:inaccessible), cause: nil
  end

  private

  def fail_with(code)
    raise Error.new(code)
  end

  def parse_url(url)
    fail_with(:inaccessible) unless url.is_a?(String) && url.bytesize <= MAX_URL_BYTES
    fail_with(:inaccessible) if url.match?(/[\x00-\x20\x7f\\]/)
    uri = URI.parse(url.sub(/\Awebcal:/i, "https:"))
    fail_with(:inaccessible) unless uri.is_a?(URI::HTTPS) && uri.host && !uri.host.empty? && !uri.userinfo && !uri.fragment
    fail_with(:inaccessible) unless uri.port.between?(1, 65_535)
    uri
  end

  def resolve(host)
    literal = begin
      IPAddr.new(host)
    rescue IPAddr::InvalidAddressError
      nil
    end
    addresses = literal ? [host] : @resolver.call(host)
    fail_with(:inaccessible) if addresses.empty? || addresses.length > 64
    addresses.each do |address|
      fail_with(:inaccessible) if address.include?("%") || !global?(IPAddr.new(address))
    end
    addresses
  end

  def global?(ip)
    if ip.ipv4?
      IPV4_DENIED.none? { |range| range.include?(ip) }
    else
      interface_prefix = (ip.to_i >> 32) & 0xffff_ffff
      IPV6_GLOBAL.include?(ip) && IPV6_DENIED.none? { |range| range.include?(ip) } &&
        ![0x0000_5efe, 0x0200_5efe].include?(interface_prefix)
    end
  end

  class Transport
    def request(uri:, ip:, deadline:)
      socket = Socket.tcp(ip, uri.port, connect_timeout: remaining(deadline))
      context = OpenSSL::SSL::SSLContext.new
      context.set_params(verify_mode: OpenSSL::SSL::VERIFY_PEER)
      tls = OpenSSL::SSL::SSLSocket.new(socket, context)
      tls.sync_close = true
      tls.hostname = uri.hostname
      tls.connect
      tls.post_connection_check(uri.hostname)
      host = uri.host
      host = "#{host}:#{uri.port}" unless uri.port == 443
      tls.write("GET #{uri.request_uri} HTTP/1.1\r\nHost: #{host}\r\nAccept: text/calendar\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n")
      read_response(tls)
    ensure
      tls&.close
      socket&.close unless socket&.closed?
    end

    private

    def remaining(deadline)
      seconds = deadline - Process.clock_gettime(Process::CLOCK_MONOTONIC)
      raise DeadlineExceeded if seconds <= 0
      seconds
    end

    def read_response(io)
      reader = Reader.new(io)
      status_line = reader.line(MAX_HEADER_BYTES)
      match = /\AHTTP\/1\.[01] ([0-9]{3})(?: [\x20-\x7e]*)?\r\n\z/.match(status_line)
      raise Error.new(:inaccessible) unless match
      status = match[1].to_i
      headers = {}
      budget = MAX_HEADER_BYTES - status_line.bytesize
      loop do
        line = reader.line(budget)
        budget -= line.bytesize
        break if line == "\r\n"
        field = /\A([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*([^\x00-\x08\x0a-\x1f\x7f]*)\r\n\z/.match(line)
        raise Error.new(:inaccessible) unless field
        name = field[1].downcase
        raise Error.new(:inaccessible) if headers.key?(name)
        headers[name] = field[2].strip
      end
      encoding = headers["content-encoding"]
      raise Error.new(:inaccessible) if encoding && encoding.downcase != "identity"
      return Response.new(status: status, headers: headers, body: "".b) unless status == 200

      length = headers["content-length"]
      transfer = headers["transfer-encoding"]
      raise Error.new(:inaccessible) if length && transfer
      body = if transfer
        raise Error.new(:inaccessible) unless transfer.downcase == "chunked"
        read_chunks(reader)
      elsif length
        raise Error.new(:inaccessible) unless /\A[0-9]+\z/.match?(length)
        size = length.to_i
        raise Error.new(:oversized) if size > MAX_BYTES
        reader.exact(size)
      else
        reader.to_end(MAX_BYTES)
      end
      Response.new(status: status, headers: headers, body: body)
    end

    def read_chunks(reader)
      body = "".b
      framing_budget = MAX_HEADER_BYTES
      loop do
        line = reader.line([framing_budget, 128].min)
        framing_budget -= line.bytesize
        raise Error.new(:inaccessible) unless /\A[0-9a-fA-F]+\r\n\z/.match?(line)
        size = line.to_i(16)
        raise Error.new(:oversized) if size > MAX_BYTES - body.bytesize
        if size.zero?
          raise Error.new(:inaccessible) unless reader.exact(2) == "\r\n"
          return body
        end
        body << reader.exact(size)
        raise Error.new(:inaccessible) unless reader.exact(2) == "\r\n"
      end
    end

    class Reader
      def initialize(io)
        @io = io
      end

      def line(limit)
        result = "".b
        loop do
          raise Error.new(:oversized) if result.bytesize >= limit
          result << @io.readpartial(1)
          return result if result.end_with?("\r\n")
        end
      end

      def exact(size)
        result = "".b
        result << @io.readpartial([8192, size - result.bytesize].min) while result.bytesize < size
        result
      end

      def to_end(limit)
        result = "".b
        loop do
          result << @io.readpartial([8192, limit + 1 - result.bytesize].min)
          raise Error.new(:oversized) if result.bytesize > limit
        end
      rescue EOFError
        result
      end
    end
  end
end
