# Security decisions

This log describes the current implementation and its limits. It is not a claim of a complete security audit.

## Basic login and server-readable content — November 29, 2026

The maintainer has deferred passkey authentication and PRF-based content encryption and removed browser-side encryption/key management. Accounts use a username, password, and display name. Normal sign-in on a fresh browser gives access without importing or transferring a key file. No password recovery, administrator reset, or device-approval mechanism is introduced.

Rails receives passwords during setup/sign-in over the configured origin; production deployments must use HTTPS. Passwords are salted and hashed with scrypt. Session and invitation tokens are random, with only SHA-256 hashes stored in the database. Cookies are HttpOnly and SameSite, with Secure on HTTPS. Existing throttling, same-origin JSON checks, body-size limits, and CSP remain. [Security implementation](../app/services/security.rb) · [Request boundary](../app/services/request_boundary.rb) · [Account sessions](../app/services/account_store.rb) · [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

### Who can read private data

| Data | Current protection | What the server/database backup can reveal |
| --- | --- | --- |
| Messages, activity details, profiles, circle settings | Membership-based app authorization; HTTPS in transit | Complete plaintext content, names, dates, and timestamps |
| Membership, commitments, pledges, item loans | Per-request authorization and serialized write transactions | Roles, participants, amounts, active loan identifiers and checkout times |
| Credentials | Salted scrypt password verifiers; hashed random session/invite tokens | Usernames, password verifiers and authorization metadata; no stored plaintext passwords or raw tokens |
| Public listings | Explicitly submitted public copy | All published fields are intentionally public |
| Distros | Circle membership for private details, explicit public copies, hashed guest edit tokens | Private plans and item details, published copies, and contribution metadata |

The instance operator is trusted with private content. A stolen database or unencrypted backup exposes that content. Encrypt backups separately, restrict access, minimize collection, and keep private content out of logs. This implementation does **not** provide end-to-end encryption or hide content from the operator. HTTPS does not change that boundary.

Rails checks membership on every private circle read/write and organizer privileges on membership, settings, invitations, and publication actions. A former member loses future app access but can retain previously copied content. New members can read existing circle history. Removing a member cancels outstanding invitations and releases commitments; it does not delete their messages/activities or pretend borrowed physical items have been returned. [Circle authorization](../app/services/circle_store.rb) · [Workspace rules](../app/services/workspace.rb)

### Explicit public copies and item sharing

Public endpoints select only the separately submitted title, summary, date and time from the publications table, never arbitrary fields from private records. Publication requires an organizer. Removing an activity or disabling its utility also removes its public copy. Unpublishing cannot recall saved copies. [Publication store](../app/services/publication_store.rb)

Item sharing stays circle-only and rejects public publishing. Only the lender edits/removes a listing; only lender/borrower returns the specific current loan. Checkout and return use the existing transactional capacity/authorization model. Returned loans are deleted, not retained as application history. Member removal preserves an active physical loan; a departed lender cannot receive new checkouts. Listing content is now server-readable like other activities. [Item-sharing rules](../app/services/item_sharing.rb)

### Private and published distros

Rails stores private distro plans and item details in the circle workspace. Current circle members can read them, and the operator and database backups can see them. The public API returns the explicitly published schedule and item copies. Private contributions toward a public need affect its remaining amount through aggregate quantities. The projection follows Proton Calendar’s distinction between event content and the information required to run a workflow. Hestia enforces access in Rails and trusts the server with plaintext. [Distro storage and public projection](../app/services/distro_store.rb) · [Proton Calendar security model](https://proton.me/blog/protoncalendar-security-model)

Guests receive a random edit token for one contribution. Rails stores its digest. The browser keeps the token in the link fragment and sends it in the request body for edits and cancellations. Anyone with the link can manage that contribution. Rails serializes writes so simultaneous signups respect the remaining amount. [Public distro route](../app/controllers/api_controller.rb) · [Token and quantity checks](../app/services/distro_store.rb)

### Fresh database, no automatic conversion

The plaintext storage baseline is `001_plaintext`. Startup rejects previous encrypted schemas, previous migration markers, and unversioned application tables before rewriting application schema/data. It does not decrypt or silently discard existing ciphertext. Plaintext exports/imports must use matching versions and table sets. Preserve old databases, backups, and browser-held keys; converting old encrypted content or resetting a live installation requires a separate explicit decision. [Storage guard](../app/services/database.rb) · [Backup and transfer](database.md)

## Historical encryption work and deferred research

The November 26 browser-encryption design and subsequent item-sharing implementation used account RSA keys, per-message/circle AES keys, browser key files, and encrypted invitation packets. That implementation is superseded by the basic-login decision above, not a guarantee of this version. Its historical code remains in [the encryption commit](https://github.com/phoenixuprising/hestia/commit/d9acf0d1229b17b5920f8a9f73a89702f6d49584). Older backups retain their original format and protections.

Future passkey/PRF work must define account authentication separately from content-key recovery and explain unsupported devices, lost credentials, and the trusted-client boundary before implementation. The previous OPAQUE compatibility spike is research only, not a runtime login dependency. [Unlock design issue](https://github.com/phoenixuprising/hestia/issues/20) · [OPAQUE spike](opaque-auth-spike.md)

Proton's models remain useful reference points, not protections Hestia currently implements: [Proton Drive threat model](https://proton.me/blog/proton-drive-threat-model), [web-client trust](https://proton.me/blog/cryptographic-architecture-response), [Calendar security model](https://proton.me/blog/protoncalendar-security-model), and [private-key storage](https://proton.me/support/how-is-the-private-key-stored). Unlike their encrypted-content designs, current Hestia deliberately trusts its server with plaintext. Any future proposal must state precisely what the server learns, who holds keys, and how recovery works.
