require "json"
require "tmpdir"
require "fileutils"
require "digest"
require "base64"
require_relative "../../app/services/security"
require_relative "../../app/services/request_boundary"

Dir.mktmpdir do |directory|
  Dir.chdir(directory) do
    FileUtils.mkdir_p(%w[build public/storybook/assets public/docs public/assets])
    File.write("public/storybook/assets/main.js", "asset fixture")
    docs = { "/storybook/index.html" => "index fixture", "/storybook/iframe.html" => "iframe fixture" }
    docs.each { |path, body| File.binwrite("public#{path}", body) }
    hash1 = "sha256-#{Base64.strict_encode64(Digest::SHA256.digest("one"))}"
    hash2 = "sha256-#{Base64.strict_encode64(Digest::SHA256.digest("two"))}"
    entries = docs.to_h do |path, body|
      [path, { "document_sha256" => Digest::SHA256.hexdigest(body), "scripts" => [path.include?("iframe") ? hash2 : hash1] }]
    end
    write_manifest = ->(value) { File.write("build/storybook-csp.json", JSON.generate(value)) }
    write_manifest.call(entries)
    baseline = RequestBoundary::HEADERS.fetch("content-security-policy")
    conditional_seen = []
    app = lambda do |env|
      conditional_seen << [env["HTTP_IF_NONE_MATCH"], env["HTTP_IF_MODIFIED_SINCE"], env["HTTP_CACHE_CONTROL"]] if env.fetch("PATH_INFO").start_with?("/storybook/")
      path = env.fetch("PATH_INFO")
      status = File.exist?("public#{path}") || %w[/ /storybook/].include?(path) ? 200 : 404
      type = path.end_with?(".js") ? "text/javascript" : "text/html"
      [status, { "content-type" => type, "content-security-policy" => "arbitrary downstream policy", "etag" => "tag" }, ["body"]]
    end
    boundary = RequestBoundary.new(app)
    request = ->(method, path, query = "", headers = {}) { boundary.call({ "REQUEST_METHOD" => method, "PATH_INFO" => path, "QUERY_STRING" => query }.merge(headers)) }
    fail_with = ->(message) { abort message }
    root_response = request.call("GET", "/")
    fail_with.call("root control status/CSP") unless root_response[0] == 200 && root_response[1]["content-security-policy"] == baseline
    %w[/storybook/ /storybook/index.html /storybook/iframe.html].each do |path|
      response = request.call("GET", path)
      expected = path == "/storybook/" ? entries.fetch("/storybook/index.html")["scripts"].first : entries.fetch(path)["scripts"].first
      fail_with.call("wrong distinct document hash at #{path}") unless response[1]["content-security-policy"].include?("'#{expected}'")
      fail_with.call("arbitrary policy survived #{path}") if response[1]["content-security-policy"].include?("arbitrary")
      fail_with.call("missing no-store #{path}") unless response[1]["cache-control"] == "no-store"
    end
    %w[1 null {} false].each do |bad|
      ["/storybook/index.html", "/storybook/iframe.html"].each do |entry_path|
        mutated = Marshal.load(Marshal.dump(entries)); mutated[entry_path] = JSON.parse(bad)
        write_manifest.call(mutated)
        result = RequestBoundary.new(app).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => entry_path })
        fail_with.call("malformed #{bad} at #{entry_path}") unless result[1]["content-security-policy"] == baseline

        mutated = Marshal.load(Marshal.dump(entries)); mutated[entry_path]["scripts"] = [JSON.parse(bad)]
        write_manifest.call(mutated)
        begin
          result = RequestBoundary.new(app).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => entry_path })
        rescue StandardError => error
          fail_with.call("malformed scripts #{bad} at #{entry_path} raised #{error.class}")
        end
        fail_with.call("malformed scripts #{bad} at #{entry_path} not baseline") unless result[1]["content-security-policy"] == baseline
      end
    end
    [JSON.generate({}), JSON.generate({ "/storybook/" => entries.values.first }), "not json"].each do |raw|
      File.write("build/storybook-csp.json", raw)
      fail_with.call("malformed root exception") unless RequestBoundary.new(app)
    end
    bad_digest = Marshal.load(Marshal.dump(entries)); bad_digest["/storybook/index.html"]["document_sha256"] = "bad"
    write_manifest.call(bad_digest)
    fail_with.call("malformed digest not baseline") unless RequestBoundary.new(app).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => "/storybook/index.html" })[1]["content-security-policy"] == baseline
    write_manifest.call(entries); File.write("build/storybook-csp.json", "{bad")
    File.delete("build/storybook-csp.json")
    fail_with.call("missing manifest exception") unless RequestBoundary.new(app)
    write_manifest.call(entries); File.write("public/storybook/index.html", "stale")
    stale = RequestBoundary.new(app).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => "/storybook/index.html" })
    fail_with.call("stale digest not baseline") unless stale[1]["content-security-policy"] == baseline
    File.write("public/storybook/index.html", "index fixture"); write_manifest.call(entries)
    original = File.read("build/storybook-csp.json"); File.write("build/storybook-csp.json", original)
    once = RequestBoundary.new(app)
    write_manifest.call({})
    fail_with.call("manifest was not cached at initialize") unless once.call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => "/storybook/index.html" })[1]["content-security-policy"].include?("'#{hash1}'")
    write_manifest.call(entries)
    %w[/storybook/assets/main.js /docs/ /api/session /storybookish /storybook/no.html].each do |path|
      result = RequestBoundary.new(app).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => path })
      fail_with.call("unexpected CSP override #{path}") unless result[1]["content-security-policy"] == baseline
    end
    %w[POST PUT OPTIONS].each do |method|
      fail_with.call("#{method} exact document scope") unless RequestBoundary.new(app).call({ "REQUEST_METHOD" => method, "PATH_INFO" => "/storybook/index.html" })[1]["content-security-policy"] == baseline
      fail_with.call("#{method} redirected") unless RequestBoundary.new(app).call({ "REQUEST_METHOD" => method, "PATH_INFO" => "/storybook" })[0] != 308
    end
    %w[404 500].each do |status|
      failing = ->(_) { [status.to_i, { "content-type" => "text/html" }, []] }
      fail_with.call("error response altered") unless RequestBoundary.new(failing).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => "/storybook/index.html" })[1]["content-security-policy"] == baseline
    end
    nonhtml = ->(_) { [200, { "content-type" => "application/json" }, []] }
    fail_with.call("nonHTML overridden") unless RequestBoundary.new(nonhtml).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => "/storybook/index.html" })[1]["content-security-policy"] == baseline
    js = RequestBoundary.new(app).call({ "REQUEST_METHOD" => "GET", "PATH_INFO" => "/storybook/assets/main.js" })
    fail_with.call("JS response altered") unless js[1]["content-security-policy"] == baseline && js[1]["content-type"] == "text/javascript"
    %w[GET HEAD].each do |method|
      redirect = RequestBoundary.new(app).call({ "REQUEST_METHOD" => method, "PATH_INFO" => "/storybook", "QUERY_STRING" => "x=%2F" })
      fail_with.call("query redirect #{method}") unless redirect[0] == 308 && redirect[1]["location"] == "storybook/?x=%2F"
      head = RequestBoundary.new(app).call({ "REQUEST_METHOD" => method, "PATH_INFO" => "/storybook/iframe.html", "HTTP_IF_NONE_MATCH" => "tag", "HTTP_IF_MODIFIED_SINCE" => "y" })
      fail_with.call("conditional document #{method}") unless head[0] == 200 && head[1]["cache-control"] == "no-store" && conditional_seen.last == [nil, nil, "no-cache"]
    end
    puts "PASS: Storybook boundary malformed manifests, cache, scope, downstream baseline, redirects and conditional handling"
  end
end
