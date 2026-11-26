require "net/http"

abort "Unexpected .git directory" if File.exist?("/app/.git")
abort "Unexpected Git executable" if ENV.fetch("PATH").split(":").any? { |dir| File.executable?(File.join(dir, "git")) }

revision = ENV.fetch("EXPECTED_REVISION")
ENV["HESTIA_BUILD_REVISION"] = "runtime-value-must-be-ignored"
ENV["HESTIA_BUILD_REPOSITORY"] = "https://not-github.invalid/runtime"
ENV["BOOTSTRAP_TOKEN"] = "synthetic-offline-version-test-code"
pid = Process.spawn("bundle", "exec", "puma", "-C", "config/puma.rb", out: File::NULL, err: File::NULL)

begin
  response = nil
  200.times do
    begin
      response = Net::HTTP.get_response(URI("http://127.0.0.1:8080/"))
      break
    rescue Errno::ECONNREFUSED
      sleep 0.05
    end
  end
  abort "No successful response" unless response&.code == "200"
  html = response.body
  abort "Wrong full commit link" unless html.include?(%Q(href="https://github.com/phoenixuprising/hestia/commit/#{revision}"))
  abort "No full revision metadata" unless html.include?(%Q(name="hestia-build-revision" content="#{revision}"))
  abort "No short SHA" unless html.include?("Version #{revision[0, 7]}")
  abort "Runtime metadata leaked" if html.include?("runtime-value") || html.include?("not-github.invalid")
  puts "PASS: production HTTP 200; exact full-SHA href; short SHA; no .git/Git; runtime variables ignored"
ensure
  Process.kill("TERM", pid)
  Process.wait(pid)
end
