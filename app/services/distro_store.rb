class DistroStore
  include Validation

  UUID = /\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\z/
  TYPES = %w[food supplies].freeze
  ALLERGENS = ["Milk", "Eggs", "Fish", "Crustacean shellfish", "Tree nuts", "Peanuts", "Wheat", "Soy", "Sesame"].freeze

  def initialize(workspace, member, role, member_exists: nil, public_access: false, time_zone: "UTC")
    @workspace = workspace
    @member = member
    @organizer = role == "organizer"
    @member_exists = member_exists
    @public_access = public_access
    @time_zone = time_zone
  end

  def enabled? = @workspace.fetch("enabled").include?("distros")

  def view
    return [] unless enabled?

    distros.map { |entry| projection(entry) }
  end

  def public_view(id)
    projection(find(id))
  end

  def page_view(id, target: nil, calendar: false, now: Time.now)
    entry = find(id)
    schedule = schedule_for(entry)
    clock = schedule.local_time(now)
    result = projection(entry, detail: true).merge("today" => clock.to_date.iso8601)
    if calendar
      selected = target if target.is_a?(String) && /\A(?:20|21)\d{2}-(?:0[1-9]|1[0-2])\z/.match?(target)
      month = selected || (schedule.upcoming(now: now, limit: 1).first&.fetch("date") || clock.to_date.iso8601)[0, 7]
      first = Date.iso8601(month + "-01")
      return result.merge("month" => month, "meals" => schedule.between(first, first.next_month - 1))
    end

    meal = target.present? ? schedule.occurrence(target) : schedule.upcoming(now: now, limit: 1).first
    return result unless meal

    open = signup_open?(meal, clock)
    if result["canPublishSchedule"] && entry["public"]
      result["publicMeal"] = DistroSchedule.new(entry["public"]).occurrence(meal["id"])
    end
    result.merge("meal" => meal, "upcoming" => schedule.upcoming(now: now, limit: 3, after: meal),
      "openForSignups" => open, "canPostNeed" => open && !!@member,
      "mealNeeds" => meal_needs(entry, meal, open), "allergens" => ALLERGENS)
  end

  def change(input)
    require!(enabled?, 404, "Distros is unavailable.")
    unless @public_access
      case input["operation"]
      when "distro.save" then return save_plan(input)
      when "distro.schedule" then return schedule(input)
      when "distro.move" then return move_meal(input)
      when "distro.move-public" then return move_meal(input, published: true)
      when "distro.publish" then return publish_schedule(input)
      when "distro.unpublish" then return unpublish_schedule(input)
      end
    end

    entry = find(input["id"])
    case input["operation"]
    when "distro.collaborators" then collaborators(entry, input)
    when "distro.need" then add_need(entry, input)
    when "distro.stop-need" then stop_need(entry, input)
    when "distro.contribution" then save_contribution(entry, input)
    when "distro.cancel" then cancel_contribution(entry, input)
    else raise DomainError.new(400, "Unknown distro action.")
    end
  end

  private

  def distros = @workspace.fetch("distros", [])

  def find(id)
    entry = distros.find { |candidate| candidate["id"] == id } if enabled?
    require!(entry && (!@public_access || entry["public"]), 404, "Distro not found.")
    entry
  end

  def identifier(value, label)
    require!(value.is_a?(String) && UUID.match?(value), 400, "Invalid #{label}.")
    value
  end

  def creator!(entry)
    require!(!@public_access && @member == entry["creator"], 403, "Only the creator can manage this distro.")
  end

  def revision!(entry, input)
    require!(entry["revision"] == input["revision"], 409, "The distro changed. Reload before saving.")
  end

  def save_plan(input)
    id = identifier(input["id"], "distro ID")
    entry = distros.find { |candidate| candidate["id"] == id }
    slots = input["slots"]
    require!(slots.is_a?(Array) && (1..14).cover?(slots.length) && slots.uniq == slots, 400, "Choose one to fourteen distinct schedule slots.")
    slots.each { |slot| identifier(slot, "schedule slot") }
    if entry
      creator!(entry)
      revision!(entry, input)
    else
      entry = new_distro(id, input["revision"])
    end
    plan = validate_plan(input["plan"], slots)
    if entry.dig("plan", "slug") != plan["slug"]
      require!(distros.none? { |other| other.dig("plan", "slug") == plan["slug"] }, 409, "This distro link is already in use.")
    end
    public_plan = validate_plan(input["public"], slots) unless input["public"].nil?
    require!(@organizer || entry["public"] == public_plan, 403, "Only a circle organizer can change its public schedule.")
    entry.merge!("plan" => plan, "slots" => slots, "public" => public_plan, "revision" => entry["revision"] + 1)
    (@workspace["distros"] ||= []).push(entry) unless distros.include?(entry)
    { id: id }
  end

  def schedule(input)
    entry = if input["id"].nil?
      new_distro(SecureRandom.uuid, input["revision"])
    else
      editable_distro(input)
    end
    title = text(input["title"], 110, "Distro name", required: true)
    slots = schedule_slots(input["slots"])

    plan = if entry["plan"]
      DistroSchedule.new(entry["plan"]).reschedule(slots, booked_meal_ids(entry), now: Time.now.utc).merge("title" => title)
    else
      { "title" => title, "slug" => allocate_slug(title), "key" => SecureRandom.random_number(800_000_000) + 10_000,
        "zone" => @time_zone, "slots" => slots, "moves" => {} }
    end
    save_schedule(entry, plan)
  end

  def move_meal(input, published: false)
    entry = editable_distro(input)
    organizer_publication! if published
    plan = entry[published ? "public" : "plan"]
    require!(plan, 404, "Published schedule not found.")
    schedule = DistroSchedule.new(plan)
    meal = schedule.occurrence(input["meal"])
    require!(meal, 404, "Meal not found.")
    updated = schedule.move(meal, validate_appointment(input))
    published ? save_published_schedule(entry, updated) : save_schedule(entry, updated)
  end

  def publish_schedule(input)
    entry = editable_distro(input)
    organizer_publication!
    existing = entry["public"]
    private_plan = entry.fetch("plan")
    shared_slots = (private_plan.fetch("slots") + (existing&.fetch("slots") || [])).index_by { |slot| slot["id"] }
    title = text(input["title"], 110, "Public distro name", required: true)
    slots = schedule_slots(input["slots"], shared_slots: shared_slots)
    plan = if existing
      DistroSchedule.new(existing).reschedule(slots, booked_meal_ids(entry, public_only: true), now: Time.now.utc)
        .merge("title" => title)
    else
      private_plan.slice("key", "zone").merge("title" => title, "slug" => slug_from_title(title), "slots" => slots, "moves" => {})
    end
    save_published_schedule(entry, plan)
  end

  def save_published_schedule(entry, plan)
    validate_override_limit!(plan)
    entry.merge!("public" => plan, "revision" => entry["revision"] + 1)
    { id: entry.fetch("id"), slug: plan.fetch("slug") }
  end

  def unpublish_schedule(input)
    entry = editable_distro(input)
    organizer_publication!
    entry.merge!("public" => nil, "revision" => entry["revision"] + 1)
    { id: entry.fetch("id") }
  end

  def organizer_publication!
    require!(@organizer, 403, "Only a circle organizer can change its public schedule.")
  end

  def schedule_slots(rows, shared_slots: nil)
    require!(rows.is_a?(Array) && (1..14).cover?(rows.length) && rows.all? { |row| row.is_a?(Hash) },
      400, "Choose one to fourteen schedule slots.")
    slots = rows.map do |row|
      id = !shared_slots && row["id"].nil? ? SecureRandom.uuid : identifier(row["id"], "schedule slot")
      rule = row["rule"]
      require!(%w[weekly monthly once].include?(rule), 400, "Choose a recurrence.")
      if shared_slots
        require!(shared_slots.dig(id, "rule") == rule, 400, "Choose an existing schedule slot and keep its recurrence.")
      end
      validate_appointment(row).merge("id" => id, "rule" => rule)
    end
    require!(slots.pluck("id").uniq.size == slots.size, 400, "Choose distinct schedule slots.")
    slots
  end

  def booked_meal_ids(entry, public_only: false)
    items = entry["contributions"] + entry["needs"]
    items = items.select { |item| item["public"] } if public_only
    items.pluck("meal").compact
  end

  def editable_distro(input)
    entry = find(identifier(input["id"], "distro ID"))
    creator!(entry)
    revision!(entry, input)
    entry
  end

  def new_distro(id, revision)
    require!(@organizer, 403, "Only a circle organizer can create a distro.")
    require!(distros.size < 100 && revision == 0, 409, "This distro could not be created.")
    { "id" => id, "creator" => @member, "revision" => 0, "collaborators" => [], "needs" => [], "contributions" => [] }
  end

  def save_schedule(entry, plan)
    validate_override_limit!(plan)
    entry.merge!("plan" => plan, "slots" => plan["slots"].pluck("id"), "revision" => entry["revision"] + 1)
    (@workspace["distros"] ||= []).push(entry) unless distros.include?(entry)
    { id: entry.fetch("id"), slug: plan.fetch("slug") }
  end

  def validate_override_limit!(plan)
    require!(plan["moves"].size <= 100, 400, "Too many individual changes.")
  end

  def slug_from_title(title)
    base = title.unicode_normalize(:nfkd).downcase.gsub(/[^a-z0-9]+/, "-").delete_prefix("-").delete_suffix("-")
    base[0, 85].delete_suffix("-").presence || "community-meal"
  end

  def allocate_slug(title)
    base = slug_from_title(title)
    used = distros.filter_map { |entry| entry.dig("plan", "slug") }.to_set
    return base unless used.include?(base)

    suffix = 2
    suffix += 1 while used.include?("#{base}-#{suffix}")
    "#{base}-#{suffix}"
  end

  def collaborators(entry, input)
    creator!(entry)
    ids = input["members"]
    require!(ids.is_a?(Array) && ids.size <= 50 && ids.uniq == ids &&
      ids.all? { |id| id.is_a?(String) && id != @member && @member_exists.call(id) },
      400, "Choose members of this circle.")
    entry["collaborators"] = ids
    {}
  end

  def amount(value)
    return nil if value.nil?

    require!(value.is_a?(Integer) && (1..10_000).cover?(value), 400, "Enter a whole amount between 1 and 10,000.")
    value
  end

  def kind(value)
    require!(TYPES.include?(value), 400, "Choose food or supplies.")
    value
  end

  def schedule_for(entry)
    DistroSchedule.new(entry.fetch(@public_access ? "public" : "plan"))
  end

  def signup_open?(meal, local_time)
    meal["date"] + meal["time"] >= local_time.strftime("%F%H:%M")
  end

  def occurrence(schedule, input)
    meal = input["meal"]
    slot = identifier(input["slot"], "schedule slot")
    require!(meal.is_a?(String) && DistroSchedule::MEETING.match(meal)&.[](1) == slot, 400, "Invalid meal ID.")
    day = input["date"]
    scheduled = schedule.occurrence(meal)
    require!(date?(day) && scheduled && scheduled["slot"] == slot && scheduled["date"] == day, 404, "Meal not found.")
    scheduled
  end

  def add_need(entry, input)
    require!(@member, 401, "Sign in to post a need.")
    require!(entry["needs"].size < 1_000, 409, "This distro has reached its needs limit.")
    slots = input["slots"]
    schedule = schedule_for(entry)
    target = if slots.nil?
      meal = occurrence(schedule, input)
      { "meal" => meal["id"], "slot" => meal["slot"] }
    else
      schedule_slots = entry.fetch(@public_access ? "public" : "plan").fetch("slots").pluck("id")
      require!(slots.is_a?(Array) && !slots.empty? && slots.uniq == slots && (slots - schedule_slots).empty?,
        400, "Choose at least one schedule slot.")
      { "slots" => slots }
    end
    id = identifier(input["entry"], "need ID")
    require!(entry["needs"].none? { |need| need["id"] == id }, 409, "This need already exists.")
    start_on = schedule.local_time(Time.now).to_date.iso8601 if slots && input["startToday"] == true
    details = item_content(entry, input, food_details: false, need: true, start_on: start_on)
    entry["needs"] << target.merge(details).merge("id" => id, "author" => @member,
      "type" => kind(input["type"]), "amount" => amount(input["amount"]))
    entry["revision"] += 1
    {}
  end

  def stop_need(entry, input)
    need = entry["needs"].find { |candidate| candidate["id"] == input["entry"] && candidate["slots"] }
    require!(need && (!@public_access || need["public"]), 404, "Repeating need not found.")
    require!(can_stop_need?(entry, need), 403,
      "Only the poster or creator can stop this need.")
    need["stopped"] = true
    entry["revision"] += 1
    {}
  end

  def save_contribution(entry, input)
    schedule = schedule_for(entry)
    meal = occurrence(schedule, input)
    target = { "meal" => meal["id"], "slot" => meal["slot"] }
    id = identifier(input["entry"], "contribution ID")
    list = entry["contributions"]
    item = list.find { |candidate| candidate["id"] == id }
    if item
      owner!(item, input["token"])
      require!(!@public_access || !item["details"], 403, "Edit this contribution in the workspace.")
      require!(item.values_at("meal", "slot", "need") == [target["meal"], target["slot"], input["need"]],
        400, "This contribution belongs to its original meal and need.")
    else
      require!(signup_open?(meal, schedule.local_time(Time.now)), 409, "This meal is closed to new signups.")
      require!(list.size < 3_000, 409, "This distro has reached its contributions limit.")
    end
    quantity = amount(input["quantity"])
    type = kind(input["type"])
    need_id = input["need"]
    need = claim_need(entry, need_id, target, item) if need_id
    if need
      require!(item || need_in_date_range?(need, meal["date"]), 404, "This need is unavailable.")
      require!(need["type"] == type, 400, "Keep the need’s contribution type.")
      claims = list.select { |candidate| candidate != item && candidate["meal"] == target["meal"] && candidate["need"] == need_id }
      remaining = remaining_need(need, claims)
      if need["amount"]
        require!(quantity && quantity <= [remaining, item&.fetch("quantity", 0).to_i].max, 409,
          "Enter a quantity that fits the remaining need.")
      else
        require!(item || remaining.nil?, 409, "This need has already been claimed.")
      end
    end
    details = item_content(entry, input, food_details: type == "food")
    if need
      apply_need_details(details["details"], need["details"] || need["public"])
      apply_need_details(details["public"], need["public"])
    end
    token = Security.token unless item || @member
    updated = target.merge(details).merge("id" => id, "type" => type, "need" => need_id, "quantity" => quantity,
      "author" => item ? item["author"] : @member, "token" => token ? Security.digest(token) : item&.fetch("token"))
    item ? list[list.index(item)] = updated : list.push(updated)
    entry["revision"] += 1
    token ? { editToken: token } : {}
  end

  def claim_need(entry, id, target, item)
    need = entry["needs"].find { |candidate| candidate["id"] == id }
    require!(need && need_matches?(need, target["meal"], target["slot"]) &&
      (!need["stopped"] || item) && (!@public_access || need["public"]), 404, "This need is unavailable.")
    need
  end

  def need_matches?(need, meal, slot)
    (need["meal"] == meal && need["slot"] == slot) || need.fetch("slots", []).include?(slot)
  end

  def visible_need_details(need)
    @public_access ? need["public"] : need["details"] || need["public"]
  end

  def need_in_date_range?(need, day)
    dates = visible_need_details(need)
    dates && (!dates["starts"] || dates["starts"] <= day) && (!dates["ends"] || day <= dates["ends"])
  end

  def remaining_need(need, claims)
    return claims.empty? ? nil : 0 unless need["amount"]

    [0, need["amount"] - claims.sum { |claim| claim["quantity"].to_i }].max
  end

  def meal_needs(entry, meal, open)
    claims = entry["contributions"].select { |item| item["meal"] == meal["id"] }.group_by { |item| item["need"] }
    entry["needs"].filter_map do |need|
      next if need["stopped"] || !need_matches?(need, meal["id"], meal["slot"]) || !need_in_date_range?(need, meal["date"])

      remaining = remaining_need(need, claims.fetch(need["id"], []))
      project_item(need, %w[id type amount meal slot slots]).merge("remaining" => remaining,
        "canClaim" => open && remaining != 0, "canStop" => !!(need["slots"] && can_stop_need?(entry, need)))
    end
  end

  def can_stop_need?(entry, need)
    @member && (@member == need["author"] || @member == entry["creator"])
  end

  def owner!(item, token)
    require!(!@public_access || item["public"], 404, "Contribution not found.")
    guest = item["token"] && token.is_a?(String) && Security::TOKEN.match?(token) &&
      ActiveSupport::SecurityUtils.secure_compare(item["token"], Security.digest(token))
    require!(guest || (@member && item["author"] == @member), 404, "Contribution not found.")
  end

  def cancel_contribution(entry, input)
    item = entry["contributions"].find { |candidate| candidate["id"] == input["entry"] }
    require!(item, 404, "Contribution not found.")
    owner!(item, input["token"])
    require!(!@public_access || !item["details"], 403, "Cancel this contribution in the workspace.")
    entry["contributions"].delete(item)
    entry["revision"] += 1
    {}
  end

  def apply_need_details(details, need)
    return unless details && need

    details["name"] = need["name"]
    details["unit"] = need["unit"] unless need["unit"].empty?
  end

  def item_content(entry, input, food_details:, need: false, start_on: nil)
    result = {}
    unless @public_access
      result["details"] = item_details(input["details"], food_details: food_details, need: need, start_on: start_on)
    end
    if @public_access || !input["public"].nil?
      require!(entry["public"], 403, "This distro has no public page.")
      result["public"] = item_details(input["public"], food_details: food_details, need: need, start_on: start_on)
    end
    result
  end

  def item_details(data, food_details:, need:, start_on:)
    require!(data.is_a?(Hash), 400, "Enter item details.")
    payload = { "name" => text(data["name"], 120, "Item", required: true), "unit" => text(data["unit"], 40, "Unit") }
    if food_details
      allergens = data.fetch("allergens", [])
      require!(allergens.is_a?(Array) && allergens.uniq == allergens && (allergens - ALLERGENS).empty?,
        400, "Choose common allergens from the list.")
      payload.merge!("allergens" => allergens, "ingredients" => text(data["ingredients"], 1200, "Ingredients"),
        "other" => text(data["other"], 120, "Other allergen"))
    elsif need
      start_date = start_on || data["starts"]
      end_date = data["ends"]
      require!((start_date.nil? || date?(start_date)) && (end_date.nil? || date?(end_date)) &&
        (!end_date || !start_date || end_date >= start_date), 400, "Choose a valid date range.")
      payload.merge!("ends" => end_date, "starts" => start_date)
    end
    payload
  end

  def validate_plan(plan, slots)
    require!(plan.is_a?(Hash), 400, "Invalid schedule.")
    title = text(plan["title"], 110, "Distro name", required: true)
    slug = text(plan["slug"], 100, "Distro link", required: true)
    require!(slug.match?(/\A[a-z0-9]+(?:-[a-z0-9]+)*\z/), 400, "Invalid distro link.")
    key = plan["key"]
    require!(key.is_a?(Integer) && (10_000..900_000_000).cover?(key), 400, "Invalid schedule key.")
    zone = text(plan["zone"], 80, "Time zone", required: true)
    TZInfo::Timezone.get(zone)
    rows = plan["slots"]
    require!(rows.is_a?(Array) && rows.all? { |row| row.is_a?(Hash) } && rows.pluck("id") == slots,
      400, "Invalid schedule slots.")
    overrides = plan.fetch("moves", {})
    require!(overrides.is_a?(Hash) && overrides.size <= 100, 400, "Too many individual changes.")
    {
      "title" => title, "slug" => slug, "key" => key, "zone" => zone,
      "slots" => rows.map do |row|
        rule = row["rule"]
        require!(%w[weekly monthly once].include?(rule), 400, "Choose a recurrence.")
        validate_appointment(row).merge("id" => row["id"], "rule" => rule)
      end,
      "moves" => overrides.to_h do |id, row|
        require!(DistroSchedule::MEETING.match?(id), 400, "Invalid meal ID.")
        move = validate_appointment(row).merge("slot" => identifier(row["slot"], "schedule slot"))
        move["previous"] = validate_appointment(row["previous"]) if row["previous"]
        [id, move]
      end
    }
  rescue TZInfo::InvalidTimezoneIdentifier
    raise DomainError.new(400, "Invalid schedule time zone.")
  end

  def validate_appointment(row)
    require!(row.is_a?(Hash) && date?(row["date"]) && row["time"].is_a?(String) &&
      row["time"].match?(/\A(?:[01]\d|2[0-3]):[0-5]\d\z/), 400, "Choose a valid date and time.")
    { "date" => row["date"], "time" => row["time"], "place" => text(row["place"], 140, "Location", required: true) }
  end

  def projection(entry, detail: false)
    needs = entry["needs"].filter_map do |need|
      next if @public_access && !need["public"]

      project_item(need, %w[id type amount meal slot slots stopped])
    end
    contributions = entry["contributions"].filter_map do |item|
      next if @public_access && !item["public"]

      visible = project_item(item, %w[id type quantity meal slot need])
      visible["editInWorkspace"] = true if @public_access && visible["mine"] && item["details"]
      visible
    end
    fields = @public_access ? %w[id public revision] : %w[id slots plan public revision creator collaborators]
    result = entry.slice(*fields).merge("needs" => needs, "contributions" => contributions)
    unless @public_access
      result.merge!("canManage" => @member == entry["creator"],
        "canPublishSchedule" => @organizer && @member == entry["creator"])
      unless detail
        result["nextMeal"] = DistroSchedule.new(entry.fetch("plan")).upcoming(now: Time.now, limit: 1).first
      end
    end
    if @public_access && !detail
      public_ids = needs.map { |need| need["id"] }
      published, private_claims = entry["contributions"].select { |item| public_ids.include?(item["need"]) }
        .partition { |item| item["public"] }
      grouped = private_claims.group_by { |item| item.values_at("meal", "need") }
      result["claims"] = published.map { |item| item.slice("id", "meal", "quantity", "need") } +
        grouped.map do |(meal, need), claims|
          { "meal" => meal, "need" => need, "quantity" => claims.sum { |item| item["quantity"].to_i } }
        end
    end
    result
  end

  def project_item(item, fields)
    visible = item.slice(*fields, "public")
    visible["details"] = item["details"] || item["public"] unless @public_access
    visible.merge("mine" => !!(@member && item["author"] == @member))
  end
end
