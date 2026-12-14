require "date"
require "time"
require "digest"
require "set"
require "uri"
require "tzinfo"
require_relative "domain_error"
require_relative "calendar_feed_preview"
require_relative "calendar_feed_fetcher"

# Offline subset: IANA time zones (embedded definitions are not authoritative),
# DATE/DATE-TIME, daily/weekly RRULE with INTERVAL, COUNT/UNTIL, BYDAY and WKST.
# No RDATE, EXRULE, monthly/yearly rules, RANGE overrides, timed day/week
# durations or revision arbitration. All-day end dates are exclusive.
# Ambiguous/nonexistent local times and duplicate revisions reject the whole feed.
# Expansion includes ongoing events and the next 366 days, with hard work/output caps.
class CalendarFeedSchedule
  MAX_EVENTS = 1000
  MAX_OCCURRENCES = 2000
  MAX_SNAPSHOT_BYTES = 256 * 1024
  MAX_STEPS = 50_000
  HORIZON_DAYS = 366
  MAX_DURATION = 366 * 86_400
  ERROR_MESSAGE = "Calendar feed contains malformed or unsupported events."
  DAYS = %w[MO TU WE TH FR SA SU].freeze
  Stamp = Data.define(:wall, :zone, :all_day) do
    def instant
      zone.local_to_utc(wall)
    end

    def identity
      all_day ? wall.strftime("%Y%m%d") : instant.iso8601
    end

    def on(date)
      self.class.new(wall: Time.utc(date.year, date.month, date.day, wall.hour, wall.min, wall.sec), zone: zone, all_day: all_day)
    end
  end

  def self.load(source_url, time_zone:, now: Time.now.utc)
    targets = []
    bytes = CalendarFeedFetcher.fetch(source_url) do |target|
      targets << target unless targets.include?(target)
      raise DomainError.new(422, ERROR_MESSAGE) if targets.length > 4
    end
    parse(bytes, time_zone: time_zone, source_url: source_url, source_urls: targets.empty? ? nil : targets, now: now)
  end

  def self.parse(bytes, time_zone:, source_url:, source_urls: nil, now: Time.now.utc)
    new.parse(bytes, time_zone: time_zone, source_url: source_url, source_urls: source_urls, now: now)
  end

  def parse(bytes, time_zone:, source_url:, source_urls: nil, now:)
    invalid! unless CalendarFeedPreview.parse(bytes).kind == :calendar
    invalid! unless source_url.is_a?(String) && !source_url.empty? && source_url.bytesize <= 4096
    @zone = TZInfo::Timezone.get(time_zone)
    @now = now.getutc
    @limit = @now + HORIZON_DAYS * 86_400
    targets = source_urls || [source_url]
    invalid! unless targets.length.between?(1, 4) && targets.all? { |url| url.is_a?(String) && url.bytesize <= 4096 }
    @source_urls = (targets + [source_url]).uniq.flat_map { |url| [url, url.sub(/\Awebcal:/i, "https:"), url.sub(/\Ahttps:/i, "webcal:")] }.uniq
    @steps = 0
    @output_count = 0
    @output_bytes = 2
    calendar, events = components(bytes)
    method = one(calendar, "METHOD")&.last
    invalid! if method && !%w[PUBLISH REQUEST CANCEL].include?(method)
    rows = events.map { |properties| event(properties, cancel: method == "CANCEL") }
    invalid! if rows.length > MAX_EVENTS
    result = rows.group_by { |row| row[:uid] }.flat_map { |_, group| occurrences(group) }
    invalid! if result.length > MAX_OCCURRENCES
    result.sort_by { |row| [row.fetch("startsAt"), row.fetch("id")] }
  rescue StandardError
    raise DomainError.new(422, ERROR_MESSAGE), cause: nil
  end

  def self.serialized_bytes(value)
    case value
    when String
      2 + value.each_codepoint.sum do |code|
        case code
        when 8, 9, 10, 12, 13, 34, 92 then 2
        when 0..31 then 6
        else code.chr(Encoding::UTF_8).bytesize
        end
      end
    when Hash
      2 + [value.length - 1, 0].max + value.sum { |key, item| serialized_bytes(key) + 1 + serialized_bytes(item) }
    when Array
      2 + [value.length - 1, 0].max + value.sum { |item| serialized_bytes(item) }
    when true then 4
    when false then 5
    when nil then 4
    else value.to_s.bytesize
    end
  end

  private

  def invalid!
    raise DomainError.new(422, ERROR_MESSAGE)
  end

  def components(bytes)
    lines = []
    bytes.b.delete_prefix("\xEF\xBB\xBF".b).split(/\r\n|\n/).each do |line|
      if line.start_with?(" ", "\t")
        lines.last << line.byteslice(1..)
      else
        lines << line.dup
      end
    end
    lines.each { |line| line.force_encoding(Encoding::UTF_8) }
    stack = []
    calendar = Hash.new { |hash, key| hash[key] = [] }
    events = []
    current = nil
    lines.each do |line|
      key, parameters, value = property(line)
      if key == "BEGIN"
        component = value.upcase
        allowed = case stack
        when [] then component == "VCALENDAR"
        when ["VCALENDAR"] then %w[VEVENT VTIMEZONE].include?(component)
        when ["VCALENDAR", "VEVENT"] then component == "VALARM"
        when ["VCALENDAR", "VTIMEZONE"] then %w[STANDARD DAYLIGHT].include?(component)
        else false
        end
        invalid! unless allowed
        stack << component
        current = Hash.new { |hash, name| hash[name] = [] } if component == "VEVENT"
      elsif key == "END"
        if stack == ["VCALENDAR", "VEVENT"]
          events << current
          invalid! if events.length > MAX_EVENTS
          current = nil
        end
        stack.pop
      elsif stack == ["VCALENDAR", "VEVENT"]
        current[key] << [parameters, value]
      elsif stack == ["VCALENDAR"]
        calendar[key] << [parameters, value]
      elsif stack == ["VCALENDAR", "VTIMEZONE"] && key == "TZID"
        TZInfo::Timezone.get(value)
      end
    end
    [calendar, events]
  end

  def property(line)
    scanner = StringScanner.new(line)
    key = scanner.scan(CalendarFeedPreview::TOKEN).upcase
    parameters = {}
    while scanner.scan(/;/)
      name = scanner.scan(CalendarFeedPreview::TOKEN).upcase
      scanner.scan(/=/)
      values = []
      loop do
        raw = scanner.scan(CalendarFeedPreview::PARAMETER_VALUE)
        values << (raw.start_with?('"') ? raw[1...-1] : raw)
        break unless scanner.scan(/,/)
      end
      invalid! if parameters.key?(name)
      parameters[name] = values
    end
    scanner.scan(/:/)
    [key, parameters, scanner.rest]
  end

  def one(properties, name)
    values = properties.fetch(name, [])
    invalid! if values.length > 1
    values.first
  end

  def bare(properties, name)
    entry = one(properties, name)
    return unless entry
    invalid! unless entry.first.empty?
    entry.last
  end

  def stamp(entry)
    invalid! unless entry
    parameters, value = entry
    invalid! unless (parameters.keys - %w[VALUE TZID]).empty? && parameters.values.all? { |values| values.length == 1 }
    kind = parameters.fetch("VALUE", ["DATE-TIME"]).first
    all_day = kind == "DATE"
    invalid! unless %w[DATE DATE-TIME].include?(kind)
    invalid! if all_day && parameters.key?("TZID")
    pattern = all_day ? /\A\d{8}\z/ : /\A\d{8}T\d{6}Z?\z/
    invalid! unless pattern.match?(value)
    invalid! if value.end_with?("Z") && parameters.key?("TZID")
    date = Date.strptime(value[0, 8], "%Y%m%d")
    invalid! unless date.year.between?(1900, 2200)
    hour, minute, second = all_day ? [0, 0, 0] : [value[9, 2].to_i, value[11, 2].to_i, value[13, 2].to_i]
    invalid! unless hour < 24 && minute < 60 && second < 60
    zone = if value.end_with?("Z")
      TZInfo::Timezone.get("UTC")
    elsif parameters.key?("TZID")
      TZInfo::Timezone.get(parameters.fetch("TZID").first)
    else
      @zone
    end
    result = Stamp.new(wall: Time.utc(date.year, date.month, date.day, hour, minute, second), zone: zone, all_day: all_day)
    result.instant
    result
  end

  def event(properties, cancel:)
    invalid! if %w[RDATE EXRULE].any? { |key| properties.key?(key) }
    uid = bare(properties, "UID")
    invalid! if uid.nil? || uid.strip.empty? || uid.bytesize > 1024
    status = bare(properties, "STATUS")
    invalid! if status && !%w[TENTATIVE CONFIRMED CANCELLED].include?(status)
    recurrence = one(properties, "RECURRENCE-ID")
    original = stamp(recurrence) if recurrence
    start_entry = one(properties, "DTSTART")
    cancelled = cancel || status == "CANCELLED"
    start = start_entry ? stamp(start_entry) : original
    invalid! unless start || cancelled
    finish_entry = one(properties, "DTEND")
    finish = stamp(finish_entry) if finish_entry
    duration = bare(properties, "DURATION")
    invalid! if finish && duration
    invalid! if finish && (finish.all_day != start.all_day || finish.instant <= start.instant)
    length = if finish
      start.all_day ? (finish.wall.to_date - start.wall.to_date).to_i * 86_400 : finish.instant - start.instant
    elsif duration
      match = /\AP(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)\z/.match(duration)
      invalid! unless match && match.captures.any? && match.captures.any? { |part| part && part.to_i.positive? }
      invalid! if duration.end_with?("T")
      weeks, days, hours, minutes, seconds = match.captures.map(&:to_i)
      invalid! if start.all_day && [hours, minutes, seconds].any?(&:positive?)
      invalid! if !start.all_day && [weeks, days].any?(&:positive?)
      weeks * 604_800 + days * 86_400 + hours * 3600 + minutes * 60 + seconds
    else
      start&.all_day ? 86_400 : 0
    end
    invalid! unless length.between?(0, MAX_DURATION)
    rule = bare(properties, "RRULE")
    invalid! if recurrence && (rule || properties.key?("EXDATE"))
    exclusions = properties.fetch("EXDATE", []).flat_map do |parameters, value|
      value.split(",", -1).map { |item| stamp([parameters, item]) }
    end
    invalid! unless exclusions.all? { |item| item.all_day == start.all_day }
    classes = properties.fetch("CLASS", [])
    restricted = !classes.empty? && !(classes.length == 1 && classes.first == [{}, "PUBLIC"])
    {
      uid: uid, original: original, start: start, length: length, cancelled: cancelled,
      restricted: restricted, rule: rule && recurrence_rule(rule, start), exclusions: exclusions.map(&:identity).to_set,
      explicit_length: !!(finish || duration),
      fields: {
        "title" => text(one(properties, "SUMMARY")&.last || "Untitled event", 500).then { |title| title.empty? ? "Untitled event" : title },
        "description" => text(one(properties, "DESCRIPTION")&.last.to_s, 16_000),
        "location" => text(one(properties, "LOCATION")&.last.to_s, 2000),
        "videoLink" => conference(properties)
      }.reject { |key, _| recurrence && !properties.key?({ "title" => "SUMMARY", "description" => "DESCRIPTION", "location" => "LOCATION", "videoLink" => "CONFERENCE" }.fetch(key)) }
    }
  end

  def recurrence_rule(value, start)
    parts = {}
    value.split(";", -1).each do |part|
      pair = part.split("=", -1)
      invalid! unless pair.length == 2
      key, item = pair
      invalid! if parts.key?(key)
      parts[key] = item
    end
    invalid! unless (parts.keys - %w[FREQ INTERVAL COUNT UNTIL BYDAY WKST]).empty?
    invalid! unless %w[DAILY WEEKLY].include?(parts["FREQ"])
    invalid! if parts["COUNT"] && parts["UNTIL"]
    interval = integer(parts.fetch("INTERVAL", "1"), 366)
    count = integer(parts["COUNT"], MAX_STEPS) if parts["COUNT"]
    until_stamp = if parts["UNTIL"]
      stamp([{ "VALUE" => [start.all_day ? "DATE" : "DATE-TIME"] }, parts["UNTIL"]])
    end
    invalid! if until_stamp && (until_stamp.all_day != start.all_day || until_stamp.instant < start.instant)
    invalid! if until_stamp && !start.all_day && !parts["UNTIL"].end_with?("Z")
    byday = parts["BYDAY"]&.split(",", -1)
    invalid! if byday && (byday.empty? || byday.uniq != byday || (byday - DAYS).any?)
    invalid! if byday && !byday.include?(DAYS[start.wall.to_date.cwday - 1])
    week_start = parts.fetch("WKST", "MO")
    invalid! unless DAYS.include?(week_start)
    { frequency: parts["FREQ"], interval: interval, count: count, until: until_stamp&.instant, days: byday, week_start: DAYS.index(week_start) }
  end

  def integer(value, max)
    invalid! unless /\A[1-9]\d{0,5}\z/.match?(value) && value.to_i <= max
    value.to_i
  end

  def occurrences(group)
    masters, overrides = group.partition { |row| row[:original].nil? }
    invalid! unless masters.length == 1
    master = masters.first
    by_id = {}
    overrides.each do |row|
      identity = row[:original].identity
      invalid! if by_id.key?(identity) || !master[:start] || row[:original].all_day != master[:start].all_day || row[:start].all_day != master[:start].all_day
      by_id[identity] = row
    end
    return [] if master[:cancelled]
    output = []
    each_start(master, by_id.values.map { |row| row[:original].instant }.max) do |start|
      identity = start.identity
      override = by_id.delete(identity)
      next if master[:exclusions].include?(identity) || override&.fetch(:cancelled)
      row = if override
        override.merge(fields: master[:fields].merge(override[:fields]), length: override[:explicit_length] ? override[:length] : master[:length])
      else
        master
      end
      actual = override ? row[:start] : start
      projected = project(row, actual, master[:rule] ? identity : nil, master[:restricted])
      if projected
        @output_bytes += self.class.serialized_bytes(projected) + (@output_count.zero? ? 0 : 1)
        invalid! if @output_bytes > MAX_SNAPSHOT_BYTES
        @output_count += 1
        invalid! if @output_count > MAX_OCCURRENCES
        output << projected
      end
    end
    invalid! unless by_id.empty?
    output
  end

  def each_start(master, last_override)
    first = master[:start]
    rule = master[:rule]
    return yield(first) unless rule
    date = first.wall.to_date
    anchor = date - ((date.cwday - 1 - rule[:week_start]) % 7)
    count = 0
    stop = [@limit, last_override || @limit].max
    loop do
      @steps += 1
      invalid! if @steps > MAX_STEPS
      offset = (date - first.wall.to_date).to_i
      day = DAYS[date.cwday - 1]
      selected = if rule[:frequency] == "DAILY"
        (offset % rule[:interval]).zero? && (!rule[:days] || rule[:days].include?(day))
      else
        (((date - anchor).to_i / 7) % rule[:interval]).zero? && (rule[:days] || [DAYS[first.wall.to_date.cwday - 1]]).include?(day)
      end
      # Resolve only selected dates; a DST gap in a recurrence is not silently shifted.
      if selected
        current = first.on(date)
        instant = current.instant
        break if instant > stop || (rule[:until] && instant > rule[:until])
        count += 1
        break if rule[:count] && count > rule[:count]
        yield current
        break if rule[:count] && count == rule[:count]
      end
      break if date > stop.to_date + 2
      date += 1
    end
  end

  def project(row, start, identity, restricted)
    from = start.instant
    invalid! if start.all_day && !(row[:length] % 86_400).zero?
    finish = if start.all_day
      start.on(start.wall.to_date + row[:length] / 86_400).instant
    else
      from + row[:length]
    end
    return if from > @limit || (finish > from ? finish <= @now : from < @now)
    local = @zone.utc_to_local(from)
    ending = @zone.utc_to_local(finish)
    id = Digest::SHA256.hexdigest(identity ? [row[:uid], identity].join("\0") : row[:uid])
    row[:fields].merge(
      "id" => id, "key" => id, "date" => start.all_day ? start.wall.strftime("%F") : local.strftime("%F"),
      "time" => start.all_day ? "" : local.strftime("%H:%M"), "allDay" => start.all_day,
      "endDate" => start.all_day ? (start.wall.to_date + row[:length] / 86_400).strftime("%F") : ending.strftime("%F"),
      "endTime" => start.all_day ? "" : ending.strftime("%H:%M"),
      "startsAt" => from.iso8601, "endsAt" => finish.iso8601,
      **(start.all_day ? {} : { "timeZone" => @zone.identifier }),
      "restricted" => restricted || row[:restricted]
    )
  end

  def text(value, limit)
    value = value.gsub(/\\([nN,;\\])/) { Regexp.last_match(1).match?(/[nN]/) ? "\n" : Regexp.last_match(1) }
    return "" if @source_urls.any? { |url| value.include?(url) }
    value = value.gsub(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/, "")
    return "" if @source_urls.any? { |url| value.include?(url) }
    value.strip.each_char.take(limit).join
  end

  def conference(properties)
    candidates = properties.fetch("CONFERENCE", []).filter_map do |parameters, value|
      next if parameters.key?("VALUE") && parameters["VALUE"] != ["URI"]
      next if value.bytesize > 4096 || value.match?(/[\x00-\x20\x7f\\]/) || @source_urls.any? { |url| value.include?(url) }
      uri = URI.parse(value)
      next unless uri.is_a?(URI::HTTPS) && uri.host && /\A[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\z/i.match?(uri.host)
      next if uri.userinfo || uri.fragment || uri.port != 443
      value
    rescue URI::InvalidURIError
      nil
    end
    candidates.uniq.length == 1 ? candidates.first : ""
  end
end
