require "base64"

module MessageEnvelope
  extend Validation
  module_function

  def validate!(envelope, recipients)
    message = "Send an encrypted message."
    require!(envelope.is_a?(Hash) && envelope.keys.sort == %w[ciphertext keys nonce version], 400, message)
    require!(envelope["version"] == 1 &&
      encoded_bytes?(envelope["nonce"], 12..12) &&
      encoded_bytes?(envelope["ciphertext"], 17..8_016), 400, message)

    keys = envelope["keys"]
    require!(keys.is_a?(Hash), 400, message)
    require!(recipients.present? && recipients.values.none?(&:nil?) && keys.keys.sort == recipients.keys.sort,
      409, "The circle’s encryption keys changed or a member has not set up encryption. Refresh and try again.")
    require!(keys.values.all? { |value| encoded_bytes?(value, 384..384) }, 400, message)
    envelope
  end

  def encoded_bytes?(value, lengths)
    return false unless value.is_a?(String) && value.bytesize <= ((lengths.end + 2) / 3) * 4

    bytes = Base64.strict_decode64(value)
    lengths.cover?(bytes.bytesize) && Base64.strict_encode64(bytes) == value
  rescue ArgumentError
    false
  end
end
