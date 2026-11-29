require "digest"

class RequestBoundary
  MAX_JSON_BYTES = 32_768
  MAX_ENCRYPTED_REQUEST_BYTES = 1_048_576
  HEADERS = {
    "x-content-type-options" => "nosniff",
    "x-robots-tag" => "noindex, nofollow",
    "referrer-policy" => "no-referrer",
    "permissions-policy" => "camera=(), microphone=(), geolocation=()",
    "content-security-policy" => "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  }.freeze

  def initialize(app)
    @app = app
    @storybook_hashes = load_storybook_hashes
  end

  STORYBOOK_DOCUMENTS = %w[/storybook/ /storybook/index.html /storybook/iframe.html].freeze
  STORYBOOK_MANIFEST = "build/storybook-csp.json"

  def call(env)
    method = env["REQUEST_METHOD"]
    path = env.fetch("PATH_INFO")
    if %w[GET HEAD].include?(method) && path == "/storybook"
      query = env.fetch("QUERY_STRING", "")
      location = query.empty? ? "storybook/" : "storybook/?#{query}"
      return with_headers([308, { "location" => location, "content-length" => "0", "cache-control" => "no-store" }, []])
    end
    if %w[GET HEAD].include?(method) && STORYBOOK_DOCUMENTS.include?(path)
      %w[HTTP_IF_NONE_MATCH HTTP_IF_MODIFIED_SINCE].each { |key| env.delete(key) }
      env["HTTP_CACHE_CONTROL"] = "no-cache"
      response = @app.call(env)
      status, headers, = response
      policy_path = path == "/storybook/" ? "/storybook/index.html" : path
      hashes = @storybook_hashes && @storybook_hashes[policy_path]
      policy = [path, hashes] if hashes
      html = headers.fetch("content-type", "").match?(%r{\Atext/html(?:\s*;|\z)}i)
      headers = headers.merge("cache-control" => "no-store") if html && status == 200
      return with_headers([status, headers, response[2]], document_policy: policy) if html && status == 200
      return with_headers(response)
    end
    if %w[GET HEAD].include?(method) && path == "/docs"
      query = env.fetch("QUERY_STRING", "")
      location = query.empty? ? "docs/" : "docs/?#{query}"
      return with_headers([308, { "location" => location, "content-length" => "0", "cache-control" => "no-cache" }, []])
    end
    if env.fetch("PATH_INFO").start_with?("/api/")
      if env["REQUEST_METHOD"] == "POST"
        env["hestia.input"] = read_input(env)
        env["action_dispatch.request.request_parameters"] = {}
      end
    end
    with_headers(@app.call(env))
  rescue DomainError => error
    with_headers([error.status, { "content-type" => "application/json", "cache-control" => "no-store" },
      [JSON.generate(error: error.message)]])
  end

  private

  def load_storybook_hashes
    manifest = JSON.parse(File.read(STORYBOOK_MANIFEST))
    paths = %w[/storybook/iframe.html /storybook/index.html]
    return unless manifest.is_a?(Hash) && manifest.keys.sort == paths
    paths.each_with_object({}) do |path, result|
      entry = manifest[path]
      return unless entry.is_a?(Hash) && entry.keys.sort == %w[document_sha256 scripts]
      return unless entry["scripts"].is_a?(Array) && entry["scripts"].any? && entry["scripts"].all? { |hash| hash.is_a?(String) && hash.match?(/\Asha256-[A-Za-z0-9+\/]{43}=\z/) }
      html = File.binread("public#{path}")
      digest = Digest::SHA256.hexdigest(html)
      return unless entry["document_sha256"].is_a?(String) && entry["document_sha256"] == digest
      result[path] = entry["scripts"].uniq.sort
    end
  rescue Errno::ENOENT, JSON::ParserError, TypeError
    nil
  end

  def storybook_csp(path, hashes)
    frame_ancestors = path == "/storybook/iframe.html" ? "'self'" : "'none'"
    "default-src 'self'; script-src 'self' #{hashes.map { |hash| "'#{hash}'" }.join(' ')}; " \
      "style-src 'self'; style-src-elem 'self' 'unsafe-inline'; style-src-attr 'none'; " \
      "img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; " \
      "form-action 'none'; frame-ancestors #{frame_ancestors}; frame-src 'self'"
  end

  def with_headers(response, document_policy: nil)
    status, headers, body = response
    headers = headers.merge(HEADERS)
    headers["content-security-policy"] = storybook_csp(document_policy[0], document_policy[1]) if document_policy
    headers["strict-transport-security"] = "max-age=31536000" if Security.secure?
    [status, headers, body]
  end

  def read_input(env)
    Validation.require!(env["HTTP_ORIGIN"] == Security.origin, 403, "Requests must come from this app's origin.")
    Validation.require!(/\Aapplication\/json(?:\s*;|\z)/i.match?(env["CONTENT_TYPE"].to_s), 415, "Expected a JSON request.")
    large_request = env.fetch("PATH_INFO").match?(
      %r{\A/api/(register|profile|accept-invite|circles/[^/]+/(send-message|save-activity|invite|remove-member/[^/]+))\z}
    )
    max_bytes = large_request ?
      MAX_ENCRYPTED_REQUEST_BYTES : MAX_JSON_BYTES
    Validation.require!(env["CONTENT_LENGTH"].to_i <= max_bytes, 413, "This request is too large.")
    stream = env.fetch("rack.input")
    body = stream.read(max_bytes + 1).to_s
    stream.rewind
    Validation.require!(body.bytesize <= max_bytes, 413, "This request is too large.")
    input = JSON.parse(body)
    Validation.require!(input.is_a?(Hash), 400, "Expected a JSON object.")
    input
  rescue JSON::ParserError
    raise DomainError.new(400, "Invalid JSON request.")
  end
end
