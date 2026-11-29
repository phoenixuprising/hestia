# Security decisions

This working log records Hestia’s security choices and supplies the evidence for a future public threat model. The implementation described here is proposed in the work for issue #1. Update the status and evidence for each decision as the implementation changes.

## Decisions recorded November 26, 2026

### Keep the browser as the trusted endpoint

Private content should be encrypted in the browser before it reaches Rails. The browser generates the account key pair and retains the private key. Rails holds public keys and wrapped content keys. This protects covered content from someone who obtains the database or a backup without the client keys. Users trust the web app that their instance serves and the public keys it supplies. An operator who can replace the delivered JavaScript can capture keys or plaintext when a user opens the app. [Proton Drive threat model](https://proton.me/blog/proton-drive-threat-model) · [Proton on web and installed client trust](https://proton.me/blog/cryptographic-architecture-response) · [Hestia browser encryption](../web/message-encryption.mjs)

### Share keys according to circle membership

New chat messages are encrypted for the current members. New members receive keys for historical circle activities, settings, and member profiles through the invitation, and receive chat messages sent after joining. Removing a member rotates the circle key for subsequent writes and invalidates outstanding invitations. Former members may retain anything they could already decrypt. Account holders can back up their private key to a file and import it on another device. Anyone with that file and the corresponding encrypted data can decrypt it. [Proton Calendar security model](https://proton.me/blog/protoncalendar-security-model) · [Proton Mail key storage](https://proton.me/support/how-is-the-private-key-stored) · [Hestia circle keys](../app/services/circle_keys.rb)

### Publish an explicit public copy

Organizers can publish a title, summary, date, and time in a separate listing. Anyone with access to the instance can browse the public copy. The public API reads only that copy. Unpublishing takes it off Hestia’s public pages. Visitors may have already saved or shared it. [Publication store](../app/services/publication_store.rb)

### Leave existing data in its original format

The current work targets new writes. Existing messages and records, including synthetic sample data, may contain plaintext. Older backups retain the contents and protections they had when created.

### Keep item-sharing content encrypted and loans within the circle

The item-sharing implementation for [issue #16](https://github.com/phoenixuprising/hestia/issues/16) reuses the existing browser-encrypted activity format for item names, descriptions, and borrowing instructions. Current circle members hold the existing circle keys through their account key grants; Rails receives ciphertext, not this private content or private keys. Only the lender can edit or remove a listing. The API and UI reject public publishing for the `lending` workflow. Membership checks apply to every read, checkout, and return, and only the current borrower or lender can return an item. [Domain rules](../app/services/item_sharing.rb) · [Workspace authorization](../app/services/workspace.rb) · [Publication rejection](../app/services/publication_store.rb)

Rails stores active loan IDs, listing/lender identifiers, borrower identifiers, and checkout timestamps as operational metadata so it can authorize returns and serialize checkout in a database write transaction. All current circle members can read these active loan details; guests and nonmembers cannot. Returns delete the active loan entry rather than retaining loan history. A stale return must name its original loan ID and cannot release a later loan. Member removal revokes access but does not automatically claim an item has been returned. Checkout rechecks the lender's current membership inside the same write transaction. A departed lender cannot receive new loans, and a borrower who remains in the circle can still return an existing loan without restoring the departed lender's access. Listings are not automatically reassigned or deleted. An existing database or backup can reveal operational loan metadata, but not new encrypted item content without the client keys. The self-hosted operator remains trusted to serve the client and enforce metadata integrity; a malicious operator or compromised browser is not prevented from manipulating operational metadata or capturing client plaintext by this feature.

This follows Proton Calendar's explicit separation between encrypted private event content and server-readable properties needed for its workflow, without claiming Proton's signed-metadata guarantees: Hestia's active loan metadata is authorized and transactionally enforced by Rails, not cryptographically signed. Proton Drive's threat model also distinguishes encrypted data at rest from compromised endpoints and modified web clients; those same client-trust limitations apply to a self-hosted Hestia instance. No new key distribution, recovery, or authentication mechanism is introduced. [Proton Calendar security model, “Event splitting”](https://proton.me/blog/protoncalendar-security-model) · [Proton Drive threat model](https://proton.me/blog/proton-drive-threat-model)

### Separate private distro plans from published meal signups

The distro utility reuses the circle’s browser-held activity key for private schedules, locations, need descriptions, contribution details, ingredients, and allergens. Rails receives encrypted payloads for those fields and validates the current encryption epoch on writes. Each envelope binds to its circle, distro, and content scope. Rails can see the circle and distro IDs, creator and collaborator IDs, slot and meal identifiers, linked needs, member attribution, contribution types and amounts, and revision state. These identifiers can reveal relationships between occurrences even when details remain encrypted. Rails serializes claims within the workspace update so concurrent signups share the same remaining amount. [Distro storage and authorization](../app/services/distro_store.rb) · [Distro envelope](../web/activity-encryption.mjs)

The public endpoint serves the explicit published schedule and public item copies. It omits private envelopes, account attribution, and guest edit credentials from its read response. Guests receive a random edit token when they offer an item, and Rails stores its digest. Anyone who obtains that link can manage the one contribution it controls. The browser keeps the token in the link fragment, then sends it in the request body when a guest edits or cancels. A database backup exposes public content and operational metadata. Private descriptions and locations require the circle key. The person operating the instance is trusted to serve the client and enforce authorization and can alter server-readable workflow state. The design applies the content and operational metadata distinction described in Proton Calendar to Hestia’s self-hosted trust boundary. [Public distro route](../app/controllers/api_controller.rb) · [Token checks](../app/services/distro_store.rb) · [Proton Calendar security model](https://proton.me/blog/protoncalendar-security-model) · [Proton Drive threat model](https://proton.me/blog/proton-drive-threat-model)

## What the instance can see

| Data | Protection in the proposed implementation | What Rails can read |
| --- | --- | --- |
| Chat | Browser encryption for new message bodies | Conversation, author, timestamp, and recipient identifiers |
| Private activities | Browser encryption for titles, descriptions, dates, and custom details | Record and author identifiers, utility, links between records, timestamps, signup capacity, and opaque delivery slots and assignments |
| Profiles and circle settings | Browser encryption for display names, circle names, and time zones | Usernames, circle and account identifiers, roles, membership, and enabled utilities |
| Sign-in and invitations | TLS on remote deployments. SQLite stores password verifiers and hashes of session and invitation tokens. | Passwords during sign-in, session and invitation data needed to authorize requests, and invitation roles and expirations |
| Pledges | Fundraising goals are encrypted as activity content. Pledge amounts are currently readable by Rails. | Individual pledge amounts and the calculated total |
| Published listings | Separate public copy | Every published field |
| Item sharing | Existing browser encryption for names, descriptions, and instructions; circle-only API access | Listing/lender identifiers, active loan ID, borrower ID, checkout time, and availability; no returned-loan history is kept by the application |
| Distros | Browser encryption for private plans and item details, explicit public copies, hashed guest edit tokens | Public copies, creator and collaboration metadata, opaque schedule and occurrence identifiers, item types, amounts, and claim relationships |

The published threat model should document operational metadata as carefully as encrypted content. Proton Calendar, for example, names the event properties its service can access to deliver notifications. Hestia’s metadata follows its own workflows. [Proton Calendar privacy policy](https://proton.me/calendar/privacy-policy) · [Hestia architecture](architecture.md)

## Open decisions and research

- **Pledges and shared totals.** Decide whether to retain shared totals with a verifiable encrypted aggregation design or encrypt individual pledges and remove the shared total. Ruby Lockbox is an option for at-rest protection of data Rails needs to read. Its standard Rails setup gives Rails the decryption key. The decision is still open. [Issue #1](https://github.com/phoenixuprising/hestia/issues/1) · [Lockbox key setup](https://github.com/ankane/lockbox#key-generation)
- **Recipient key verification.** Hestia currently relies on the instance’s public-key directory. Investigate Proton’s key verification and transparency designs for detecting substituted keys, including what can be independently verified in a small, self-hosted instance. [Proton Key Transparency](https://proton.me/support/key-transparency)
- **Device enrollment and recovery.** Evaluate an encrypted server-held backup of the browser key and distinguish access to the account from recovery of content. Compare exposure to password guessing and the implications of an operator-controlled reset. [Proton Mail key storage](https://proton.me/support/how-is-the-private-key-stored)
- **Publication coverage.** Before publishing, verify the data inventory against API responses, SQLite, backups, logs, browser storage, and planned integrations. Describe the guarantees and limits for a stolen backup, a malicious or compromised instance, a compromised browser, a former member, and anyone with a public or invitation link.
