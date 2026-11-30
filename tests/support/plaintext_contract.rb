require_relative "../../config/application"
Rails.application.initialize!
PluginCatalog.prepare!

workspace = Workspace.new(Workspace.empty, "fixture-author", "organizer")
invalid = lambda do |input, status = 400|
  begin
    workspace.change(input)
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
message = { "operation" => "message.send", "plugin" => "messages", "body" => "Fixture text" }
[message.merge("envelope" => {}), message.merge("body" => " "), message.merge("body" => "x" * 2_001),
  message.merge("body" => {}), message.merge("id" => SecureRandom.uuid)].each { |input| invalid.call(input) }
created = workspace.change(record)
raise "Server did not assign UUID" unless created.fetch(:id).match?(/\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\z/)
view_options = { today: "2027-12-01", member_ids: ["fixture-author"] }
stored = workspace.view(**view_options).fetch(:records).first
raise "Capacity not normalized" unless stored.fetch("data").fetch("capacity") == 2
raise "Upcoming signup unavailable" unless stored.fetch("availability") == { needsHelp: true, remaining: 2, canSignUp: true }
past = workspace.view(**view_options.merge(today: "2027-12-02")).fetch(:records).first
raise "Past signup still available" if past.fetch("availability").fetch(:canSignUp)
plan = workspace.change(meal.merge("data" => meal["data"].merge("recipe" => "https://example.org")))
raise "URL not normalized" unless workspace.view(**view_options).fetch(:records).find { |r| r["id"] == plan[:id] }["data"]["recipe"] == "https://example.org/"
fund = workspace.change({ "operation" => "record.save", "plugin" => "fundraising", "title" => "Fixture fund", "data" => { "goal" => "350.25" } })
raise "Money not normalized" unless workspace.view(**view_options).fetch(:records).find { |r| r["id"] == fund[:id] }["data"]["goal"] == 35_025
sent = workspace.change(message)
raise "Message body missing" unless workspace.view(**view_options).fetch(:messages).find { |m| m["id"] == sent[:id] }["body"] == "Fixture text"
puts "Plaintext validation contract passed."
