class Workspace
  include Validation

  def self.empty
    { "enabled" => PluginCatalog.all.select { |plugin| plugin["defaultEnabled"] }.pluck("id"),
      "records" => [], "commitments" => [], "messages" => [], "loans" => {} }
  end

  def initialize(data, member_id, role, today:, lender_active: nil)
    @data = data
    @member_id = member_id
    @organizer = role == "organizer"
    @today = today
    @lender_active = lender_active
  end

  def view(member_ids:)
    enabled = @data.fetch("enabled")
    claims = commitments.group_by { |item| item["record"] }
    {
      plugins: PluginCatalog.all.map { |plugin| plugin.merge("enabled" => enabled.include?(plugin["id"])) },
      records: records.filter_map do |record|
        plugin = PluginCatalog.find(record["plugin"])
        if plugin && enabled.include?(record["plugin"])
          progress = summary(record, plugin, claims.fetch(record["id"], []))
          record.merge("progress" => progress,
            "availability" => availability(record, plugin, progress, member_ids),
            "canEdit" => can_manage?(record, plugin),
            "canRemove" => can_manage?(record, plugin) && removable?(record, plugin),
            "canPublish" => @organizer && PublicationStore.publishable?(plugin))
        end
      end,
      messages: messages.filter_map do |item|
        item.merge("canRemove" => can_coordinate?(item)) if enabled.include?(item["plugin"]) && PluginCatalog.find(item["plugin"])
      end
    }
  end

  def change(input)
    case input["operation"]
    when "record.save" then save_record(input)
    when "record.remove" then remove_record(input)
    when "commitment.set" then set_commitment(input)
    when "loan.checkout", "loan.return" then change_loan(input)
    when "message.send" then send_message(input)
    when "message.remove" then remove_message(input)
    when "plugin.set" then set_plugin(input)
    else raise DomainError.new(400, "Unknown workspace action.")
    end || {}
  end

  private

  def records = @data.fetch("records")
  def commitments = @data.fetch("commitments")
  def messages = @data.fetch("messages")
  def timestamp = Time.now.utc.iso8601(3)
  def can_coordinate?(item) = @organizer || item["author"] == @member_id
  def item_sharing = ItemSharing.new(@data, @member_id, lender_active: @lender_active)
  def can_manage?(record, plugin)
    plugin["workflow"] == "lending" ? record["author"] == @member_id : can_coordinate?(record)
  end

  def active_plugin(id)
    plugin = PluginCatalog.find(id) if @data.fetch("enabled").include?(id)
    require!(plugin, 404, "This utility is unavailable.")
    plugin
  end

  def find_record(id)
    record = records.find { |candidate| candidate["id"] == id }
    require!(record, 404, "Activity not found.")
    [record, active_plugin(record["plugin"])]
  end

  def summary(record, plugin, claims)
    return item_sharing.summary(record) if plugin["workflow"] == "lending"

    own = claims.select { |item| item["member"] == @member_id }
    fields = record.fetch("data")
    result = { count: claims.size, mine: own.size }
    case plugin["workflow"]
    when "slots"
      days = activity_slots(fields)
      by_day = claims.index_by { |item| item["slot"] }
      result[:total] = days.size
      result[:slots] = days.map do |date|
        assignee = by_day[date]&.fetch("member")
        slot = { date: date, filled: !assignee.nil?, mine: assignee == @member_id }
        slot[:assignee] = assignee if assignee && can_coordinate?(record)
        slot
      end
    when "pledge"
      result.merge!(total: fields["goal"] || 0, amount: claims.sum { |item| item.fetch("amount") },
        mine: own.first&.fetch("amount") || 0)
    else
      result[:total] = fields["capacity"] || 0
      result[:participants] = claims.pluck("member") if can_coordinate?(record) && plugin["workflow"] == "signup"
    end
    result
  end

  def upcoming?(date) = date.blank? || date >= @today

  def availability(record, plugin, progress, member_ids)
    upcoming = upcoming?(record["data"]["date"])
    case plugin["workflow"]
    when "slots"
      open_dates = progress.fetch(:slots).filter_map { |slot| slot[:date] if !slot[:filled] && upcoming?(slot[:date]) }
      { needsHelp: open_dates.any?, remaining: open_dates.size, openDates: open_dates }
    when "signup"
      remaining = progress[:total] - progress[:count]
      open = upcoming && remaining.positive?
      { needsHelp: open, remaining: remaining, closed: !upcoming, canSignUp: open && progress[:mine].zero? }
    when "pledge"
      goal_reached = progress[:amount] >= progress[:total]
      { needsHelp: upcoming && !goal_reached, goalReached: goal_reached }
    when "lending"
      lender_active = member_ids.include?(record["author"])
      available = lender_active && !progress[:loan]
      { needsHelp: available, lenderActive: lender_active,
        canBorrow: available && !item_sharing.lender?(record), canReturn: item_sharing.can_return?(record, progress[:loan]) }
    else
      { needsHelp: false }
    end
  end

  def removable?(record, plugin)
    plugin["workflow"] != "lending" || !item_sharing.loan(record)
  end

  def save_record(input)
    require!((input.keys - %w[operation id plugin title description related data]).empty?, 400, "Unexpected activity fields.")
    plugin = active_plugin(input["plugin"])
    require!(plugin["workflow"] != "chat", 400, "Use the conversation to send a message.")
    require!(plugin["workflow"] != "distro", 400, "Use the distro form.")
    existing = find_record(input["id"]).first if input.key?("id")
    if existing
      require!(existing["plugin"] == plugin["id"], 400, "An activity belongs to its original utility.")
      require!(can_manage?(existing, plugin), 403,
        plugin["workflow"] == "lending" ? "Only the lender can edit this listing." : "Only the author or an organizer can edit this activity.")
    else
      require!(records.size < 1_500, 409, "The circle has reached its activity limit. Remove an older activity to make space.")
    end
    fields = input["data"]
    require!(fields.is_a?(Hash), 400, "Activity fields are required.")
    require!((fields.keys - plugin.fetch("fields").pluck("id")).empty?, 400, "Unexpected activity data fields.")
    data = plugin.fetch("fields").to_h { |field| [field["id"], field_value(fields, field)] }
    claims = existing ? commitments.select { |item| item["record"] == existing["id"] } : []
    validate_capacity!(plugin["workflow"], data, claims)
    related = text(input["related"], 60, "Related activity")
    if related.present? && related != existing&.fetch("related", "")
      require!(related != existing&.fetch("id"), 400, "Choose a different activity to link.")
      find_record(related)
    end
    item = {
      "id" => existing&.fetch("id") || SecureRandom.uuid, "plugin" => plugin["id"],
      "title" => text(input["title"], 110, "#{plugin['singular']} title", required: true),
      "description" => text(input["description"], 4_000, "Details"), "data" => data, "related" => related,
      "author" => existing&.fetch("author") || @member_id, "createdAt" => existing&.fetch("createdAt") || timestamp
    }
    existing ? records[records.index(existing)] = item : records.push(item)
    { id: item["id"] }
  end

  def field_value(fields, field)
    type, label, id = field.values_at("type", "label", "id")
    limit = { "textarea" => 3_000, "url" => 500 }.fetch(type, 240)
    require!(!fields.key?(id) || !fields[id].nil?, 400, "Invalid #{label}.")
    value = text(fields[id], limit, label, required: field["required"])
    return value if value.empty?

    case type
    when "date"
      require!(date?(value), 400, "#{label} needs a valid date.")
    when "time"
      require!(/\A([01]\d|2[0-3]):[0-5]\d\z/.match?(value), 400, "#{label} needs a valid time.")
    when "number"
      require!(/\A\d{1,4}\z/.match?(value) && (1..1_000).cover?(value.to_i),
        400, "#{label} must be between 1 and 1,000.")
      return value.to_i
    when "money"
      return money(value, label)
    when "url"
      message = "#{label} must be an HTTP or HTTPS link without embedded credentials."
      begin
        url = URI.parse(value)
        require!(url.is_a?(URI::HTTP) && url.host.present? && !url.userinfo, 400, message)
        url.path = "/" if url.path.empty?
        return url.normalize.to_s
      rescue URI::InvalidURIError
        raise DomainError.new(400, message)
      end
    when "choice"
      require!(field.fetch("options").include?(value), 400, "Choose a listed option for #{label}.")
    end
    value
  end

  def validate_capacity!(workflow, data, claims)
    case workflow
    when "slots"
      days = activity_slots(data)
      require!(!days.empty?, 400, "Choose a delivery period of 1 to 45 days.")
      require!(claims.all? { |item| days.include?(item["slot"]) }, 409,
        "Keep the dates with existing signups in the meal train.")
    when "signup"
      require!(data.fetch("capacity") >= claims.size, 409, "Capacity cannot be lower than the number of signups.")
    end
  end

  def activity_slots(data)
    slots(data["date"], data["endDate"])
  end

  def remove_record(input)
    record, plugin = find_record(input["id"])
    require!(can_manage?(record, plugin), 403,
      plugin["workflow"] == "lending" ? "Only the lender can remove this listing." : "Only the author or an organizer can remove this activity.")
    require!(removable?(record, plugin), 409,
      "Mark the item returned before removing its listing.")
    id = record["id"]
    records.delete(record)
    commitments.reject! { |item| item["record"] == id }
    records.each { |item| item["related"] = "" if item["related"] == id }
    nil
  end

  def change_loan(input)
    record, plugin = find_record(input["id"])
    require!(plugin["workflow"] == "lending", 400, "Choose an item-sharing listing.")
    input["operation"] == "loan.checkout" ? item_sharing.checkout(record, input) : item_sharing.return_item(record, input)
  end

  def set_commitment(input)
    record, plugin = find_record(input["id"])
    workflow = plugin["workflow"]
    require!(%w[slots signup pledge].include?(workflow), 400, "This activity does not take signups or pledges.")
    require!(boolean?(input["active"]), 400, "Choose a signup action.")
    slot = workflow == "slots" ? input["slot"] : ""
    data = record.fetch("data")
    if workflow == "slots"
      require!(activity_slots(data).include?(slot), 400, "Choose a delivery date.")
    end
    matching = commitments.select { |item| item["record"] == record["id"] && item["slot"] == slot }
    existing = matching.find { |item| item["member"] == @member_id }
    unless input["active"]
      commitments.delete(existing)
      return
    end
    if workflow == "slots"
      require!(existing || upcoming?(slot), 409, "Signups for this date are closed.")
      require!(existing || matching.empty?, 409, "Another member already took this meal slot.")
    elsif workflow == "signup"
      require!(existing || upcoming?(data["date"]), 409, "Signups for this date are closed.")
      require!(existing || matching.size < data["capacity"], 409, "All the spots have been claimed.")
    end
    amount = workflow == "pledge" ? money(input["amount"], "Pledge") : 1
    if existing
      existing["amount"] = amount
    else
      require!(commitments.size < 20_000, 409, "The circle has reached its signup limit.")
      commitments.push("record" => record["id"], "slot" => slot, "member" => @member_id,
        "amount" => amount, "createdAt" => timestamp)
    end
    nil
  end

  def send_message(input)
    plugin = active_plugin(input["plugin"])
    require!(plugin["workflow"] == "chat", 400, "Choose a conversation.")
    require!(messages.size < 4_000, 409, "The circle has reached its message limit. Remove older messages to make space.")
    require!(input.keys.sort == %w[body operation plugin], 400, "Send a message body.")
    id = SecureRandom.uuid
    body = text(input["body"], 2_000, "Message", required: true)
    messages.push("id" => id, "plugin" => plugin["id"], "author" => @member_id,
      "body" => body, "createdAt" => timestamp)
    { id: id }
  end

  def remove_message(input)
    message = messages.find { |item| item["id"] == input["id"] }
    require!(message, 404, "Message not found.")
    active_plugin(message["plugin"])
    require!(can_coordinate?(message), 403, "Only the author or an organizer can remove a message.")
    messages.delete(message)
    nil
  end

  def set_plugin(input)
    require!(@organizer, 403, "Only organizers can change installed utilities.")
    id = input["plugin"]
    require!(PluginCatalog.find(id) && boolean?(input["enabled"]), 400, "Choose an installed utility.")
    enabled = @data.fetch("enabled")
    input["enabled"] ? enabled.replace(enabled | [id]) : enabled.delete(id)
    nil
  end
end
