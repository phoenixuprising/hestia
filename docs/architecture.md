# Architecture

Hestia runs on Ruby on Rails with SQLite by default or PostgreSQL, and a browser frontend built by Vite. Ruby was chosen primarily for readability. Contributors should be able to trace a request through its route, authorization checks, application logic, and database writes.

## Backend

- Rails routes the same-origin JSON API to a controller that handles setup, accounts, sessions, and circle requests. [Routes](../config/routes.rb) · [API controller](../app/controllers/api_controller.rb)
- Request middleware checks the origin and size of write requests and requires a JSON object. Circle membership and organizer permissions control access to circle data and actions. [Request middleware](../app/services/request_boundary.rb)
- The account and circle stores handle persistence. Workspace rules govern activities, commitments, and messages. [Account store](../app/services/account_store.rb) · [Circle store](../app/services/circle_store.rb) · [Workspace](../app/services/workspace.rb)
- Hestia hashes passwords with scrypt and session and invitation tokens with SHA-256. Session cookies are HTTP-only and SameSite, with the Secure flag on HTTPS. [Security](../app/services/security.rb)
- Hestia applies tracked, transactional schema migrations on startup. Both database backends store account, membership, session, and invitation records in tables and each circle’s workspace as JSON text. A small connection facade keeps parameter binding and result shapes consistent. SQLite immediate transactions and PostgreSQL transaction-scoped advisory locks serialize writes across processes, keeping invitation redemption, capacity checks, and JSON workspace updates atomic. Circle views read a consistent snapshot. [Database](../app/services/database.rb) · [SQLite schema](../db/schema.sql) · [PostgreSQL schema](../db/schema.postgresql.sql) · [Deployment, backups, and transfer](database.md)

## Frontend

Vite builds the browser app from `web/` into `public/`, where Rails serves it alongside the API. The standalone demo builds into `dist/` and stores its changes in the browser. The app and demo share utility manifests and sample fixtures. [Vite configuration](../vite.config.mjs)

## Private content and public publishing

The browser generates an RSA-OAEP key pair for the account. Rails stores the public key. For each new chat message, the browser generates an AES-GCM content key and wraps it separately for every current circle member. The API checks the recipient list in the same transaction that stores the message. New members can read messages sent after they join. Removed members lose access to future messages. Clients trust the web app and the public keys it receives from the instance. [Browser encryption](../web/message-encryption.mjs) · [Message validation](../app/services/message_envelope.rb)

The browser stores the account’s private key locally. The account holder can move or back it up as a private key file. Circle keys encrypt activity details, settings, and member display names with AES-GCM. The browser wraps each circle key for members’ account keys. Invitation links carry an additional key in the URL fragment that decrypts a packet with the circle’s current and historical keys. Rails receives the encrypted packet and the one-time invite code. Removing a member rotates the key for subsequent writes and revokes outstanding invitations in the same transaction. [Circle encryption](../web/activity-encryption.mjs) · [Key grants](../app/services/circle_keys.rb)

Rails sees authentication and membership data, author and record identifiers, timestamps, enabled utilities, signup capacities and opaque slot assignments. Actual delivery dates are inside encrypted activity content. Pledge amounts are readable by Rails for server-calculated totals. Older records and the synthetic sample fixtures stay in their original format. [Issue #1](https://github.com/phoenixuprising/hestia/issues/1)

Published listings use a separate database table and a public identifier. The public API selects the public title, summary, date, and time from that table. It reads no fields from the private activity. Publication changes and activity deletion go through the circle’s authorization and write transaction. [Publication store](../app/services/publication_store.rb)

## Runtime

Puma runs Rails. The Docker image builds assets with Node.js and copies them into the Ruby runtime image. When developing from source, Node.js runs Vite and the HTTP integration test suite. [Setup and configuration](../README.md#run-with-docker-compose)
