require "net/http"
require "timeout"

def fetch(uri, method = Net::HTTP::Get)
  Net::HTTP.start(uri.host, uri.port, open_timeout: 2, read_timeout: 5) { |http| http.request(method.new(uri.request_uri)) }
end

revision = ENV.fetch("EXPECTED_REVISION")
abort "Expected revision must be a full commit SHA" unless revision.match?(/\A[a-f0-9]{40}\z/)
ENV["BOOTSTRAP_TOKEN"] = "synthetic-public-docs-smoke-code"
pid = Process.spawn("bundle", "exec", "puma", "-C", "config/puma.rb", out: File::NULL, err: File::NULL)

begin
  response = nil
  200.times do
    begin
      response = fetch(URI("http://127.0.0.1:8080/docs/"))
      break
    rescue Errno::ECONNREFUSED
      sleep 0.05
    end
  end
  abort "Documentation landing page unavailable" unless response&.code == "200"
  ["/docs", "/docs?value=a%2Fb&blank="].each do |route|
    entry = URI("http://127.0.0.1:8080" + route)
    final_uri = nil
    [Net::HTTP::Get, Net::HTTP::Head].each do |method|
      redirect = fetch(entry, method)
      abort "Missing canonical directory redirect" unless redirect.code == "308"
      final_uri = URI.join(entry, redirect.fetch("location"))
      abort "Unsafe redirect target" unless final_uri.scheme == entry.scheme && final_uri.host == entry.host && final_uri.port == entry.port
      abort "Wrong canonical directory or query" unless final_uri.path == "/docs/" && final_uri.query == entry.query
    end
    landing = fetch(final_uri)
    abort "Canonical landing page unavailable" unless landing.code == "200"
    ai_href = landing.body.match(/href="([^"]+)"[^>]*>AI usage<\/a>/)&.captures&.first
    abort "Missing AI usage link" unless ai_href
    ai = fetch(URI.join(final_uri, ai_href))
    abort "Broken AI usage navigation" unless ai.code == "200" && ai.body.include?("<h1>How Hestia uses AI</h1>")
    style = landing.body.match(/<link rel="stylesheet"[^>]*href="([^"]+)"/)&.captures&.first
    abort "Missing canonical landing stylesheet" unless style
    asset = fetch(URI.join(final_uri, style))
    abort "Broken canonical landing stylesheet" unless asset.code == "200" && asset["content-type"].include?("text/css")
  end
  %w[/docs/ /docs/index.html /docs/participants.html /docs/organizers.html /docs/operators.html /docs/ai.html].each do |route|
    uri = URI("http://127.0.0.1:8080" + route)
    page = fetch(uri)
    abort "Wrong status for #{route}" unless page.code == "200"
    abort "Unexpected session cookie" if page["set-cookie"]
    abort "Not a documentation page" unless page.body.include?("Hestia documentation")
    abort "App fallback instead of documentation" if page.body.include?("Opening Hestia")
    abort "Wrong build revision" unless page.body.include?(%Q(name="hestia-build-revision" content="#{revision}"))
    abort "Wrong full commit link" unless page.body.include?(%Q(href="https://github.com/phoenixuprising/hestia/commit/#{revision}"))
    style = page.body.match(/<link rel="stylesheet"[^>]*href="([^"]+)"/)&.captures&.first
    abort "Missing stylesheet" unless style
    asset = fetch(URI.join(uri, style))
    abort "Missing stylesheet asset" unless asset.code == "200" && asset["content-type"].include?("text/css")
  end
  %w[/docs/missing.html /docs/missing/ /docs/ai.js].each do |route|
    page = fetch(URI("http://127.0.0.1:8080" + route))
    abort "Unexpected successful fallback for #{route}" unless page.code == "404"
  end
  puts "PASS: canonical GET/HEAD directory redirects preserve queries; AI/CSS navigation works from final URL; docs/version/404 checks passed"
ensure
  Process.kill("TERM", pid)
  begin
    _, status = Timeout.timeout(3) { Process.wait2(pid) }
    puts "Puma exited without forced termination: exit=#{status.exitstatus.inspect} signal=#{status.termsig.inspect}"
  rescue Timeout::Error
    Process.kill("KILL", pid)
    Timeout.timeout(1) { Process.wait(pid) }
    raise "Production smoke server did not exit after SIGTERM within 3 seconds; SIGKILL was required."
  end
end
