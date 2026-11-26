require "net/http"
require "timeout"

def fetch(uri)
  Net::HTTP.start(uri.host, uri.port, open_timeout: 2, read_timeout: 5) { |http| http.get(uri.request_uri) }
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
  puts "PASS: public documentation/CSS return 200 without authentication; exact build SHA/footer on every page; unknown routes return 404"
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
