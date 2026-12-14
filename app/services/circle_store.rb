class CircleStore
  include Validation

  DAY_MS = 86_400_000

  def initialize(db)
    @db = db
  end

  def create(user_id, input)
    require!(input.is_a?(Hash) && (input.keys - %w[name timeZone]).empty?, 400, "Send circle details.")
    name, zone = circle(input)
    id = SecureRandom.uuid
    insert(id, name, zone, Workspace.empty)
    add_member(id, user_id, "organizer")
    id
  end

  def insert(id, name, zone, workspace)
    @db.execute("INSERT INTO circles (id,name,time_zone,workspace) VALUES (?,?,?,?)",
      [id, StorageEncryption.encrypt(name, "circles", id, "name"), StorageEncryption.encrypt(zone, "circles", id, "time_zone"),
        StorageEncryption.encrypt(JSON.generate(workspace), "circles", id, "workspace")])
  end

  def add_member(circle_id, user_id, role)
    raise ArgumentError, "Unknown membership role." unless %w[organizer member].include?(role)

    @db.execute("INSERT INTO members (circle_id,user_id,role) VALUES (?,?,?)",
      [circle_id, user_id, StorageEncryption.encrypt(role, "members", circle_id, user_id)])
  end

  def load_workspace(id)
    raw = @db.get_first_value("SELECT workspace FROM circles WHERE id=?", [id])
    JSON.parse(StorageEncryption.decrypt(raw, "circles", id, "workspace")) if raw
  end

  def save_workspace(id, workspace)
    @db.execute("UPDATE circles SET workspace=? WHERE id=?",
      [StorageEncryption.encrypt(JSON.generate(workspace), "circles", id, "workspace"), id])
  end

  def membership(id, user_id)
    row = @db.get_first_row(<<~SQL, [user_id, id])
      SELECT circles.*, members.role FROM circles
      JOIN members ON members.circle_id=circles.id AND members.user_id=?
      WHERE circles.id=?
    SQL
    require!(row, 404, "Circle not found.")
    %w[name time_zone workspace].each { |field| row[field] = StorageEncryption.decrypt(row.fetch(field), "circles", id, field) }
    row["role"] = StorageEncryption.decrypt(row.fetch("role"), "members", id, user_id)
    row
  end

  def view(row, user_id, data = JSON.parse(row.fetch("workspace")), now: Time.now.utc)
    id, name, zone, role = row.values_at("id", "name", "time_zone", "role")
    members = @db.execute(<<~SQL, [id])
      SELECT users.id, users.name, members.role FROM members
      JOIN users ON members.user_id=users.id WHERE members.circle_id=?
    SQL
    members.each do |member|
      member_id = member.fetch("id")
      member["name"] = StorageEncryption.decrypt(member.fetch("name"), "users", member_id, "name")
      member["role"] = StorageEncryption.decrypt(member.fetch("role"), "members", id, member_id)
    end
    members.sort_by! { |member| [member.fetch("role") == "organizer" ? 0 : 1, member.fetch("name")] }
    can_manage = role == "organizer"
    invites = can_manage ? @db.execute(<<~SQL, [id, Security.now]) : []
      SELECT id, role, expires_at AS "expiresAt" FROM invites
      WHERE circle_id=? AND expires_at>? ORDER BY expires_at DESC
    SQL
    invites.each { |invite| invite["role"] = StorageEncryption.decrypt(invite.fetch("role"), "invites", id, invite.fetch("id")) }
    timezone = TZInfo::Timezone.get(zone)
    local_time = timezone.utc_to_local(now)
    today = local_time.to_date
    tomorrow = today.next_day
    midnight = Time.utc(tomorrow.year, tomorrow.month, tomorrow.day) - local_time.utc_offset
    # Refresh at an earlier offset change so the next midnight uses the new offset.
    transition = timezone.transitions_up_to(midnight, now).find { |change| change.at.to_time > now }
    refresh_at = transition ? transition.at.to_time : midnight
    refresh_in = ((refresh_at - now) * 1_000).ceil
    workspace_view = Workspace.new(data, user_id, role, today: today.iso8601).view(member_ids: members.pluck("id").to_set)
    members = members.map { |member| member.merge("canRemove" => can_manage && member["id"] != user_id) }
    circle = { id: id, name: name, timeZone: zone, availabilityDate: today.iso8601, availabilityRefreshIn: refresh_in,
      role: role, canManage: can_manage, **workspace_view, members: members, invites: invites }
    distros = DistroStore.new(data, user_id, role)
    circle[:distros] = distros.view if distros.enabled?
    circle[:publications] = PublicationStore.new(@db).for_circle(id) if can_manage
    circle.merge!(CalendarFeedStore.new(@db, id).projection(organizer: can_manage, time_zone: zone))
    circle
  end

  def change(row, user_id, input)
    data = JSON.parse(row.fetch("workspace"))
    result = if input["operation"].is_a?(String) && input["operation"].start_with?("distro.")
      member_exists = ->(id) { @db.get_first_value("SELECT 1 FROM members WHERE circle_id=? AND user_id=?", [row["id"], id]) }
      DistroStore.new(data, user_id, row["role"], member_exists: member_exists, time_zone: row.fetch("time_zone")).change(input)
    else
      change_workspace(row, user_id, data, input)
    end
    save_workspace(row.fetch("id"), data)
    result.merge(circle: view(row, user_id, data))
  end

  private def change_workspace(row, user_id, data, input)
    lender_active = ->(lender_id) { @db.get_first_value("SELECT 1 FROM members WHERE circle_id=? AND user_id=?", [row["id"], lender_id]) }
    today = TZInfo::Timezone.get(row.fetch("time_zone")).utc_to_local(Time.now.utc).to_date.iso8601
    workspace = Workspace.new(data, user_id, row["role"], today: today, lender_active: lender_active)
    result = workspace.change(input)
    case input["operation"]
    when "record.remove"
      PublicationStore.new(@db).unpublish(row["id"], input["id"])
    when "plugin.set"
      PublicationStore.new(@db).unpublish_utility(row["id"], input["plugin"]) unless input["enabled"]
    end
    result
  end

  def publish(row, user_id, record_id, input)
    circle = view(row, user_id)
    record = circle.fetch(:records).find { |item| item["id"] == record_id }
    require!(record, 404, "Activity not found.")
    publications = PublicationStore.new(@db)
    publications.publish(row["id"], record_id, record["plugin"], input)
    circle.merge(publications: publications.for_circle(row["id"]))
  end

  def unpublish(row, user_id, record_id)
    PublicationStore.new(@db).unpublish(row["id"], record_id)
    view(row, user_id)
  end

  def settings(row, input)
    require!((input.keys - %w[name timeZone]).empty?, 400, "Send circle details.")
    name, zone = circle(input)
    id = row.fetch("id")
    @db.execute("UPDATE circles SET name=?,time_zone=? WHERE id=?",
      [StorageEncryption.encrypt(name, "circles", id, "name"), StorageEncryption.encrypt(zone, "circles", id, "time_zone"), id])
    row.merge("name" => name, "time_zone" => zone)
  end

  def new_invite(id, input)
    require!(input.keys == ["role"], 400, "Choose an invitation role.")
    role = input["role"]
    require!(%w[member organizer].include?(role), 400, "Choose an invitation role.")
    now = Security.now
    @db.execute("DELETE FROM invites WHERE expires_at<=?", [now])
    require!(@db.get_first_value("SELECT count(*) FROM invites WHERE circle_id=?", [id]) < 25,
      409, "Revoke an outstanding invitation to create another one.")
    code = Security.token
    expires_at = now + 3 * DAY_MS
    invite_id = SecureRandom.uuid
    @db.execute("INSERT INTO invites (id,token,circle_id,role,expires_at) VALUES (?,?,?,?,?)",
      [invite_id, Security.digest(code), id, StorageEncryption.encrypt(role, "invites", id, invite_id), expires_at])
    { code: code, expiresAt: expires_at }
  end

  def valid_invite(code)
    token = text(code, 80, "Invite code", required: true)
    require!(Security::TOKEN.match?(token), 400, "Enter a valid invitation code.")
    invite = @db.get_first_row("SELECT * FROM invites WHERE token=? AND expires_at>?",
      [Security.digest(token), Security.now])
    require!(invite, 400, "This invitation has expired or was already used.")
    invite["role"] = StorageEncryption.decrypt(invite.fetch("role"), "invites", invite.fetch("circle_id"), invite.fetch("id"))
    invite
  end

  def use_invite(invite, user_id)
    id = invite.fetch("circle_id")
    require!(!@db.get_first_value("SELECT 1 FROM members WHERE circle_id=? AND user_id=?", [id, user_id]),
      409, "You already belong to this circle.")
    add_member(id, user_id, invite.fetch("role"))
    @db.execute("DELETE FROM invites WHERE id=?", [invite["id"]])
    id
  end

  def revoke_invite(id, key)
    @db.execute("DELETE FROM invites WHERE circle_id=? AND id=?", [id, key])
  end

  def remove_member(row, user_id, key)
    id = row.fetch("id")
    require!(key != user_id, 400, "An organizer cannot remove their own membership.")
    @db.execute("DELETE FROM members WHERE circle_id=? AND user_id=?", [id, key])
    require!(@db.changes == 1, 404, "Member not found.")
    @db.execute("DELETE FROM invites WHERE circle_id=?", [id])
    data = JSON.parse(row.fetch("workspace"))
    data.fetch("commitments").reject! { |item| item["member"] == key }
    save_workspace(id, data)
    row.merge("workspace" => JSON.generate(data))
  end
end
