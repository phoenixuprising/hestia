class CircleKeys
  include Validation

  def initialize(db, id)
    @db = db
    @id = id
  end

  def epochs
    @db.execute("SELECT DISTINCT epoch FROM circle_key_grants WHERE circle_id=? ORDER BY epoch", [@id]).pluck("epoch")
  end

  def current
    @db.get_first_value("SELECT max(epoch) FROM circle_key_grants WHERE circle_id=?", [@id])
  end

  def view(user_id)
    @db.execute("SELECT epoch,wrapped_key FROM circle_key_grants WHERE circle_id=? AND user_id=?", [@id, user_id])
      .to_h { |row| [row["epoch"].to_s, row["wrapped_key"]] }
  end

  def initialize_for(user_id, wrapped)
    require!(current.nil?, 409, "This circle already has an activity encryption key.")
    require!(AccountEncryption.new(@db).for_circle(@id).keys == [user_id],
      409, "Only a new circle can initialize activity encryption.")
    grant(user_id, { "1" => wrapped }, [1])
  end

  def grant(user_id, grants, expected_epochs = epochs)
    require!(grants.is_a?(Hash) && grants.keys.sort == expected_epochs.map(&:to_s).sort,
      409, "The circle’s activity keys changed. Ask the organizer for a new invitation.")
    grants.each do |epoch, wrapped|
      require!(MessageEnvelope.encoded_bytes?(wrapped, 384..384), 400, "Invalid wrapped activity key.")
      @db.execute("INSERT INTO circle_key_grants VALUES (?,?,?,?)", [@id, user_id, epoch.to_i, wrapped])
    end
  end

  def rotate(excluded_user, rotation)
    epoch = current
    return unless epoch

    users = AccountEncryption.new(@db).for_circle(@id).except(excluded_user)
    shares = rotation.is_a?(Hash) && rotation["shares"]
    require!(rotation.is_a?(Hash) && rotation["previousEpoch"] == epoch &&
      shares.is_a?(Hash) && shares.keys.sort == users.keys.sort && users.values.none?(&:nil?),
      409, "Refresh the circle before removing this member.")
    shares.each { |user_id, wrapped| grant(user_id, { (epoch + 1).to_s => wrapped }, [epoch + 1]) }
    @db.execute("DELETE FROM invites WHERE circle_id=?", [@id])
  end

  def validate_content(content, max_bytes: 196_608)
    epoch = current
    require!(epoch && content.is_a?(Hash) && content.keys.sort == %w[ciphertext epoch nonce] &&
      content["epoch"] == epoch, 409, "Use the current circle encryption key.")
    require!(MessageEnvelope.encoded_bytes?(content["nonce"], 12..12) &&
      MessageEnvelope.encoded_bytes?(content["ciphertext"], 17..max_bytes), 400, "Invalid encrypted circle content.")
    content
  end
end
