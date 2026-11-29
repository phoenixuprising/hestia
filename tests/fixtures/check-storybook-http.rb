require "net/http"
require "socket"
require "json"
require "digest"
require "fileutils"
require "base64"
require "nokogiri"
require "tmpdir"
require_relative "../../app/services/security"
require_relative "../../app/services/request_boundary"

variant = ARGV.fetch(0, ENV.fetch("STORYBOOK_VARIANT", "present"))
abort "variant must be present or absent" unless %w[present absent].include?(variant)
port = TCPServer.open("127.0.0.1", 0) { |server| server.addr[1] }
root = ENV.fetch("STORYBOOK_APP_ROOT") { File.expand_path("../..", __dir__) }
manifest = File.join(root, "build/storybook-csp.json")
storybook = File.join(root, "public/storybook")
backup = File.join(Dir.tmpdir, "storybook-#{Process.pid}")
db = "/tmp/storybook-http-#{Process.pid}.sqlite"
asset_candidates = Dir.glob(File.join(storybook, "assets/**/*")).select { |file| File.file?(file) && File.extname(file) == ".js" }
if variant == "absent"
  FileUtils.mkdir_p(backup)
  FileUtils.mv(manifest, backup) if File.exist?(manifest)
  FileUtils.mv(storybook, backup) if File.exist?(storybook)
end
pid = Process.spawn({ "DB_PATH" => db }, "bundle", "exec", "puma", "-b", "tcp://127.0.0.1:#{port}", chdir: root, out: File::NULL, err: File::NULL)
begin
  ready = 50.times.any? do
    begin
      Net::HTTP.start("127.0.0.1", port, open_timeout: 0.2) { |http| http.get("/health") }
      true
    rescue StandardError
      sleep 0.2
      false
    end
  end
  abort "Puma did not start" unless ready
  request = ->(method, path, headers = {}) do
    response = Net::HTTP.start("127.0.0.1", port) { |http| http.send_request(method, path, nil, headers) }
    abort "unexpected CORS header for #{method} #{path}" if response.key?("access-control-allow-origin")
    response
  end
  baseline = RequestBoundary::HEADERS.fetch("content-security-policy") rescue "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  root_response = request.call("GET", "/")
  abort "root control not successful baseline" unless root_response.code == "200" && root_response["content-security-policy"] == baseline
  if variant == "absent"
    %w[/storybook/ /storybook/index.html /storybook/iframe.html].each do |path|
      response = request.call("GET", path)
      abort "#{path} absent status/CSP" unless response.code == "404" && response["content-security-policy"] == baseline
    end
    abort "no packaged JS asset" if asset_candidates.empty?
    asset = "/storybook/#{asset_candidates.first.delete_prefix(File.join(root, "public/storybook/"))}"
    response = request.call("GET", asset)
    abort "absent asset status/CSP" unless response.code == "404" && response["content-security-policy"] == baseline
    puts "PASS: absent packaged documents and JS asset return baseline-CSP 404"
  else
    manifest_data = JSON.parse(File.read(manifest))
    %w[/storybook/ /storybook/index.html /storybook/iframe.html].each do |path|
      file = File.join(root, "public", path == "/storybook/" ? "storybook/index.html" : path.delete_prefix("/"))
      html = File.binread(file)
      response = request.call("GET", path)
      abort "#{path} status/bytes" unless response.code == "200" && response.body.b == html
      key = path == "/storybook/" ? "/storybook/index.html" : path
      entry = manifest_data.fetch(key)
      digest = Digest::SHA256.hexdigest(response.body.b)
      abort "delivered HTML digest mismatch" unless digest == Digest::SHA256.hexdigest(html)
      parsed = Nokogiri::HTML5.parse(response.body.b, nil, "UTF-8")
      delivered_hashes = parsed.css("script:not([src])").filter_map do |script|
        next unless script.namespace.nil?

        text = script.text
        next if text.empty?

        "sha256-#{Base64.strict_encode64(Digest::SHA256.digest(text))}"
      end.uniq.sort
      abort "delivered HTML document digest differs from manifest" unless digest == entry.fetch("document_sha256")
      scripts = entry.fetch("scripts")
      abort "delivered HTML script hashes differ from manifest" unless delivered_hashes == scripts.sort
      csp = response["content-security-policy"].to_s
      scripts.each { |hash| abort "manifest hash missing from CSP #{path}" unless csp.include?("'#{hash}'") }
      expected = path == "/storybook/iframe.html" ? "frame-ancestors 'self'" : "frame-ancestors 'none'"
      abort "wrong frame policy" unless csp.include?(expected)
      abort "not no-store" unless response["cache-control"] == "no-store"
      %w[GET HEAD].each do |method|
        conditional = request.call(method, path, "If-None-Match" => response["etag"].to_s)
        abort "conditional #{method} not 200 no-store" unless conditional.code == "200" && conditional["cache-control"] == "no-store"
      end
    end
    %w[GET HEAD].each do |method|
      redirect = request.call(method, "/storybook?x=%2F&y=a%20b")
      abort "#{method} raw-query redirect" unless redirect.code == "308" && redirect["location"] == "storybook/?x=%2F&y=a%20b"
    end
    asset_file = Dir.glob(File.join(root, "public/storybook/assets/**/*")).select { |file| File.file?(file) && File.extname(file) == ".js" }.first
    abort "no packaged JS asset" unless asset_file
    asset = "/storybook/#{asset_file.delete_prefix(File.join(root, "public/storybook/"))}"
    js = request.call("GET", asset)
    abort "JS asset not served" unless js.code == "200" && js["content-type"].to_s.start_with?("text/javascript") && js.body.b == File.binread(asset_file)
    abort "JS asset CSP not baseline" unless js["content-security-policy"] == baseline
    docs = request.call("GET", "/docs/")
    abort "docs not successful baseline" unless docs.code == "200" && docs["content-security-policy"] == baseline
    api = request.call("GET", "/api/session")
    abort "known API route not successful baseline" unless api.code == "200" && api["content-security-policy"] == baseline
    %w[/not-a-route /storybook-demo].each do |path|
      response = request.call("GET", path)
      abort "#{path} not unrelated 404" unless response.code == "404" && response["content-security-policy"] == baseline
    end
    post = request.call("POST", "/storybook")
    abort "POST exact storybook redirected" unless post.code != "308" && post["content-security-policy"] == baseline
    missing = request.call("GET", "/storybook/assets/missing.js")
    abort "missing asset not baseline 404" unless missing.code == "404" && missing["content-security-policy"] == baseline
    puts "PASS: packaged Rails documents, independently scanned script hashes, assets, API/docs baselines and redirects"
  end
ensure
  Process.kill("TERM", pid) rescue nil
  waited = 30.times.any? do
    result = Process.waitpid(pid, Process::WNOHANG) rescue :done
    result || (sleep 0.1; false)
  end
  unless waited
    Process.kill("KILL", pid) rescue nil
    Process.wait(pid) rescue nil
    abort "Puma required SIGKILL during fixture cleanup"
  end
  FileUtils.rm_f(db)
  FileUtils.rm_f("#{db}-shm"); FileUtils.rm_f("#{db}-wal")
  if variant == "absent"
    FileUtils.mv(File.join(backup, "storybook-csp.json"), manifest) if File.exist?(File.join(backup, "storybook-csp.json"))
    FileUtils.mv(File.join(backup, "storybook"), storybook) if File.exist?(File.join(backup, "storybook"))
    FileUtils.rm_rf(backup)
  end
end
