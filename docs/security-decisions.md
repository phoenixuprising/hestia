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

## What the instance can see

| Data | Protection in the proposed implementation | What Rails can read |
| --- | --- | --- |
| Chat | Browser encryption for new message bodies | Conversation, author, timestamp, and recipient identifiers |
| Private activities | Browser encryption for titles, descriptions, dates, and custom details | Record and author identifiers, utility, links between records, timestamps, signup capacity, and opaque delivery slots and assignments |
| Profiles and circle settings | Browser encryption for display names, circle names, and time zones | Usernames, circle and account identifiers, roles, membership, and enabled utilities |
| Sign-in and invitations | TLS on remote deployments. SQLite stores password verifiers and hashes of session and invitation tokens. | Passwords during sign-in, session and invitation data needed to authorize requests, and invitation roles and expirations |
| Pledges | Fundraising goals are encrypted as activity content. Pledge amounts are currently readable by Rails. | Individual pledge amounts and the calculated total |
| Published listings | Separate public copy | Every published field |

The published threat model should document operational metadata as carefully as encrypted content. Proton Calendar, for example, names the event properties its service can access to deliver notifications. Hestia’s metadata follows its own workflows. [Proton Calendar privacy policy](https://proton.me/calendar/privacy-policy) · [Hestia architecture](architecture.md)

## Open decisions and research

- **Pledges and shared totals.** Decide whether to retain shared totals with a verifiable encrypted aggregation design or encrypt individual pledges and remove the shared total. Ruby Lockbox is an option for at-rest protection of data Rails needs to read. Its standard Rails setup gives Rails the decryption key. The decision is still open. [Issue #1](https://github.com/phoenixuprising/hestia/issues/1) · [Lockbox key setup](https://github.com/ankane/lockbox#key-generation)
- **Recipient key verification.** Hestia currently relies on the instance’s public-key directory. Investigate Proton’s key verification and transparency designs for detecting substituted keys, including what can be independently verified in a small, self-hosted instance. [Proton Key Transparency](https://proton.me/support/key-transparency)
- **Device enrollment and recovery.** Evaluate an encrypted server-held backup of the browser key and distinguish access to the account from recovery of content. Compare exposure to password guessing and the implications of an operator-controlled reset. [Proton Mail key storage](https://proton.me/support/how-is-the-private-key-stored)
- **Publication coverage.** Before publishing, verify the data inventory against API responses, SQLite, backups, logs, browser storage, and planned integrations. Describe the guarantees and limits for a stolen backup, a malicious or compromised instance, a compromised browser, a former member, and anyone with a public or invitation link.
