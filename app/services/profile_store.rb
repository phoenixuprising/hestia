class ProfileStore
  include Validation

  def initialize(db)
    @db = db
  end

  def account(id)
    raw = @db.get_first_value("SELECT content FROM account_profiles WHERE user_id=?", [id])
    return unless raw

    envelope = JSON.parse(raw)
    envelope.except("keys").merge("key" => envelope.fetch("keys").fetch("self"))
  end

  def save_account(id, input)
    public_key = AccountEncryption.new(@db).for_account(id)
    envelope = MessageEnvelope.validate!(input, { "self" => public_key })
    require!(MessageEnvelope.encoded_bytes?(envelope["ciphertext"], 17..256), 400, "Invalid encrypted profile.")
    @db.execute(<<~SQL, [id, JSON.generate(envelope)])
      INSERT INTO account_profiles VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET content=excluded.content
    SQL
    @db.execute("UPDATE users SET name='Member' WHERE id=?", [id])
  end

  def save_member(circle_id, user_id, input)
    profile = CircleKeys.new(@db, circle_id).validate_content(input, max_bytes: 256)
    @db.execute(<<~SQL, [circle_id, user_id, JSON.generate(profile)])
      INSERT INTO member_profiles VALUES (?,?,?) ON CONFLICT(circle_id,user_id) DO UPDATE SET content=excluded.content
    SQL
  end

  def update(user_id, input)
    require!(input.keys.sort == %w[circles profile], 400, "Send encrypted profile details.")
    circles = @db.execute("SELECT DISTINCT circle_id FROM circle_key_grants WHERE user_id=?", [user_id]).pluck("circle_id")
    profiles = input["circles"]
    require!(profiles.is_a?(Hash) && profiles.keys.sort == circles.sort, 409, "Refresh memberships before saving your profile.")
    save_account(user_id, input["profile"])
    profiles.each { |circle_id, profile| save_member(circle_id, user_id, profile) }
  end
end
