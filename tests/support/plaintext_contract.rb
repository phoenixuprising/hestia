require_relative "../../config/application"
Rails.application.initialize!
PluginCatalog.prepare!

data = Workspace.empty
workspace = Workspace.new(data, "fixture-author", "organizer", today: "2027-12-01")
invalid = lambda do |input, status = 400, actor = workspace|
  begin
    actor.change(input)
    raise "Invalid plaintext input accepted"
  rescue DomainError => error
    raise unless error.status == status
  end
end
record = { "operation" => "record.save", "plugin" => "events", "title" => "Fixture event",
  "data" => { "date" => "2027-12-01", "capacity" => "2" } }
[
  record.merge("content" => { "ciphertext" => "obsolete" }),
  record.merge("newId" => SecureRandom.uuid),
  record.merge("title" => " "),
  record.merge("title" => "x" * 111),
  record.merge("description" => "x" * 4_001),
  record.merge("data" => []),
  record.merge("data" => record["data"].merge("unexpected" => "value")),
  record.merge("data" => record["data"].merge("date" => "2027-02-30")),
  record.merge("data" => record["data"].merge("date" => "2200-01-01")),
  record.merge("data" => record["data"].merge("time" => "24:00")),
  record.merge("data" => record["data"].merge("capacity" => "1001")),
  record.merge("data" => record["data"].merge("capacity" => "2.5")),
  record.merge("data" => record["data"].merge("capacity" => nil)),
  record.merge("data" => record["data"].merge("capacity" => {}))
].each { |input| invalid.call(input) }
[nil, "", SecureRandom.uuid].each { |id| invalid.call(record.merge("id" => id), 404) }
meal = { "operation" => "record.save", "plugin" => "meal-plans", "title" => "Fixture plan", "data" => { "menu" => "Soup" } }
%w[javascript:alert(1) https://user:password@example.org/ ftp://example.org/].each do |url|
  invalid.call(meal.merge("data" => meal["data"].merge("recipe" => url)))
end
invalid.call({ "operation" => "record.save", "plugin" => "meal-trains", "title" => "Fixture train",
  "data" => { "date" => "2027-12-01", "endDate" => "2028-02-01" } })
invalid.call({ "operation" => "record.save", "plugin" => "fundraising", "title" => "Fixture fund", "data" => { "goal" => "-10" } })
created = workspace.change(record)
raise "Server did not assign UUID" unless created.fetch(:id).match?(/\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\z/)
view_options = { member_ids: ["fixture-author"] }
stored = workspace.view(**view_options).fetch(:records).first
raise "Capacity not normalized" unless stored.fetch("data").fetch("capacity") == 2
raise "Upcoming signup unavailable" unless stored.fetch("availability") == { needsHelp: true, remaining: 2, closed: false, canSignUp: true }
past_workspace = Workspace.new(data, "fixture-author", "organizer", today: "2027-12-02")
past = past_workspace.view(**view_options).fetch(:records).first
raise "Past signup still available" unless past.fetch("availability") == { needsHelp: false, remaining: 2, closed: true, canSignUp: false }
signup = { "operation" => "commitment.set", "id" => created[:id], "active" => true }
invalid.call(signup, 409, past_workspace)
workspace.change(signup)
past_workspace.change(signup)
past_workspace.change(signup.merge("active" => false))
invalid.call(signup, 409, past_workspace)

train = workspace.change({ "operation" => "record.save", "plugin" => "meal-trains", "title" => "Fixture delivery",
  "data" => { "date" => "2027-12-01", "endDate" => "2027-12-02" } })
slot = signup.merge("id" => train[:id], "slot" => "2027-12-01")
invalid.call(slot, 409, past_workspace)
workspace.change(slot)
past_workspace.change(slot)
past_workspace.change(slot.merge("active" => false))
invalid.call(slot, 409, past_workspace)
past_workspace.change(slot.merge("slot" => "2027-12-02"))
plan = workspace.change(meal.merge("data" => meal["data"].merge("recipe" => "https://example.org")))
raise "URL not normalized" unless workspace.view(**view_options).fetch(:records).find { |r| r["id"] == plan[:id] }["data"]["recipe"] == "https://example.org/"
fund = workspace.change({ "operation" => "record.save", "plugin" => "fundraising", "title" => "Fixture fund", "data" => { "goal" => "350.25" } })
raise "Money not normalized" unless workspace.view(**view_options).fetch(:records).find { |r| r["id"] == fund[:id] }["data"]["goal"] == 35_025
legacy_messages = [{ "id" => "legacy-message", "body" => "Preserve exactly", "author" => "legacy-author", "createdAt" => "2020-01-01T00:00:00Z" }]
data["messages"] = Marshal.load(Marshal.dump(legacy_messages))
data.fetch("enabled") << "messages"
legacy_workspace = Workspace.new(data, "fixture-author", "organizer", today: "2027-12-01")
legacy_workspace.change(record.merge("title" => "Write beside legacy messages"))
raise "Legacy messages were changed by workspace write" unless data.fetch("messages") == legacy_messages
legacy_view = legacy_workspace.view(**view_options)
raise "Legacy messages leaked into workspace view" if legacy_view.key?(:messages) || legacy_view.key?("messages")
raise "Legacy messages plugin leaked into workspace view" if legacy_view.fetch(:plugins).any? { |plugin| plugin["id"] == "messages" }
circle = { "id" => "fixture-circle", "name" => "Fixture circle", "time_zone" => "America/Denver", "role" => "member" }
store = CircleStore.new(Object.new.tap { |db| def db.execute(*) = [] })
before_midnight = store.view(circle, "fixture-author", data, now: Time.utc(2026, 12, 1, 6, 59, 59))
raise "Circle date is not local" unless before_midnight.fetch(:availabilityDate) == "2026-11-30"
raise "Invalid midnight refresh delay" unless before_midnight.fetch(:availabilityRefreshIn) == 1_000
before_dst = store.view(circle, "fixture-author", data, now: Time.utc(2026, 3, 8, 8, 59, 59))
raise "Invalid offset-change refresh delay" unless before_dst.fetch(:availabilityRefreshIn) == 1_000
after_dst = store.view(circle, "fixture-author", data, now: Time.utc(2026, 3, 8, 9, 0, 0))
raise "Invalid refresh delay after offset change" unless after_dst.fetch(:availabilityRefreshIn) == 21 * 3_600_000
puts "Plaintext validation contract passed."
