class RequestBoundary
  MAX_JSON_BYTES = 32_768
  HEADERS = {
    "x-content-type-options" => "nosniff",
    "x-robots-tag" => "noindex, nofollow",
    "referrer-policy" => "no-referrer",
    "permissions-policy" => "camera=(), microphone=(), geolocation=()",
    "content-security-policy" => "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  }.freeze

  def initialize(app)
    @app = app
  end

  def call(env)
    if %w[GET HEAD].include?(env["REQUEST_METHOD"]) && env["PATH_INFO"] == "/docs"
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

  def with_headers(response)
    status, headers, body = response
    headers = headers.merge(HEADERS)
    headers["strict-transport-security"] = "max-age=31536000" if Security.secure?
    [status, headers, body]
  end

  def read_input(env)
    Validation.require!(env["HTTP_ORIGIN"] == Security.origin, 403, "Requests must come from this app's origin.")
    Validation.require!(/\Aapplication\/json(?:\s*;|\z)/i.match?(env["CONTENT_TYPE"].to_s), 415, "Expected a JSON request.")
    max_bytes = MAX_JSON_BYTES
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
