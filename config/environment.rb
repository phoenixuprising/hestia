require_relative "application"

File.umask(0o077)
Rails.application.initialize!
Database.prepare!
PluginCatalog.prepare!
Security.prepare!
