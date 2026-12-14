require "minitest/autorun"
require_relative "../app/services/calendar_feed_preview"

class CalendarFeedPreviewTest < Minitest::Test
  def calendar(*lines)
    ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Synthetic Hestia Tests//EN", *lines, "END:VCALENDAR", ""].join("\r\n")
  end

  def parse(bytes)
    CalendarFeedPreview.parse(bytes)
  end

  def assert_invalid(bytes, error = :invalid_calendar)
    result = parse(bytes)
    assert_equal :malformed, result.kind
    assert_nil result.display_name
    assert_equal error, result.error
    refute_includes result.inspect, "PRIVATE-SENTINEL"
  end

  def test_valid_empty_and_unnamed_calendars
    [calendar, calendar("BEGIN:VEVENT", "UID:synthetic-event", "DTSTAMP:20260101T000000Z", "DTSTART:20260201T120000Z", "SUMMARY:PRIVATE-SENTINEL", "END:VEVENT")].each do |bytes|
      result = parse(bytes)
      assert_equal :calendar, result.kind
      assert_nil result.display_name
      assert_nil result.error
      refute_includes result.inspect, "PRIVATE-SENTINEL"
    end
  end

  def test_extracts_only_calendar_level_name_and_prefers_standard_name
    result = parse(calendar(
      "X-WR-CALNAME:Fallback", "NAME;LANGUAGE=en:Community pantry",
      "BEGIN:VEVENT", "UID:synthetic-event", "DTSTAMP:20260101T000000Z", "DTSTART:20260201T120000Z",
      "NAME:PRIVATE-SENTINEL", "SUMMARY:PRIVATE-SENTINEL", "ATTENDEE:mailto:synthetic@example.invalid",
      "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "DESCRIPTION:PRIVATE-SENTINEL", "END:VALARM", "END:VEVENT"
    ))
    assert_equal :calendar, result.kind
    assert_equal "Community pantry", result.display_name
    assert_equal %i[display_name error kind], result.to_h.keys.sort
    refute_includes result.inspect, "PRIVATE-SENTINEL"
    refute_includes result.inspect, "synthetic@example.invalid"
  end

  def test_unfolds_and_decodes_icalendar_text_including_multibyte_folds
    bytes = calendar('X-WR-CALNAME;LANGUAGE="en;test:synthetic":Café\\, pantry\\; ', "\tfriends\\nRoom \\\\ ", " two")
    result = parse(bytes)
    assert_equal :calendar, result.kind
    assert_equal "Café, pantry; friends Room \\ two", result.display_name

    bytes = calendar("NAME:Café").b.sub("é".b, "\xc3\r\n \xa9".b)
    assert_equal "Café", parse(bytes).display_name
  end

  def test_accepts_rfc_parameter_whitespace_empty_values_and_quoted_delimiters
    ["CN=Synthetic Person", "CN=Synthetic\tPerson", "CN=", "CN=\"Synthetic\tPerson\"",
      'CN="Synthetic; Person: Pantry, Team"', 'CN=,Synthetic,"Pantry, Team"'].each do |parameter|
      result = parse(calendar("BEGIN:VEVENT", "ATTENDEE;#{parameter}:mailto:synthetic@example.invalid", "END:VEVENT"))
      assert_equal :calendar, result.kind, parameter.inspect
      assert_nil result.display_name
    end
  end

  def test_rejects_parameter_values_with_missing_delimiters
    ['ATTENDEE;CN', 'ATTENDEE;CN=Synthetic Person', 'ATTENDEE;CN="Synthetic Person"',
      'ATTENDEE;CN="Synthetic Person:mailto:synthetic@example.invalid',
      'ATTENDEE;CN="Synthetic"Person:mailto:synthetic@example.invalid',
      'ATTENDEE;CN=Synthetic"Person:mailto:synthetic@example.invalid',
      'ATTENDEE;CN=;ROLE:mailto:synthetic@example.invalid'].each do |line|
      assert_invalid(calendar("BEGIN:VEVENT", line, "END:VEVENT"))
    end
  end

  def test_normalizes_name_whitespace_after_removing_formatting_characters
    assert_equal "Pantry", parse(calendar("NAME:\u200b Pantry \ufeff")).display_name
    assert_nil parse(calendar("NAME:\u200b \ufeff")).display_name
    assert_equal "Fallback", parse(calendar("NAME:\u200b \ufeff", "X-WR-CALNAME:Fallback")).display_name
  end

  def test_name_is_plain_text_not_html_and_has_bounded_display_length
    assert_equal "<b>Pantry</b> & friends", parse(calendar("NAME:<b>Pantry</b> & friends")).display_name
    assert_equal "Communitypantry", parse(calendar("NAME:Community\u202epantry\\n")).display_name
    name = parse(calendar("NAME:#{"é" * 300}")).display_name
    assert_equal CalendarFeedPreview::MAX_NAME_CHARACTERS, name.length
    assert name.valid_encoding?
    assert_nil parse(calendar("NAME: \\n\t")).display_name
    assert_equal "Fallback", parse(calendar("NAME: ", "X-WR-CALNAME:Fallback")).display_name
  end

  def test_accepts_bom_lf_and_case_insensitive_property_and_component_names
    bytes = "\uFEFF" + calendar("name:Synthetic pantry").gsub("\r\n", "\n").gsub("VCALENDAR", "vcalendar")
    assert_equal "Synthetic pantry", parse(bytes).display_name
  end

  def test_distinguishes_html_and_sign_in_pages_without_returning_page_content
    ["<!DOCTYPE html><html>PRIVATE-SENTINEL</html>", "\uFEFF \n<html><body>PRIVATE-SENTINEL</body></html>",
      "<!-- synthetic sign-in page -->\n<html>PRIVATE-SENTINEL</html>",
      "<!-- synthetic sign-in page --!>\n<html>PRIVATE-SENTINEL</html>",
      " \t<!-- first -->\n<!-- second\ncomment -->\t<HTML>PRIVATE-SENTINEL</HTML>",
      '<form action="/login">PRIVATE-SENTINEL</form>'].each do |bytes|
      result = parse(bytes)
      assert_equal :html, result.kind
      assert_nil result.display_name
      assert_nil result.error
      refute_includes result.inspect, "PRIVATE-SENTINEL"
    end
  end

  def test_html_comment_scanning_handles_unclosed_and_non_html_prefixes
    assert_invalid("<!-- unclosed\n<html>PRIVATE-SENTINEL</html>")
    assert_invalid("<!-- synthetic -->\nPRIVATE-SENTINEL")
    assert_invalid("<!--" * 100_000)
  end

  def test_rejects_broken_envelopes_and_content_lines
    [nil, "", "PRIVATE-SENTINEL", "BEGIN:VEVENT\nEND:VEVENT", calendar.sub("END:VCALENDAR", "END:VEVENT"),
      calendar.sub("END:VCALENDAR\r\n", ""), calendar + calendar, "PRIVATE-SENTINEL\n" + calendar,
      calendar + "PRIVATE-SENTINEL", calendar("BROKEN PRIVATE-SENTINEL"), calendar("NAME;BROKEN:PRIVATE-SENTINEL"),
      calendar('NAME;LANGUAGE="unclosed:PRIVATE-SENTINEL'), calendar("BEGIN:VEVENT"), calendar("END:VEVENT"),
      calendar("BEGIN:VCALENDAR", "END:VCALENDAR"), calendar.sub("VERSION:2.0\r\n", ""),
      calendar.sub("PRODID:-//Synthetic Hestia Tests//EN\r\n", ""), calendar.sub("VERSION:2.0", "VERSION:1.0"),
      calendar("VERSION:2.0"), calendar("PRODID:duplicate"), calendar("NAME:bad\x00PRIVATE-SENTINEL"),
      calendar("NAME:bad\xff".b), calendar.gsub("\r\n", "\r"), " folded\n" + calendar,
      calendar("NAME:PRIVATE-SENTINEL", "BROKEN")].each { |bytes| assert_invalid(bytes) }
  end

  def test_bounds_bytes_lines_unfolded_line_length_and_nesting
    assert_invalid("PRIVATE-SENTINEL" + "x" * CalendarFeedPreview::MAX_BYTES, :too_large)
    assert_invalid(calendar(*Array.new(CalendarFeedPreview::MAX_LINES, "X-SYNTHETIC:ok")))
    assert_invalid(calendar("NAME:#{"x" * CalendarFeedPreview::MAX_LINE_BYTES}"))
    assert_invalid(calendar("NAME:#{"x" * 10_000}", " #{"x" * 10_000}"))
    assert_invalid(calendar(*Array.new(CalendarFeedPreview::MAX_DEPTH, "BEGIN:X-SYNTHETIC"), *Array.new(CalendarFeedPreview::MAX_DEPTH, "END:X-SYNTHETIC")))
  end

  def test_bounds_physical_lines_with_and_without_a_trailing_newline
    bytes = calendar(*Array.new(CalendarFeedPreview::MAX_LINES - 4, "X:ok"))
    assert_equal :calendar, parse(bytes).kind
    assert_equal :calendar, parse(bytes.delete_suffix("\r\n")).kind
    assert_invalid(bytes + "X:extra\r\n")
    assert_invalid(bytes + "X:extra")
    assert_invalid("\n" * CalendarFeedPreview::MAX_BYTES)
  end

  def test_accepts_a_response_at_the_exact_byte_limit
    prefix = calendar.delete_suffix("END:VCALENDAR\r\n")
    ending = "END:VCALENDAR\r\n"
    padding = "X-SYNTHETIC:#{"x" * 1000}\r\n"
    remaining = CalendarFeedPreview::MAX_BYTES - prefix.bytesize - ending.bytesize
    count, tail = remaining.divmod(padding.bytesize)
    bytes = prefix + padding * count + "X:#{"x" * (tail - 4)}\r\n" + ending
    assert_equal CalendarFeedPreview::MAX_BYTES, bytes.bytesize
    assert_equal :calendar, parse(bytes).kind
    assert_invalid(bytes + "x", :too_large)
  end

  def test_does_not_mutate_input_or_retain_names_between_calls
    bytes = calendar("NAME:Synthetic pantry").freeze
    assert_equal "Synthetic pantry", parse(bytes).display_name
    assert_nil parse(calendar).display_name
    assert bytes.frozen?
  end
end
