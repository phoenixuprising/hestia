require_relative "../../config/application"
Rails.application.initialize!

slot_id = "11111111-1111-4111-8111-111111111111"
weekly = { "id" => slot_id, "rule" => "weekly", "date" => "2072-02-07", "time" => "15:00", "place" => "Fixture Park" }
monthly = weekly.merge("id" => "22222222-2222-4222-8222-222222222222", "rule" => "monthly", "date" => "2072-01-31")
once = weekly.merge("id" => "33333333-3333-4333-8333-333333333333", "rule" => "once", "date" => "2072-02-08")
midweek = weekly.merge("id" => "44444444-4444-4444-8444-444444444444", "date" => "2072-02-10", "time" => "18:00", "place" => "Fixture Hall")
baseline = { "title" => "Fixture meal", "slug" => "fixture-meal", "key" => 10_000, "zone" => "UTC",
  "slots" => [weekly, monthly, midweek], "moves" => {} }
calendar = DistroSchedule.new(baseline)
february = calendar.between(Date.new(2072, 2, 1), Date.new(2072, 2, 29))
raise "Weekly slots lost their distinct appointments" unless february.first(2).map { |meal| meal.values_at("date", "time", "place") } ==
  [["2072-02-07", "15:00", "Fixture Park"], ["2072-02-10", "18:00", "Fixture Hall"]]
raise "Monthly occurrence did not clamp to February" unless february.last.values_at("slot", "date") == [monthly["id"], "2072-02-29"]
raise "Monthly occurrence lost its original day" unless calendar.between(Date.new(2072, 3, 31), Date.new(2072, 3, 31)).first["slot"] == monthly["id"]

distant_meal = calendar.between(Date.new(2074, 1, 1), Date.new(2074, 1, 31)).first
later = calendar.upcoming(now: Time.utc(2072, 2, 1), limit: 1, after: distant_meal).first
raise "Related upcoming meals did not start after the selected occurrence" unless later &&
  later["date"] + later["time"] > distant_meal["date"] + distant_meal["time"]

one_meal = DistroSchedule.new(baseline.merge("slots" => [once]))
meal = one_meal.occurrence("#{once["id"]}.10000")
long_move = DistroSchedule.new(one_meal.move(meal, { "date" => "2074-03-09", "time" => "15:00", "place" => "Fixture Hall" }))
raise "Upcoming lookup missed a distant move" unless long_move.upcoming(now: Time.utc(2072, 2, 1), limit: 1).first["date"] == "2074-03-09"
raise "Original appointment still in calendar" unless long_move.between(Date.new(2072, 2, 8), Date.new(2072, 2, 8)).empty?

workspace = { "enabled" => ["distros"] }
store = DistroStore.new(workspace, "fixture-member", "organizer", time_zone: "America/Denver")
schedule = { "operation" => "distro.schedule", "revision" => 0, "title" => "Fixture meal", "slots" => [weekly] }
first = store.change(schedule)
second = store.change(schedule)
raise "Slug allocation failed" unless [first[:slug], second[:slug]] == %w[fixture-meal fixture-meal-2]
entry = workspace.fetch("distros").first
plan = entry.fetch("plan")
raise "Creation ignored the circle time zone" unless plan["zone"] == "America/Denver"

public_plan = plan.merge("title" => "Published fixture", "slots" => [weekly.merge("place" => "Public shelter")])
public_payload = { "operation" => "distro.save", "id" => entry.fetch("id"), "revision" => entry.fetch("revision"),
  "slots" => [slot_id], "plan" => plan, "public" => public_plan }
store.change(public_payload)

target, booked = DistroSchedule.new(plan).between(Date.new(2072, 2, 7), Date.new(2072, 2, 14))
move = { "operation" => "distro.move", "id" => entry.fetch("id"), "revision" => entry.fetch("revision"),
  "meal" => target.fetch("id"), "date" => "2072-02-10", "time" => "16:00", "place" => "Fixture Hall" }
store.change(move)
begin
  store.change(move)
  raise "Stale revision accepted"
rescue DomainError => error
  raise unless error.status == 409
end

guest = DistroStore.new(workspace, nil, nil, public_access: true)
guest.change({ "operation" => "distro.contribution", "id" => entry.fetch("id"), "entry" => SecureRandom.uuid,
  "meal" => booked.fetch("id"), "slot" => slot_id, "date" => booked.fetch("date"), "type" => "supplies",
  "public" => { "name" => "Fixture plates" } })
rename = schedule.merge("id" => entry.fetch("id"), "revision" => entry.fetch("revision"),
  "title" => "Renamed fixture", "slots" => [weekly.to_a.reverse.to_h])
store.change(rename)
current = DistroSchedule.new(entry.fetch("plan"))
raise "Title-only edit undid the move" unless current.occurrence(target["id"]).values_at("date", "place") == ["2072-02-10", "Fixture Hall"]
raise "Title-only edit changed the canonical link" unless entry.dig("plan", "slug") == first[:slug]
store.change(rename.merge("revision" => entry.fetch("revision"), "slots" => [once]))
current = DistroSchedule.new(entry.fetch("plan"))
raise "Removed slot lost its booked meal" unless current.occurrence(booked["id"]) == booked
raise "Private edits changed the published schedule" unless entry["public"] == public_plan
raise "Private edits lost the public contribution" unless guest.public_view(entry.fetch("id")).fetch("contributions").size == 1

adjusted = DistroSchedule.new(plan).reschedule([weekly.merge("time" => "16:00")], [booked["id"]], now: Time.utc(2072, 1, 1))
latest = DistroSchedule.new(adjusted).reschedule([weekly.merge("time" => "17:00")], [booked["id"]], now: Time.utc(2072, 1, 1))
raise "Future booked meal stopped following the recurring schedule" unless DistroSchedule.new(latest).occurrence(booked["id"])["time"] == "17:00"

historical_slot = once.merge("date" => "2020-04-06", "time" => "12:00", "place" => "Old fixture hall")
historical = DistroSchedule.new(baseline.merge("slots" => [historical_slot]))
historical_id = "#{historical_slot["id"]}.10000"
booked_past = historical.occurrence(historical_id)
revised = historical.reschedule([historical_slot.merge("time" => "17:00")], [historical_id], now: Time.utc(2072, 1, 1))
raise "Schedule edit rewrote a past booking" unless DistroSchedule.new(revised).occurrence(historical_id) == booked_past
same = historical.reschedule([historical_slot], [historical_id], now: Time.utc(2072, 1, 1))
raise "Unchanged past appointment added an override" unless same["moves"].empty?

other = workspace.fetch("distros").last
other_id = other.fetch("id")
store.change(rename.merge("id" => other_id, "revision" => other.fetch("revision"), "slots" => [weekly, midweek]))
original = DistroSchedule.new(other.fetch("plan")).between(Date.new(2072, 2, 7), Date.new(2072, 2, 7)).first
store.change(move.merge("id" => other_id, "revision" => other.fetch("revision"), "meal" => original.fetch("id")))
private_schedule = other.fetch("plan")
public_slots = [weekly.merge("place" => "Fixture public shelter"), midweek.merge("place" => "Fixture public community center")]
publication = { "operation" => "distro.publish", "id" => other_id, "revision" => other.fetch("revision"),
  "title" => "Open meal fixture", "slots" => public_slots }
creator_without_organizer_role = DistroStore.new(workspace, "fixture-member", "member")
other_organizer = DistroStore.new(workspace, "another-member", "organizer")
[creator_without_organizer_role, other_organizer].each do |unauthorized|
  begin
    unauthorized.change(publication)
    raise "Unauthorized publication accepted"
  rescue DomainError => error
    raise unless error.status == 403
  end
end
published = store.change(publication)
raise "Publication reused a private slug" unless published[:slug] == "open-meal-fixture"
raise "First publication copied private moves" unless other.fetch("public").fetch("moves").empty?
public_appointment = DistroSchedule.new(other.fetch("public")).occurrence(original.fetch("id"))
raise "First publication did not use explicit public details" unless public_appointment.fetch("place") == "Fixture public shelter"

public_target = { "id" => other_id, "meal" => public_appointment.fetch("id"), "slot" => slot_id,
  "date" => public_appointment.fetch("date"), "type" => "supplies" }
need_id = SecureRandom.uuid
public_actor = DistroStore.new(workspace, "fixture-visitor", nil, public_access: true)
public_actor.change(public_target.merge("operation" => "distro.need", "entry" => need_id, "amount" => 10,
  "slots" => [slot_id], "public" => { "name" => "Fixture plates", "ends" => "2072-02-14" }))
published_offer = public_target.merge("operation" => "distro.contribution", "need" => need_id, "quantity" => 4,
  "entry" => SecureRandom.uuid, "public" => { "name" => "Fixture plates" })
guest.change(published_offer)
public_view = guest.page_view(other_id, target: public_target["meal"], now: Time.utc(2072, 1, 1))
raise "Claim did not reduce availability for its occurrence" unless public_view.fetch("mealNeeds").first.fetch("remaining") == 6
next_week = DistroSchedule.new(other.fetch("public")).between(Date.new(2072, 2, 14), Date.new(2072, 2, 14)).first
next_view = guest.page_view(other_id, target: next_week.fetch("id"), now: Time.utc(2072, 1, 1))
raise "Claim leaked into another occurrence" unless next_view.fetch("mealNeeds").first.fetch("remaining") == 10
after_end = DistroSchedule.new(other.fetch("public")).between(Date.new(2072, 2, 21), Date.new(2072, 2, 21)).first
raise "Recurring need ignored end date" unless guest.page_view(other_id, target: after_end.fetch("id")).fetch("mealNeeds").empty?
midweek_meal = DistroSchedule.new(other.fetch("public")).between(Date.new(2072, 2, 10), Date.new(2072, 2, 10)).first
raise "Recurring need applied to an unrelated slot" unless guest.page_view(other_id, target: midweek_meal.fetch("id")).fetch("mealNeeds").empty?

store.change(publication.merge("revision" => other.fetch("revision"), "slots" => [public_slots.first.merge("time" => "16:00"), public_slots.last]))
edited_public = DistroSchedule.new(other.fetch("public")).occurrence(original.fetch("id"))
raise "Public booking lost its prior public appointment" unless edited_public["time"] == "16:00" &&
  edited_public.dig("previous", "place") == "Fixture public shelter"
store.change(publication.merge("revision" => other.fetch("revision"), "slots" => [public_slots.last]))
raise "Public edit lost a removed slot booking" unless DistroSchedule.new(other.fetch("public")).occurrence(original.fetch("id")) == edited_public
raise "Public edits rewrote the private schedule" unless other.fetch("plan") == private_schedule
public_move = move.merge("operation" => "distro.move-public", "id" => other_id, "revision" => other.fetch("revision"),
  "meal" => edited_public.fetch("id"), "date" => "2072-02-11", "time" => "12:00", "place" => "New public hall")
[creator_without_organizer_role, other_organizer].each do |unauthorized|
  begin
    unauthorized.change(public_move)
    raise "Unauthorized public move accepted"
  rescue DomainError => error
    raise unless error.status == 403
  end
end
store.change(public_move)
moved_public = DistroSchedule.new(other.fetch("public")).occurrence(original.fetch("id"))
raise "Public move did not update its appointment" unless moved_public.values_at("date", "time", "place") ==
  ["2072-02-11", "12:00", "New public hall"]
raise "Public move lost or exposed prior details" unless moved_public.fetch("previous") == edited_public.slice("date", "time", "place")
raise "Public move rewrote the private schedule" unless other.fetch("plan") == private_schedule
raise "Public move detached the guest signup" unless guest.public_view(other_id).fetch("contributions").first.fetch("meal") == moved_public.fetch("id")
store.change("operation" => "distro.unpublish", "id" => other_id, "revision" => other.fetch("revision"))
begin
  guest.public_view(other_id)
  raise "Unpublished schedule is still visible"
rescue DomainError => error
  raise unless error.status == 404
end
raise "Unpublishing lost contribution history" unless other.fetch("contributions").size == 1
begin
  store.change(public_move.merge("revision" => other.fetch("revision")))
  raise "Public move accepted without a published schedule"
rescue DomainError => error
  raise unless error.status == 404
end
puts "Distro schedule contract passed."
