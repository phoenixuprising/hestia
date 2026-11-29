class CircleStore
  include Validation

  DAY_MS = 86_400_000

  def initialize(db)
    @db = db
  end

  def initialize_activity_key(row, user_id, wrapped)
    CircleKeys.new(@db, row.fetch("id")).initialize_for(user_id, wrapped)
    view(row, user_id)
  end

  def create(user_id, input)
    require!(input.is_a?(Hash) && input.keys.sort == %w[id key memberProfile settings], 400, "Send encrypted circle details.")
    id = text(input["id"], 36, "Circle ID", required: true)
    require!(/\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\z/.match?(id), 400, "Invalid circle ID.")
    require!(!@db.get_first_value("SELECT 1 FROM circles WHERE id=?", [id]), 409, "This circle already exists.")
    require!(AccountEncryption.new(@db).for_account(user_id), 409, "Set up account encryption to create a circle.")
    @db.execute("INSERT INTO circles (id,name,time_zone,workspace) VALUES (?,?,?,?)",
      [id, "Encrypted circle", "UTC", JSON.generate(Workspace.empty)])
    @db.execute("INSERT INTO members (circle_id,user_id,role) VALUES (?,?,'organizer')", [id, user_id])
    keys = CircleKeys.new(@db, id)
    keys.initialize_for(user_id, input["key"])
    save_settings(id, keys.validate_content(input["settings"], max_bytes: 512))
    ProfileStore.new(@db).save_member(id, user_id, input["memberProfile"])
    id
  end

  def membership(id, user_id)
    row = @db.get_first_row(<<~SQL, [user_id, id])
      SELECT circles.*, members.role FROM circles
      JOIN members ON members.circle_id=circles.id AND members.user_id=?
      WHERE circles.id=?
    SQL
    require!(row, 404, "Circle not found.")
    row
  end

  def view(row, user_id, workspace = nil)
    id, name, zone, role = row.values_at("id", "name", "time_zone", "role")
    workspace ||= Workspace.new(JSON.parse(row.fetch("workspace")), user_id, role)
    members = @db.execute(<<~SQL, [id])
      SELECT users.id, users.name, members.role, member_profiles.content AS "encryptedProfile" FROM members
      JOIN users ON members.user_id=users.id
      LEFT JOIN member_profiles ON member_profiles.circle_id=members.circle_id AND member_profiles.user_id=members.user_id
      WHERE members.circle_id=?
      ORDER BY members.role DESC, users.name
    SQL
    members.each do |member|
      raw = member["encryptedProfile"]
      member["encryptedProfile"] = JSON.parse(raw) if raw
    end
    invites = role == "organizer" ? @db.execute(<<~SQL, [id, Security.now]) : []
      SELECT id, role, expires_at AS "expiresAt" FROM invites
      WHERE circle_id=? AND expires_at>? ORDER BY expires_at DESC
    SQL
    circle = { id: id, name: name, timeZone: zone, role: role, **workspace.view, members: members, invites: invites,
      recipientKeys: AccountEncryption.new(@db).for_circle(id) }
    keys = CircleKeys.new(@db, id)
    circle[:activityKeys] = keys.view(user_id)
    circle[:activityEpoch] = keys.current
    circle[:encryptedSettings] = encrypted_settings(id)
    circle[:distros] = DistroStore.new(JSON.parse(row.fetch("workspace")), user_id, role).view if circle[:plugins].any? { |plan| plan["id"] == "distros" && plan["enabled"] }
    circle[:publications] = PublicationStore.new(@db).for_circle(id) if role == "organizer"
    circle
  end

  def change(row, user_id, input)
    data = JSON.parse(row.fetch("workspace"))
    if input["operation"].is_a?(String) && input["operation"].start_with?("distro.")
      store = DistroStore.new(data, user_id, row["role"], keys: CircleKeys.new(@db, row["id"]),
        member_exists: ->(id) { @db.get_first_value("SELECT 1 FROM members WHERE circle_id=? AND user_id=?", [row["id"], id]) })
      result = store.change(input)
      updated = JSON.generate(data)
      @db.execute("UPDATE circles SET workspace=? WHERE id=?", [updated, row["id"]])
      return result.merge(circle: view(row.merge("workspace" => updated), user_id))
    end
    recipients = AccountEncryption.new(@db).for_circle(row["id"]) if input["operation"] == "message.send"
    activity_keys = CircleKeys.new(@db, row["id"]) if input["operation"] == "record.save"
    lender_active = ->(lender_id) { @db.get_first_value("SELECT 1 FROM members WHERE circle_id=? AND user_id=?", [row["id"], lender_id]) }
    workspace = Workspace.new(data, user_id, row["role"], recipients: recipients, activity_keys: activity_keys, lender_active: lender_active)
    result = workspace.change(input)
    case input["operation"]
    when "record.remove"
      PublicationStore.new(@db).unpublish(row["id"], input["id"])
    when "plugin.set"
      PublicationStore.new(@db).unpublish_utility(row["id"], input["plugin"]) unless input["enabled"]
    end
    @db.execute("UPDATE circles SET workspace=? WHERE id=?", [JSON.generate(data), row["id"]])
    result.merge(circle: view(row.merge("workspace" => JSON.generate(data)), user_id, workspace))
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
    id = row.fetch("id")
    require!(input.keys == ["settings"], 400, "Send encrypted circle details.")
    encrypted = CircleKeys.new(@db, id).validate_content(input["settings"], max_bytes: 512)
    save_settings(id, encrypted)
    @db.execute("UPDATE circles SET name='Encrypted circle',time_zone='UTC' WHERE id=?", [id])
    row.merge("name" => "Encrypted circle", "time_zone" => "UTC")
  end

  def encrypted_settings(id)
    value = @db.get_first_value("SELECT content FROM circle_settings WHERE circle_id=?", [id])
    JSON.parse(value) if value
  end

  def save_settings(id, encrypted)
    @db.execute(<<~SQL, [id, JSON.generate(encrypted)])
      INSERT INTO circle_settings VALUES (?,?) ON CONFLICT(circle_id) DO UPDATE SET content=excluded.content
    SQL
  end

  def new_invite(id, input)
    role, packet, epochs = input.values_at("role", "packet", "epochs")
    require!(%w[member organizer].include?(role), 400, "Choose an invitation role.")
    keys = CircleKeys.new(@db, id)
    require!(keys.current && epochs == keys.epochs, 409, "Refresh the circle before creating its invitation.")
    require!(packet.is_a?(Hash) && packet.keys.sort == %w[ciphertext nonce] &&
      MessageEnvelope.encoded_bytes?(packet["nonce"], 12..12) &&
      MessageEnvelope.encoded_bytes?(packet["ciphertext"], 17..180_000), 400, "Invalid invitation key packet.")
    now = Security.now
    @db.execute("DELETE FROM invites WHERE expires_at<=?", [now])
    require!(@db.get_first_value("SELECT count(*) FROM invites WHERE circle_id=?", [id]) < 25,
      409, "Revoke an outstanding invitation to create another one.")
    code = Security.token
    expires_at = now + 3 * DAY_MS
    invite_id = SecureRandom.uuid
    @db.execute("INSERT INTO invites (id,token,circle_id,role,expires_at) VALUES (?,?,?,?,?)",
      [invite_id, Security.digest(code), id, role, expires_at])
    @db.execute("INSERT INTO invite_key_packets VALUES (?,?)", [invite_id, JSON.generate(packet)])
    { code: code, expiresAt: expires_at }
  end

  def valid_invite(code)
    token = text(code, 80, "Invite code", required: true)
    require!(Security::TOKEN.match?(token), 400, "Enter a valid invitation code.")
    invite = @db.get_first_row("SELECT * FROM invites WHERE token=? AND expires_at>?",
      [Security.digest(token), Security.now])
    require!(invite, 400, "This invitation has expired or was already used.")
    invite
  end

  def invite_keys(code)
    invite = valid_invite(code)
    id = invite.fetch("circle_id")
    packet = @db.get_first_value("SELECT packet FROM invite_key_packets WHERE invite_id=?", [invite.fetch("id")])
    require!(packet, 400, "Ask the organizer for a new invitation.")
    { circleId: id, epochs: CircleKeys.new(@db, id).epochs, packet: JSON.parse(packet) }
  end

  def use_invite(invite, user_id, input)
    id = invite.fetch("circle_id")
    require!(!@db.get_first_value("SELECT 1 FROM members WHERE circle_id=? AND user_id=?", [id, user_id]),
      409, "You already belong to this circle.")
    @db.execute("INSERT INTO members (circle_id,user_id,role) VALUES (?,?,?)", [id, user_id, invite["role"]])
    require!(AccountEncryption.new(@db).for_account(user_id), 409, "Set up account encryption to join.")
    CircleKeys.new(@db, id).grant(user_id, input["activityKeys"])
    ProfileStore.new(@db).save_member(id, user_id, input["memberProfile"])
    @db.execute("DELETE FROM invites WHERE id=?", [invite["id"]])
    id
  end

  def revoke_invite(id, key)
    @db.execute("DELETE FROM invites WHERE circle_id=? AND id=?", [id, key])
  end

  def remove_member(row, user_id, key, rotation)
    id = row.fetch("id")
    require!(key != user_id, 400, "An organizer cannot remove their own membership.")
    @db.execute("DELETE FROM members WHERE circle_id=? AND user_id=?", [id, key])
    require!(@db.changes == 1, 404, "Member not found.")
    CircleKeys.new(@db, id).rotate(key, rotation)
    data = JSON.parse(row.fetch("workspace"))
    data.fetch("commitments").reject! { |item| item["member"] == key }
    workspace = JSON.generate(data)
    @db.execute("UPDATE circles SET workspace=? WHERE id=?", [workspace, id])
    row.merge("workspace" => workspace)
  end
end
