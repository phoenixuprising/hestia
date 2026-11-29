require "base64"
require "digest"
require "fileutils"
require "json"
require "nokogiri"
require "open3"
require "tmpdir"

root = File.expand_path("../..", __dir__)
script = File.join(root, "build/storybook-csp-manifest.rb")
Dir.mktmpdir do |directory|
  Dir.chdir(directory) do
    FileUtils.mkdir_p(%w[build storybook-static])
    html = <<~HTML
      <!doctype html><title>Parser fixture</title>
      <script>const label = "Café";</script>
      <script src="external.js">ignored external text</script>
      <script></script>
      <svg><script>ignored foreign namespace</script></svg>
    HTML
    %w[index.html iframe.html].each { |name| File.binwrite("storybook-static/#{name}", html) }

    output, status = Open3.capture2e("bundle", "exec", "ruby", script)
    abort "manifest writer failed: #{output}" unless status.success?

    manifest = JSON.parse(File.read("build/storybook-csp.json"))
    raw_digest = Digest::SHA256.hexdigest(html.b)
    expected_text = Nokogiri::HTML5.parse(html, nil, "UTF-8").css("script:not([src])").first.text
    expected_script_hash = "sha256-#{Base64.strict_encode64(Digest::SHA256.digest(expected_text))}"
    %w[index.html iframe.html].each do |name|
      entry = manifest.fetch("/storybook/#{name}")
      abort "raw document digest mismatch for #{name}" unless entry.fetch("document_sha256") == raw_digest
      abort "inline/external/empty/namespace script selection mismatch for #{name}" unless entry.fetch("scripts") == [expected_script_hash]
    end

    File.binwrite("storybook-static/iframe.html", "<script src=\"external.js\">external only</script>")
    output, status = Open3.capture2e("bundle", "exec", "ruby", script)
    abort "writer should reject external-only document" if status.success?
    abort "unexpected external-only error: #{output}" unless output.include?("No inline scripts found in iframe.html")
    puts "PASS: Storybook manifest uses raw bytes and HTML5 inline-script text, omitting external, empty and foreign-namespace scripts"
  end
end
