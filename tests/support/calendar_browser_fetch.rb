raise "Synthetic browser fetcher is test-only" unless ENV["RAILS_ENV"] == "test" && ENV["HESTIA_CALENDAR_BROWSER_TEST"] == "1"
require_relative "../../config/environment"

class CalendarFeedFetcher
  @browser_fetches = 0
  @browser_fetch_mutex = Mutex.new

  def self.fetch(url)
    raise "Unexpected synthetic feed URL" unless url == "https://calendar.example.invalid/synthetic-browser.ics"
    count = @browser_fetch_mutex.synchronize { @browser_fetches += 1 }
    start = (Time.now.utc + 86_400).strftime("%Y%m%dT003000Z")
    finish = (Time.now.utc + 86_400).strftime("%Y%m%dT013000Z")
    title = count > 2 ? "Refreshed synthetic gathering" : "Synthetic browser gathering"
    ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:synthetic-browser", "X-WR-CALNAME:Synthetic browser source",
      "BEGIN:VEVENT", "UID:synthetic-browser-event", "DTSTART:#{start}", "DTEND:#{finish}",
      "SUMMARY:#{title}", "DESCRIPTION:Synthetic public description", "LOCATION:Synthetic hall",
      "CONFERENCE;VALUE=URI:https://video.example.invalid/synthetic-room", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n").b
  end
end
