require "openssl"

module StorageEncryption
  class Invalid < StandardError; end

  PREFIX = "v1.".freeze
  module_function

  def prepare!
    path = ENV["HESTIA_STORAGE_KEY_FILE"]
    key_hex = File.binread(path, 67)&.sub(/\r?\n\z/, "") if path.present?
    unless key_hex&.match?(/\A[0-9a-fA-F]{64}\z/)
      raise ArgumentError, "HESTIA_STORAGE_KEY_FILE must contain a 32-byte key encoded as 64 hex characters."
    end

    key = [key_hex].pack("H*")
    @records = encryptor(derive(key, "records"))
    @transfers = encryptor(derive(key, "transfers"))
    @lookup_key = derive(key, "username lookup")
  rescue SystemCallError
    raise ArgumentError, "Could not read HESTIA_STORAGE_KEY_FILE."
  end

  def encrypt(value, *scope) = seal(@records, value, scope.to_json)
  def decrypt(value, *scope) = open(@records, value, scope.to_json)
  def export(snapshot) = seal(@transfers, snapshot, "hestia database transfer v2")
  def import(ciphertext) = open(@transfers, ciphertext, "hestia database transfer v2")
  def username_lookup(handle) = OpenSSL::HMAC.hexdigest("SHA256", @lookup_key, handle)

  def derive(key, purpose)
    OpenSSL::KDF.hkdf(key, salt: "hestia storage v1", info: purpose, length: 32, hash: "SHA256")
  end

  def encryptor(key)
    ActiveSupport::MessageEncryptor.new(key, cipher: "aes-256-gcm", serializer: JSON, url_safe: true)
  end

  def seal(encryptor, value, purpose)
    PREFIX + encryptor.encrypt_and_sign(value, purpose: purpose)
  end

  def open(encryptor, value, purpose)
    raise Invalid, "Encrypted storage authentication failed." unless value&.start_with?(PREFIX)

    encryptor.decrypt_and_verify(value.delete_prefix(PREFIX), purpose: purpose) ||
      raise(Invalid, "Encrypted storage authentication failed.")
  rescue ActiveSupport::MessageEncryptor::InvalidMessage
    raise Invalid, "Encrypted storage authentication failed."
  end

  private_class_method :derive, :encryptor, :seal, :open
end
