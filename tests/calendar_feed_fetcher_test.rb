require "minitest/autorun"
require "stringio"
require_relative "../app/services/calendar_feed_fetcher"

class CalendarFeedFetcherTest < Minitest::Test
  Fetcher = CalendarFeedFetcher
  PUBLIC_IP = "93.184.216.34"
  FEED = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n".b

  class FakeTransport
    attr_reader :requests

    def initialize(responses)
      @responses = responses
      @requests = []
    end

    def request(**request)
      @requests << request
      response = @responses.shift
      raise response if response.is_a?(Exception)
      response
    end
  end

  def response(status = 200, headers = {}, body = FEED)
    Fetcher::Response.new(status: status, headers: headers, body: body)
  end

  def fetch(url = "https://calendar.example/feed", addresses: [PUBLIC_IP], responses: [response])
    @resolved = []
    @transport = FakeTransport.new(responses)
    Fetcher.fetch(url, resolver: ->(host) { @resolved << host; addresses }, transport: @transport)
  end

  def assert_error(code)
    error = assert_raises(Fetcher::Error) { yield }
    assert_kind_of DomainError, error
    assert_equal code, error.code
    assert_nil error.cause
    refute_match(/calendar\.example|secret|token|93\.184/, error.message)
    error
  end

  def test_https_and_webcal_return_binary_bytes_with_a_pinned_address
    ["https", "webcal"].each do |scheme|
      assert_equal FEED, fetch("#{scheme}://calendar.example/feed?token=secret")
      request = @transport.requests.fetch(0)
      assert_equal "https", request[:uri].scheme
      assert_equal PUBLIC_IP, request[:ip]
      assert_equal ["calendar.example"], @resolved
      assert_operator request[:deadline], :>, Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end
  end

  def test_yields_only_validated_fetch_targets_with_at_most_four_targets
    urls = (0..3).map { |index| "https://synthetic.example.test/feed-#{index}?bearer=synthetic-#{index}" }
    transport = FakeTransport.new(urls.drop(1).map { |url| response(302, { "location" => url }) } + [response])
    targets = []
    result = Fetcher.fetch(urls.first, resolver: ->(_) { [PUBLIC_IP] }, transport: transport) { |url| targets << url }
    assert_equal FEED, result
    assert_equal urls, targets
    transport = FakeTransport.new([response(302, { "location" => "https://127.0.0.1/private" })])
    targets = []
    assert_error(:inaccessible) do
      Fetcher.fetch(urls.first, resolver: ->(_) { [PUBLIC_IP] }, transport: transport) { |url| targets << url }
    end
    assert_equal [urls.first], targets
  end

  def test_invalid_urls_never_resolve_or_connect
    [nil, "http://calendar.example", "ftp://calendar.example", "https://user:secret@calendar.example",
      "https://calendar.example/#secret", "https://calendar.example/#", "https://calendar.example/\r\nsecret",
      "https://calendar.example/\\secret", "https://", "https://calendar.example:0", "x" * 4097].each do |url|
      assert_error(:inaccessible) { fetch(url) }
      assert_empty @transport.requests
      assert_empty @resolved
    end
  end

  def test_rejects_every_non_global_candidate_before_connecting
    denied = %w[
      0.0.0.0 10.1.2.3 100.64.0.1 127.0.0.1 169.254.169.254 172.16.1.1
      192.0.0.9 192.0.2.1 192.52.193.1 192.88.99.1 192.168.1.1 198.18.0.1 198.51.100.1
      203.0.113.1 224.0.0.1 240.0.0.1 255.255.255.255 :: ::1 ::ffff:93.184.216.34
      64:ff9b::5db8:d822 64:ff9b:1::1 100::1 fc00::1 fe80::1 ff02::1
      2001::1 2001:20::1 2001:db8::1 2002:5db8:d822::1 3fff::1 fe80::1%eth0
      2606:4700::5efe:7f00:1 2606:4700::200:5efe:5db8:d822
    ]
    denied.each do |ip|
      assert_error(:inaccessible) { fetch(addresses: [PUBLIC_IP, ip]) }
      assert_empty @transport.requests
    end
    assert_error(:inaccessible) { fetch(addresses: []) }
    assert_error(:inaccessible) { fetch(addresses: [PUBLIC_IP] * 65) }
  end

  def test_public_literals_and_ipv6
    assert_equal FEED, fetch("https://93.184.216.34/feed")
    assert_empty @resolved
    assert_equal FEED, fetch("https://[2606:4700:4700::1111]/feed")
    assert_empty @resolved
    assert_equal "2606:4700:4700::1111", @transport.requests.first[:ip]
    assert_error(:inaccessible) { fetch("https://[::1]/feed") }
  end

  def test_redirects_revalidate_dns_and_preserve_deadline
    resolver_calls = []
    transport = FakeTransport.new([response(302, { "location" => "https://other.example/new" }), response])
    result = Fetcher.fetch("https://calendar.example/feed", resolver: ->(host) { resolver_calls << host; [PUBLIC_IP] }, transport: transport)
    assert_equal FEED, result
    assert_equal ["calendar.example", "other.example"], resolver_calls
    assert_equal 1, transport.requests.map { |request| request[:deadline] }.uniq.size

    calls = 0
    transport = FakeTransport.new([response(302, { "location" => "/next" }), response])
    assert_error(:inaccessible) do
      Fetcher.fetch("https://calendar.example/feed", resolver: ->(_) { calls += 1; calls == 1 ? [PUBLIC_IP] : ["127.0.0.1"] }, transport: transport)
    end
    assert_equal 1, transport.requests.length
  end

  def test_unsafe_redirects_and_redirect_limit
    ["http://calendar.example", "https://user:secret@calendar.example", "https://calendar.example/#secret", "https://127.0.0.1", nil].each do |location|
      assert_error(:inaccessible) { fetch(responses: [response(302, { "location" => location })]) }
      assert_equal 1, @transport.requests.length
    end
    assert_error(:inaccessible) { fetch(responses: Array.new(5) { response(302, { "location" => "/next" }) }) }
    assert_equal Fetcher::MAX_REDIRECTS + 1, @transport.requests.length
  end

  def test_errors_are_distinct_sanitized_and_not_retried
    [401, 403, 404, 204].each { |status| assert_error(:inaccessible) { fetch(responses: [response(status)]) } }
    [429, 500, 503].each { |status| assert_error(:temporary) { fetch(responses: [response(status)]) } }
    assert_error(:oversized) { fetch(responses: [response(200, {}, "x" * (Fetcher::MAX_BYTES + 1))]) }
    assert_error(:inaccessible) { fetch(responses: [response(200, { "content-encoding" => "gzip" })]) }
    assert_error(:temporary) { fetch(responses: [SocketError.new("https://calendar.example/secret")]) }
    assert_equal 1, @transport.requests.size
    assert_error(:inaccessible) { fetch(responses: [OpenSSL::SSL::SSLError.new("secret")]) }
  end

  def test_deadline_includes_dns_and_transport
    original = Fetcher::DEADLINE_SECONDS
    Fetcher.send(:remove_const, :DEADLINE_SECONDS)
    Fetcher.const_set(:DEADLINE_SECONDS, 0.02)
    transport = FakeTransport.new([response])
    assert_error(:temporary) do
      Fetcher.fetch("https://calendar.example/secret", resolver: ->(_) { sleep 0.1; [PUBLIC_IP] }, transport: transport)
    end
    assert_empty transport.requests
    transport.define_singleton_method(:request) { |**_| sleep 0.1 }
    assert_error(:temporary) do
      Fetcher.fetch("https://calendar.example/secret", resolver: ->(_) { [PUBLIC_IP] }, transport: transport)
    end
  ensure
    Fetcher.send(:remove_const, :DEADLINE_SECONDS)
    Fetcher.const_set(:DEADLINE_SECONDS, original)
  end

  def parse_wire(wire)
    Fetcher::Transport.new.send(:read_response, StringIO.new(wire.b))
  end

  def test_bounded_http_body_framing
    assert_equal FEED, parse_wire("HTTP/1.1 200 OK\r\nContent-Length: #{FEED.bytesize}\r\n\r\n#{FEED}").body
    assert_equal FEED, parse_wire("HTTP/1.0 200 OK\r\n\r\n#{FEED}").body
    assert_equal "abc", parse_wire("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n").body
    assert_equal Fetcher::MAX_BYTES, parse_wire("HTTP/1.1 200 OK\r\n\r\n#{'a' * Fetcher::MAX_BYTES}").body.bytesize
    ["HTTP/1.1 200 OK\r\nContent-Length: #{Fetcher::MAX_BYTES + 1}\r\n\r\n",
      "HTTP/1.1 200 OK\r\n\r\n#{'a' * (Fetcher::MAX_BYTES + 1)}",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n100001\r\n",
      "HTTP/1.1 200 OK\r\nX-Large: #{'x' * Fetcher::MAX_HEADER_BYTES}",
      "HTTP/1.1 200 OK\r\n#{(1..4000).map { |i| "X-#{i}: y\r\n" }.join}"].each do |wire|
      assert_error(:oversized) { parse_wire(wire) }
    end
  end

  def test_http_rejects_ambiguous_or_unsupported_framing
    ["Content-Encoding: gzip\r\n", "Transfer-Encoding: gzip\r\n",
      "Content-Length: 3\r\nContent-Length: 3\r\n", "Content-Length: -1\r\n",
      "Transfer-Encoding: chunked\r\nContent-Length: 3\r\n", " folded: header\r\n"].each do |headers|
      assert_error(:inaccessible) { parse_wire("HTTP/1.1 200 OK\r\n#{headers}\r\nabc") }
    end
    assert_error(:inaccessible) { parse_wire("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1;extension\r\na\r\n0\r\n\r\n") }
    assert_error(:inaccessible) { parse_wire("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\nX: trailer\r\n\r\n") }
  end

  def with_method(object, name, replacement)
    original = object.method(name)
    object.define_singleton_method(name) { |*args, **kwargs| replacement.call(*args, **kwargs) }
    yield
  ensure
    object.define_singleton_method(name, original)
  end

  def test_tls_transport_pins_ip_and_verifies_origin_without_proxy_or_credentials
    socket = Object.new
    socket.define_singleton_method(:closed?) { true }
    tls = Object.new
    attributes = {}
    wire = StringIO.new("HTTP/1.1 200 OK\r\nContent-Length: 3\r\nSet-Cookie: secret\r\n\r\nabc")
    tls.define_singleton_method(:sync_close=) { |value| attributes[:sync_close] = value }
    tls.define_singleton_method(:hostname=) { |value| attributes[:hostname] = value }
    tls.define_singleton_method(:connect) { attributes[:connected] = true }
    tls.define_singleton_method(:post_connection_check) { |value| attributes[:verified] = value }
    tls.define_singleton_method(:write) { |value| attributes[:request] = value }
    tls.define_singleton_method(:readpartial) { |size| wire.readpartial(size) }
    tls.define_singleton_method(:close) { attributes[:closed] = true }
    tcp = ->(ip, port, **options) do
      assert_equal PUBLIC_IP, ip
      assert_equal 443, port
      assert_operator options[:connect_timeout], :>, 0
      socket
    end
    ssl = ->(actual_socket, context) do
      assert_same socket, actual_socket
      assert_equal OpenSSL::SSL::VERIFY_PEER, context.verify_mode
      assert context.verify_hostname
      tls
    end
    with_method(Socket, :tcp, tcp) do
      with_method(OpenSSL::SSL::SSLSocket, :new, ssl) do
        result = Fetcher::Transport.new.request(uri: URI("https://calendar.example/feed"), ip: PUBLIC_IP,
          deadline: Process.clock_gettime(Process::CLOCK_MONOTONIC) + 1)
        assert_equal "abc", result.body
      end
    end
    assert_equal "calendar.example", attributes[:hostname]
    assert_equal "calendar.example", attributes[:verified]
    assert attributes[:connected]
    assert attributes[:closed]
    assert_match(/Host: calendar\.example\r\n/, attributes[:request])
    assert_match(/Accept-Encoding: identity\r\n/, attributes[:request])
    refute_match(/Cookie|Authorization|Proxy/i, attributes[:request])
  end
end
