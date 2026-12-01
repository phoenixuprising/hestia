module Validation
  extend self

  def require!(condition, status, message)
    raise DomainError.new(status, message) unless condition
  end

  def text(value, max, label, required: false)
    require!(value.nil? || value.is_a?(String), 400, "Invalid #{label}.")
    edge_whitespace = /\A[[:space:]\uFEFF]+/
    normalized = value.to_s.sub(edge_whitespace, "")
    # Reverse to keep the trailing trim anchored at the start of the search.
    normalized = normalized.reverse.sub(edge_whitespace, "").reverse
    require!(!required || !normalized.empty?, 400, "#{label} is required.")
    require!(length(normalized) <= max, 400, "#{label} must be at most #{max} characters.")
    normalized
  end

  def length(text)
    text.encode(Encoding::UTF_16LE).bytesize / 2
  end

  def boolean?(value)
    value == true || value == false
  end

  def money(value, label)
    require!(value.is_a?(String) && /\A\d{1,7}(\.\d{1,2})?\z/.match?(value),
      400, "#{label} needs a USD amount with up to two decimal places.")
    dollars, fraction = value.split(".")
    cents = dollars.to_i * 100 + fraction.to_s.ljust(2, "0").to_i
    require!(cents.positive?, 400, "#{label} must be greater than zero.")
    cents
  end

  def slots(start, finish)
    return [] unless date?(start) && date?(finish)
    first = Date.iso8601(start)
    last = Date.iso8601(finish)
    return [] unless (0..44).cover?(last - first)
    (first..last).map(&:iso8601)
  end

  def date?(value)
    value.is_a?(String) && value.match?(/\A\d{4}-\d{2}-\d{2}\z/) &&
      value.between?("2000-01-01", "2199-12-31") && Date.iso8601(value).iso8601 == value
  rescue Date::Error
    false
  end

  def circle(input)
    name = text(input["name"], 60, "Circle name", required: true)
    zone = text(input["timeZone"], 80, "Time zone", required: true)
    TZInfo::Timezone.get(zone)
    [name, zone]
  rescue TZInfo::InvalidTimezoneIdentifier
    raise DomainError.new(400, "Choose a valid time zone such as America/Denver.")
  end
end
