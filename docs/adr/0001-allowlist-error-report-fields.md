# Allowlist outbound error report fields

Hestia constructs outbound error reports from a small allowlist of diagnostics rather than redacting the SDK's default event. This makes reports less detailed, but prevents unexpected SDK fields or values embedded in exception messages and request context from disclosing private mutual-aid data to the reporting destination. Expand the allowlist only for a concrete debugging need, and test the serialized outbound payload with synthetic sensitive values.
