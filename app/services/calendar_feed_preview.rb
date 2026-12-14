require "strscan"

class CalendarFeedPreview
  MAX_BYTES = 1_048_576
  MAX_LINES = 20_000
  MAX_LINE_BYTES = 16_384
  MAX_DEPTH = 16
  MAX_NAME_CHARACTERS = 200
  Result = Data.define(:kind, :display_name, :error)
  TOKEN = /[A-Za-z0-9-]+/
  PARAMETER_VALUE = /"[^"\x00-\x08\x0a-\x1f\x7f]*"|[^";:,\x00-\x08\x0a-\x1f\x7f]*/
  HTML_START = /(?:<!doctype\s+html\b|<(?:html|head|body|title|form|script|div|p|h[1-6]|meta|input|main)\b)/i

  def self.parse(bytes)
    new.parse(bytes)
  end

  def parse(bytes)
    return invalid unless bytes.is_a?(String)
    return invalid(:too_large) if bytes.bytesize > MAX_BYTES

    text = bytes.b.delete_prefix("\xEF\xBB\xBF".b)
    return Result.new(kind: :html, display_name: nil, error: nil) if html?(text)
    return invalid if text.match?(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/)

    lines = unfold(text)
    return invalid unless lines

    stack = []
    names = {}
    version = nil
    product = nil
    closed = false
    lines.each do |line|
      property = content_line(line)
      return invalid unless property

      key, parameters, value = property
      if key == "BEGIN"
        return invalid if closed || !parameters.empty? || !/\A[A-Za-z0-9-]+\z/.match?(value)
        component = value.upcase
        return invalid if stack.empty? ? component != "VCALENDAR" : component == "VCALENDAR"
        return invalid if stack.length >= MAX_DEPTH

        stack << component
      elsif key == "END"
        return invalid if !parameters.empty? || stack.empty? || stack.pop != value.upcase
        closed = true if stack.empty?
      else
        return invalid if stack.empty? || closed
        next unless stack == ["VCALENDAR"]

        case key
        when "VERSION"
          return invalid if version || !parameters.empty? || value != "2.0"
          version = value
        when "PRODID"
          return invalid if product || !parameters.empty? || value.strip.empty?
          product = value
        when "NAME", "X-WR-CALNAME"
          names[key] ||= display_name(value)
        end
      end
    end
    return invalid unless closed && stack.empty? && version && product

    Result.new(kind: :calendar, display_name: names["NAME"] || names["X-WR-CALNAME"], error: nil)
  end

  private

  def invalid(error = :invalid_calendar)
    Result.new(kind: :malformed, display_name: nil, error: error)
  end

  def html?(text)
    scanner = StringScanner.new(text)
    scanner.skip(/\s*/)
    while scanner.scan(/<!--/)
      return false unless scanner.scan_until(/--!?>/)
      scanner.skip(/\s*/)
    end
    scanner.match?(HTML_START)
  end

  def unfold(text)
    physical = text.split(/\r\n|\n/, MAX_LINES + 2)
    physical.pop if physical.last == ""
    return if physical.length > MAX_LINES

    lines = []
    physical.each do |line|
      return if line.include?("\r") || line.bytesize > MAX_LINE_BYTES

      if line.start_with?(" ", "\t")
        return if lines.empty? || lines.last.bytesize + line.bytesize - 1 > MAX_LINE_BYTES
        lines.last << line.byteslice(1..)
      else
        lines << line
      end
    end
    lines.each { |line| line.force_encoding(Encoding::UTF_8) }
    lines if lines.all?(&:valid_encoding?)
  end

  def content_line(line)
    scanner = StringScanner.new(line)
    key = scanner.scan(TOKEN)&.upcase
    return unless key

    parameters = []
    while scanner.scan(/;/)
      parameter = scanner.scan(TOKEN)
      return unless parameter && scanner.scan(/=/) && scanner.scan(PARAMETER_VALUE)
      while scanner.scan(/,/)
        return unless scanner.scan(PARAMETER_VALUE)
      end
      parameters << parameter.upcase
    end
    return unless scanner.scan(/:/)

    [key, parameters, scanner.rest]
  end

  def display_name(value)
    text = value.gsub(/\\([nN,;\\])/) { Regexp.last_match(1).match?(/[nN]/) ? " " : Regexp.last_match(1) }
    text = text.gsub(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/, "")
    text = text.gsub(/[[:space:][:cntrl:]]+/, " ").strip
    text.empty? ? nil : text.each_char.take(MAX_NAME_CHARACTERS).join
  end
end
