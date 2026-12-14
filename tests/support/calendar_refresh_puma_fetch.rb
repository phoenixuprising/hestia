require_relative "../../config/environment"

class CalendarFeedFetcher
  def self.fetch(_url)
    raise "Refresh held a database connection" if ActiveRecord::Base.connection_pool.active_connection?
    start = (Time.now.utc + 86_400).strftime("%Y%m%dT120000Z")
    finish = (Time.now.utc + 86_400).strftime("%Y%m%dT130000Z")
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:synthetic\r\nBEGIN:VEVENT\r\nUID:synthetic-event\r\nDTSTART:#{start}\r\nDTEND:#{finish}\r\nSUMMARY:Offline Puma scheduled update\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n".b
  end
end
