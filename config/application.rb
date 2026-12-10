require_relative "boot"
require "rails"
require "action_controller/railtie"
require "active_record/railtie"
require_relative "../app/services/request_boundary"
require_relative "../app/services/error_reporter"

module Hestia
  class Application < Rails::Application
    config.load_defaults 8.1
    config.eager_load = false
    config.api_only = true
    config.secret_key_base = ENV.fetch("SECRET_KEY_BASE") { SecureRandom.hex(64) }
    config.logger = ActiveSupport::Logger.new($stdout)
    config.log_level = :warn
    config.public_file_server.enabled = true
    config.filter_parameters += %i[password code token]
    config.public_file_server.headers = { "cache-control" => "no-cache" }
    config.consider_all_requests_local = false
    config.middleware.insert_before 0, RequestBoundary
    reporter = ErrorReporter.configure
    config.x.error_reporter = reporter
    if reporter
      renderer = ActionDispatch::PublicExceptions.new(Rails.public_path)
      config.exceptions_app = lambda do |env|
        error = env["action_dispatch.exception"]
        reporter.report(error) if env["PATH_INFO"].to_s.match?(%r{\A/5\d\d\z}) && error.is_a?(Exception)
        renderer.call(env)
      end
    end
  end
end
