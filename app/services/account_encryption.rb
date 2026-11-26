require "base64"
require "openssl"

class AccountEncryption
  include Validation

  def initialize(db)
    @db = db
  end

  def for_account(id)
    @db.get_first_value("SELECT public_key FROM account_encryption_keys WHERE user_id=?", [id])
  end

  def for_circle(id)
    @db.execute(<<~SQL, [id]).to_h { |row| row.values_at("id", "public_key") }
      SELECT users.id, account_encryption_keys.public_key FROM members
      JOIN users ON users.id=members.user_id
      LEFT JOIN account_encryption_keys ON account_encryption_keys.user_id=users.id
      WHERE members.circle_id=? AND users.password<>''
    SQL
  end

  def register(id, encoded)
    message = "Use a valid RSA-OAEP encryption public key."
    require!(encoded.is_a?(String) && encoded.bytesize <= 600, 400, message)
    key = OpenSSL::PKey.read(Base64.strict_decode64(encoded))
    valid = key.is_a?(OpenSSL::PKey::RSA) && !key.private? && key.n.num_bits == 3072 && key.e == 65_537
    require!(valid && Base64.strict_encode64(key.public_to_der) == encoded, 400, message)
    existing = for_account(id)
    require!(existing.nil? || existing == encoded, 409, "This account already has an encryption key.")
    @db.execute("INSERT INTO account_encryption_keys (user_id,public_key) VALUES (?,?) ON CONFLICT(user_id) DO NOTHING", [id, encoded])
  rescue ArgumentError, OpenSSL::PKey::PKeyError
    raise DomainError.new(400, message)
  end
end
