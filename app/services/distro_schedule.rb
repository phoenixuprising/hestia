class DistroSchedule
  WEEK_EPOCH = Date.new(1970, 1, 4)
  LAST_DATE = Date.new(2199, 12, 31)
  MEETING = /\A([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(\d{1,9})\z/
  APPOINTMENT_FIELDS = %w[date time place].freeze

  def initialize(plan)
    @plan = plan
    @slots = plan.fetch("slots").index_by { |slot| slot.fetch("id") }
    @moves = plan.fetch("moves")
  end

  def local_time(now)
    TZInfo::Timezone.get(@plan.fetch("zone")).utc_to_local(now.utc)
  end

  def occurrence(id)
    match = MEETING.match(id) if id.is_a?(String)
    return unless match

    slot_id, counter = match.captures
    if (move = @moves[id])
      return move.slice("slot", *APPOINTMENT_FIELDS, "previous").merge("id" => id) if move["slot"] == slot_id
      return
    end

    slot = @slots[slot_id]
    return unless slot

    meal = generate(slot, counter.to_i - @plan.fetch("key"))
    meal if meal && meal["id"] == id
  end

  def between(first, last)
    return [] if last < first

    date_range = first.iso8601..last.iso8601
    meals = moved_meals.select { |meal| date_range.cover?(meal["date"]) }
    @slots.each_value do |slot|
      start = [first, Date.iso8601(slot.fetch("date"))].max
      next if start > last

      (cycle_for(slot, start)..cycle_for(slot, last)).each do |cycle|
        meal = generate(slot, cycle)
        next unless meal && !@moves.key?(meal["id"]) && date_range.cover?(meal["date"])

        meals << meal
      end
    end
    sorted(meals)
  end

  def upcoming(now:, limit:, after: nil)
    local = local_time(now)
    current = local.strftime("%F%H:%M")
    selected = after&.values_at("date", "time")&.join
    first_day = Date.iso8601([current, selected].compact.max[0, 10])
    upcoming = ->(meal) do
      scheduled = meal["date"] + meal["time"]
      scheduled >= current && (!selected || scheduled > selected)
    end
    meals = moved_meals.select(&upcoming)
    @slots.each_value do |slot|
      start = [first_day, Date.iso8601(slot.fetch("date"))].max
      cycle = cycle_for(slot, start)
      count = 0
      while count < limit
        meal = generate(slot, cycle)
        if meal && !@moves.key?(meal["id"]) && upcoming.call(meal)
          meals << meal
          count += 1
        end
        break if slot["rule"] == "once" || cycle >= cycle_for(slot, LAST_DATE)

        cycle += 1
      end
    end
    sorted(meals).first(limit)
  end

  def reschedule(slots, booked_ids, now:)
    next_plan = @plan.merge("slots" => slots, "moves" => @moves.dup)
    revised = self.class.new(next_plan.merge("moves" => {}))
    current = local_time(now).strftime("%F%H:%M")
    booked_ids.uniq.each do |id|
      override = @moves[id]
      next if override && !override["adjusted"]

      before = occurrence(id)
      next unless before

      after = revised.occurrence(id)
      next if after && after.values_at(*APPOINTMENT_FIELDS) == before.values_at(*APPOINTMENT_FIELDS)

      if !after || before["date"] + before["time"] < current || after["date"] + after["time"] < current
        next_plan["moves"][id] = before.slice("slot", *APPOINTMENT_FIELDS, "previous")
      else
        next_plan["moves"][id] = after.slice("slot", *APPOINTMENT_FIELDS)
          .merge("previous" => before.slice(*APPOINTMENT_FIELDS), "adjusted" => true)
      end
    end
    next_plan
  end

  def move(meal, appointment)
    override = meal.slice("slot").merge(appointment, "previous" => meal.slice(*APPOINTMENT_FIELDS))
    @plan.merge("moves" => @moves.merge(meal.fetch("id") => override))
  end

  private

  def cycle_for(slot, day)
    case slot["rule"]
    when "weekly" then (day - WEEK_EPOCH).to_i.div(7)
    when "monthly" then day.year * 12 + day.month - 1
    else 0
    end
  end

  def generate(slot, cycle)
    first = Date.iso8601(slot.fetch("date"))
    return unless (cycle_for(slot, first)..cycle_for(slot, LAST_DATE)).cover?(cycle)

    date = case slot["rule"]
    when "weekly" then WEEK_EPOCH + cycle * 7 + first.wday
    when "monthly"
      year, index = cycle.divmod(12)
      month = index + 1
      Date.new(year, month, [first.day, Date.new(year, month, -1).day].min)
    else first
    end
    return unless (first..LAST_DATE).cover?(date)

    id = "#{slot.fetch("id")}.#{@plan.fetch("key") + cycle}"
    slot.slice("time", "place").merge("id" => id, "slot" => slot.fetch("id"), "date" => date.iso8601)
  end

  def moved_meals
    @moves.keys.filter_map { |id| occurrence(id) }
  end

  def sorted(meals)
    meals.sort_by { |meal| meal.values_at("date", "time", "id") }
  end
end
