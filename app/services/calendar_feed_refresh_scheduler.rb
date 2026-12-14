class CalendarFeedRefreshScheduler
  POLL_SECONDS = 30

  def initialize
    @mutex = Mutex.new
    @wake = ConditionVariable.new
    @stopping = false
  end

  def start
    @mutex.synchronize do
      return self if @thread&.alive?
      @stopping = false
      @thread = Thread.new { run }
      @thread.name = "calendar-feed-refresh"
    end
    self
  end

  def stop
    thread = @mutex.synchronize do
      @stopping = true
      @wake.broadcast
      @thread
    end
    thread&.join
  end

  private

  def run
    loop do
      break if @mutex.synchronize { @stopping }
      worked = false
      begin
        Rails.application.executor.wrap { worked = CalendarFeedRefresh.refresh_due }
      rescue StandardError
        Rails.logger.warn("Calendar refresh worker could not complete a check.")
      end
      @mutex.synchronize do
        @wake.wait(@mutex, POLL_SECONDS) unless @stopping || worked
      end
    end
  end
end
