# Hestia security review context

- Rails → database: Rails encrypts private records at rest with an operator-held storage key. Rails handles plaintext during authorized requests. A database reader without the key sees ciphertext and operational metadata, not plaintext. A compromised Rails process or privileged operator is inside this boundary. Sources: `app/services/storage_encryption.rb`, `docs/security-decisions.md`.
- Browser → Rails: guests can access public routes; signed-in members and organizers have distinct circle permissions. The request boundary validates origin and JSON inputs, and resource operations enforce authorization. Assets include credentials, session integrity, and private circle data. Sources: `app/controllers/api_controller.rb`, `app/services/request_boundary.rb`, `app/services/circle_store.rb`.
- Circle persistence: circle store mediates persisted circle data and must preserve membership boundaries. Source: `app/services/circle_store.rb`.
- Publication and public copies: publication store handles intentionally shared data; public copies must remain explicitly scoped. Source: `app/services/publication_store.rb`.
- HTTP routing: Rails routes expose application endpoints and define reachable request surfaces. Source: `config/routes.rb`.
- Container deployment: Compose files define service topology and environment wiring; they do not establish production deployment configuration. Sources: `compose.yaml`, `compose.postgresql.yaml`.
- CI trust boundary: GitHub Actions workflows and repository/environment secrets are privileged automation; PR-controlled code must not execute in privileged workflows. Source: `.github/workflows/`.
- Assumptions and limits: this inventory is a bounded source snapshot, not a deployment inventory; external providers, runtime configuration, host controls, and production topology require maintainer verification.
