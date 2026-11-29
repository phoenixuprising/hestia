class DistroStore
  include Validation

  UUID = /\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\z/
  MEETING = /\A([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.\d{1,9}\z/
  WEEK_EPOCH = Date.new(1970, 1, 4)
  TYPES = %w[food supplies].freeze
  ALLERGENS = ["Milk", "Eggs", "Fish", "Crustacean shellfish", "Tree nuts", "Peanuts", "Wheat", "Soy", "Sesame"].freeze

  def initialize(workspace, member, role, member_exists: nil, public_access: false)
    @workspace = workspace
    @member = member
    @organizer = role == "organizer"
    @member_exists = member_exists
    @public_access = public_access
  end

  def enabled? = @workspace.fetch("enabled").include?("distros")

  def view
    return [] unless enabled?

    distros.map { |entry| projection(entry) }
  end

  def public_view(id)
    projection(find(id))
  end

  def change(input)
    require!(enabled?, 404, "Distros is unavailable.")
    return save_plan(input) if input["operation"] == "distro.save" && !@public_access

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
      require!(@organizer, 403, "Only a circle organizer can create a distro.")
      require!(distros.size < 100 && input["revision"] == 0, 409, "This distro could not be created.")
      entry = { "id" => id, "creator" => @member, "revision" => 0, "collaborators" => [], "needs" => [], "contributions" => [] }
    end
    plan = validate_plan(input["plan"], slots)
    public_plan = validate_plan(input["public"], slots) unless input["public"].nil?
    require!(@organizer || entry["public"] == public_plan, 403, "Only a circle organizer can change its public schedule.")
    entry.merge!("plan" => plan, "slots" => slots, "public" => public_plan, "revision" => entry["revision"] + 1)
    (@workspace["distros"] ||= []).push(entry) unless distros.include?(entry)
    { id: id }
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

  def occurrence(entry, input)
    meal = input["meal"]
    slot = identifier(input["slot"], "schedule slot")
    require!(meal.is_a?(String) && MEETING.match(meal)&.[](1) == slot, 400, "Invalid meal ID.")
    day = input["date"]
    plan = entry.fetch(@public_access ? "public" : "plan")
    require!(date?(day) && scheduled_meal?(plan, meal, slot, day), 404, "Meal not found.")
    { "meal" => meal, "slot" => slot }
  end

  def scheduled_meal?(plan, meal, slot_id, day)
    move = plan["moves"][meal]
    return move["slot"] == slot_id && move["date"] == day if move

    slot = plan["slots"].find { |candidate| candidate["id"] == slot_id }
    return false unless slot && day >= slot["date"]

    date = Date.iso8601(day)
    first = Date.iso8601(slot["date"])
    cycle = case slot["rule"]
    when "weekly" then ((date - WEEK_EPOCH).to_i / 7) if date.wday == first.wday
    when "monthly"
      last = Date.new(date.year, date.month, -1).day
      date.year * 12 + date.month - 1 if date.day == [first.day, last].min
    when "once" then 0 if date == first
    end
    cycle && meal == "#{slot_id}.#{plan["key"] + cycle}"
  end

  def add_need(entry, input)
    require!(@member, 401, "Sign in to post a need.")
    require!(entry["needs"].size < 1_000, 409, "This distro has reached its needs limit.")
    slots = input["slots"]
    target = if slots.nil?
      occurrence(entry, input)
    else
      require!(slots.is_a?(Array) && !slots.empty? && slots.uniq == slots && (slots - entry["slots"]).empty?,
        400, "Choose at least one schedule slot.")
      { "slots" => slots }
    end
    id = identifier(input["entry"], "need ID")
    require!(entry["needs"].none? { |need| need["id"] == id }, 409, "This need already exists.")
    details = item_content(entry, input, food_details: false, need: true)
    entry["needs"] << target.merge(details).merge("id" => id, "author" => @member,
      "type" => kind(input["type"]), "amount" => amount(input["amount"]))
    entry["revision"] += 1
    {}
  end

  def stop_need(entry, input)
    need = entry["needs"].find { |candidate| candidate["id"] == input["entry"] && candidate["slots"] }
    require!(need && (!@public_access || need["public"]), 404, "Repeating need not found.")
    require!(@member && (@member == need["author"] || @member == entry["creator"]), 403,
      "Only the poster or creator can stop this need.")
    need["stopped"] = true
    entry["revision"] += 1
    {}
  end

  def save_contribution(entry, input)
    target = occurrence(entry, input)
    id = identifier(input["entry"], "contribution ID")
    list = entry["contributions"]
    item = list.find { |candidate| candidate["id"] == id }
    if item
      owner!(item, input["token"])
      require!(!@public_access || !item["details"], 403, "Edit this contribution in the workspace.")
      require!(item.values_at("meal", "slot", "need") == [target["meal"], target["slot"], input["need"]],
        400, "This contribution belongs to its original meal and need.")
    else
      require!(list.size < 3_000, 409, "This distro has reached its contributions limit.")
    end
    quantity = amount(input["quantity"])
    type = kind(input["type"])
    need_id = input["need"]
    need = claim_need(entry, need_id, target, item) if need_id
    if need
      unless item
        dates = @public_access ? need.fetch("public") : need["details"] || need.fetch("public")
        day = input["date"]
        require!((!dates["starts"] || dates["starts"] <= day) && (!dates["ends"] || day <= dates["ends"]),
          404, "This need is unavailable.")
      end
      require!(need["type"] == type, 400, "Keep the need’s contribution type.")
      if need["amount"]
        previous = list.select { |candidate| candidate != item && candidate["meal"] == target["meal"] && candidate["need"] == need_id }
        remaining = need["amount"] - previous.sum { |candidate| candidate["quantity"] || 0 }
        require!(quantity && quantity <= [remaining, item&.fetch("quantity", 0).to_i].max, 409,
          "Enter a quantity that fits the remaining need.")
      else
        require!(item || list.none? { |candidate| candidate["meal"] == target["meal"] && candidate["need"] == need_id },
          409, "This need has already been claimed.")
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
    available = need && (need["meal"] == target["meal"] && need["slot"] == target["slot"] ||
      need.fetch("slots", []).include?(target["slot"]))
    require!(available && (!need["stopped"] || item) && (!@public_access || need["public"]), 404, "This need is unavailable.")
    need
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

  def item_content(entry, input, food_details:, need: false)
    result = {}
    unless @public_access
      result["details"] = item_details(input["details"], food_details: food_details, need: need)
    end
    if @public_access || !input["public"].nil?
      require!(entry["public"], 403, "This distro has no public page.")
      result["public"] = item_details(input["public"], food_details: food_details, need: need)
    end
    result
  end

  def item_details(data, food_details:, need:)
    require!(data.is_a?(Hash), 400, "Enter item details.")
    payload = { "name" => text(data["name"], 120, "Item", required: true), "unit" => text(data["unit"], 40, "Unit") }
    if food_details
      allergens = data.fetch("allergens", [])
      require!(allergens.is_a?(Array) && allergens.uniq == allergens && (allergens - ALLERGENS).empty?,
        400, "Choose common allergens from the list.")
      payload.merge!("allergens" => allergens, "ingredients" => text(data["ingredients"], 1200, "Ingredients"),
        "other" => text(data["other"], 120, "Other allergen"))
    elsif need
      start_date, end_date = data.values_at("starts", "ends")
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
        require!(MEETING.match?(id), 400, "Invalid meal ID.")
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

  def projection(entry)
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
    if @public_access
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
