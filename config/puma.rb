port ENV.fetch("PORT", 8080), ENV.fetch("BIND_HOST", "127.0.0.1")
threads 4, 4

calendar_refresh_scheduler = nil
after_booted do
  require_relative "environment"
  calendar_refresh_scheduler ||= CalendarFeedRefreshScheduler.new
  calendar_refresh_scheduler.start
end

stop_calendar_refresh = -> { Thread.new { calendar_refresh_scheduler&.stop }.join }
after_stopped(&stop_calendar_refresh)
before_restart(&stop_calendar_refresh)
