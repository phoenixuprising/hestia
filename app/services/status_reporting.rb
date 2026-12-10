class StatusReporting
  def initialize(app, reporter)
    @app = app
    @reporter = reporter
  end

  def call(env)
    response = @app.call(env)
    status = response[0]
    exception = env["action_dispatch.exception"]
    @reporter.report_status(status, exception: exception)
    response
  end
end
