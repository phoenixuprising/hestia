module SampleSeed
  NAME = "Northside Mutual Aid (Sample)"
  ZONE = "America/Denver"

  def self.call(handle)
    Database.write do |db|
      accounts = AccountStore.new(db)
      circles = CircleStore.new(db)
      owner = accounts.find(handle)
      raise ArgumentError, "No account with that username. Complete setup or join a circle first." if owner.nil? || owner.fetch("password").empty?

      id = "sample-#{owner.fetch('id')}"
      next false if db.get_first_value("SELECT 1 FROM circles WHERE id=?", [id])

      sample = JSON.parse(Rails.root.join("web/common/sample-data.json").read)
      members = { owner["id"] => "organizer" }
      identities = sample.fetch("members").to_h do |member|
        username = "sample-#{SecureRandom.hex(12)}"
        user_id = accounts.create(username, member.fetch("name"), "")
        members[user_id] = member["role"]
        [member["id"], user_id]
      end
      workspace = Workspace.empty.merge(sample.fetch("workspace"))
      workspace["enabled"] |= workspace.fetch("records").map { |record| record.fetch("plugin") }
      hydrate(workspace, identities, Time.now.utc)
      circles.insert(id, NAME, ZONE, workspace)
      members.each do |user_id, role|
        circles.add_member(id, user_id, role)
      end
      true
    end
  end

  def self.hydrate(workspace, identities, now)
    today = now.in_time_zone(ZONE).to_date
    workspace.fetch("records").each do |record|
      record["author"] = identities.fetch(record["author"])
      record["createdAt"] = now.iso8601(3)
      %w[date endDate].each do |key|
        data = record.fetch("data")
        data[key] = (today + data[key]).iso8601 if data.key?(key)
      end
    end
    workspace.fetch("loans").each_value do |loan|
      loan["id"] = SecureRandom.uuid
      loan["borrower"] = identities.fetch(loan.fetch("borrower"))
      loan["checkedOutAt"] = (now + Rational(loan.fetch("checkedOutAt"), 1_000)).iso8601(3)
    end
    workspace.fetch("commitments").each do |commitment|
      commitment["member"] = identities.fetch(commitment["member"])
      slot = commitment["slot"]
      commitment["slot"] = (today + slot).iso8601 if slot.is_a?(Integer)
    end
    workspace.fetch("messages").each do |message|
      message["author"] = identities.fetch(message["author"])
      message["createdAt"] = (now + Rational(message.fetch("createdAt"), 1_000)).iso8601(3)
    end
  end
end
