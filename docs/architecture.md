# Architecture

Hestia runs on Ruby on Rails with SQLite by default or PostgreSQL, and a browser frontend built by Vite. Ruby was chosen primarily for readability. Contributors should be able to trace a request through its route, authorization checks, application logic, and database writes.

## Backend

- Rails routes the same-origin JSON API to a controller that handles setup, accounts, sessions, and circle requests. [Routes](../config/routes.rb) · [API controller](../app/controllers/api_controller.rb)
- Request middleware checks the origin and size of write requests and requires a JSON object. Circle membership and organizer permissions control access to circle data and actions. [Request middleware](../app/services/request_boundary.rb)
- The account and circle stores handle persistence. Workspace rules govern activities, commitments, and messages. [Account store](../app/services/account_store.rb) · [Circle store](../app/services/circle_store.rb) · [Workspace](../app/services/workspace.rb)
- Hestia hashes passwords with scrypt and session and invitation tokens with SHA-256. Session cookies are HTTP-only and SameSite, with the Secure flag on HTTPS. [Security](../app/services/security.rb)
- Hestia applies tracked, transactional schema migrations on startup. Both database backends store account, membership, session, and invitation records in tables and each circle’s workspace as JSON text. A small connection facade keeps parameter binding and result shapes consistent. SQLite immediate transactions and PostgreSQL transaction-scoped advisory locks serialize writes across processes, keeping invitation redemption, capacity checks, and JSON workspace updates atomic. Circle views read a consistent snapshot. [Database](../app/services/database.rb) · [SQLite schema](../db/schema.sql) · [PostgreSQL schema](../db/schema.postgresql.sql) · [Deployment, backups, and transfer](database.md)

## Frontend

Vite builds the browser app from `web/` into `public/`. Rails owns page URLs and serves the app alongside the API. Private workspace links carry a circle ID and resource links use stable IDs. The standalone demo builds into `dist/`, uses hash navigation, and stores its changes in the browser. The app and demo share utility manifests and sample fixtures. [Vite configuration](../vite.config.mjs)

For the self-hosted app, Rails calculates activity availability in the circle’s time zone and returns the actions available to the current member. JavaScript renders those results and handles search, dialogs, and form interactions. Write endpoints check current permissions and workspace state on every request. The standalone demo supplies the same response fields from browser-local data. Vite includes that implementation only in the demo build.

Appearance is a browser/device-local preference, separate from account profiles and circle settings. A small synchronous same-origin script in `web/public/appearance.js` reads it before the emitted stylesheet and deferred app module run. Vite copies that classic script unchanged into both build modes. It sets a root attribute, while CSS `color-scheme` and `light-dark()` tokens select the palette. System mode follows live OS changes; unavailable media APIs leave the choice to CSS, and unavailable storage does not block a session-only selection. Appearance does not change account credentials or the database. The documentation stays script-free under its existing `script-src 'none'` policy and follows the OS independently.

## Private content and public publishing

Accounts use ordinary username/password login. A fresh browser can read the member workspace after signing in without a key file or a second unlock step. Passkeys and PRF-based encryption are deferred. Rails validates plaintext message bodies, plugin fields, profiles, and circle settings, and checks authorization for every request. Activity-write endpoints have a bounded 256 KiB JSON allowance to accommodate twelve 3,000-character fields plus a 4,000-character description even with JSON escaping; other writes retain the 32 KiB limit. The server operator and database backups can read all stored private content; HTTPS protects transport, not data from the operator. [Security decisions](security-decisions.md)

Invitation links contain one single-use server token in `#invite=<code>`, with only its hash stored in the database. Registration requires a valid invitation except for first-run setup. Removing a member revokes app access, cancels outstanding invitations, and releases commitments in the same transaction. Current members can read the circle's conversation history. Previously downloaded content cannot be revoked.

The `001_plaintext` storage baseline is fresh-database-only. Startup rejects older encrypted or unversioned schemas before application-schema/data changes; it does not decrypt, convert, or reset them. Existing databases and browser-held keys must be preserved separately. [Database operations](database.md)

Published listings use a separate database table and a public identifier. The public API selects the public title, summary, date, and time from that table. It reads no fields from the private activity. Publication changes and activity deletion go through the circle’s authorization and write transaction. [Publication store](../app/services/publication_store.rb)

## Distro scheduling

Rails resolves recurring meal occurrences, preserves booked meals and individual moves when schedules change, and calculates need availability for a selected occurrence. Calendar requests return a bounded month of occurrences. Schedule edits use the distro revision and the circle write transaction, which also protects claim quantities from concurrent writes. Signed-in and guest write paths close new distro signups at the meal cutoff in the relevant schedule’s time zone. Existing contributions can still be edited or canceled. Circle activities and meal-train slots close new commitments after the circle-local date. Fundraising pledges remain open. [Schedule rules](../app/services/distro_schedule.rb) · [Distro store](../app/services/distro_store.rb)

## Item sharing

The optional built-in Item sharing manifest uses the `lending` workflow. Item names, descriptions, and instructions are server-readable activity fields protected by circle membership, not end-to-end encryption. Listing authors are the lenders, and only they can edit or remove their listings. The publication store rejects this workflow even for organizers. [Item-sharing rules](../app/services/item_sharing.rb) · [Manifest](../web/common/builtins.json)

Active loans are an additive `loans` map in the existing workspace JSON, keyed by record ID. Existing workspaces without this field are read as having no loans; the map is added on the first checkout without rewriting or converting existing records. No SQL schema migration is needed. The API resolves both the circle membership and the listing inside `Database.write`, whose write transaction serializes the read/check/write of availability. There is no process-local lock. A loan has a random ID, borrower ID, and checkout timestamp. Return requires that specific loan ID and authorization as its lender or borrower. Returned entries are deleted rather than retained as history. Disabling a utility preserves the map; removing a borrower does not release a physical item automatically. Checkout also queries the lender's current membership inside the same write transaction. Removing a lender blocks new borrowing without discarding an active loan; a remaining borrower can return it, but no new organizer ownership or cleanup permission is introduced.

## Runtime

Puma runs Rails. The Docker image builds assets with Node.js and copies them into the Ruby runtime image. When developing from source, Node.js runs Vite and the HTTP integration test suite. [Setup and configuration](../README.md#run-with-docker-compose)
