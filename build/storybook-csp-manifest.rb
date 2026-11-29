require "base64"
require "digest"
require "json"
require "nokogiri"

DOCUMENTS = %w[index.html iframe.html].freeze

def inline_script_hashes(bytes)
  document = Nokogiri::HTML5.parse(bytes, nil, "UTF-8")
  document.css("script:not([src])").filter_map do |script|
    next unless script.namespace.nil?

    text = script.text
    next if text.empty?

    "sha256-#{Base64.strict_encode64(Digest::SHA256.digest(text))}"
  end.uniq.sort
end

manifest = DOCUMENTS.to_h do |name|
  path = File.join("storybook-static", name)
  bytes = File.binread(path)
  hashes = inline_script_hashes(bytes)
  raise "No inline scripts found in #{name}" if hashes.empty?

  ["/storybook/#{name}", {
    document_sha256: Digest::SHA256.hexdigest(bytes),
    scripts: hashes
  }]
end

File.write("build/storybook-csp.json", "#{JSON.pretty_generate(manifest)}\n")
