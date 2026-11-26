# Hestia's Rails and Vite migration

[Issue #8](https://github.com/phoenixuprising/hestia/issues/8) called for assessing a backend rewrite in Rust. Readability was the primary reason for choosing Ruby for the rewrite. The goal is for contributors to be able to read the server code and follow how it handles a request, from routing through application logic to data storage.

Rails provides routing, application boot, and request handling, while Vite builds the existing browser application. The migration preserves Hestia's self-hosted workflow and browser interface.

## API and authentication

Rails serves the same-origin JSON API for setup, sign-in, profile changes, circles, invitations, activities, commitments, and conversations. Circle membership and organizer checks continue to guard reads and writes. Write requests require the configured origin and a bounded JSON object. Session cookies retain their names, scope, lifetime, and HTTP-only, SameSite, and HTTPS settings. Passwords keep the existing scrypt format and active session and invitation tokens continue to use the persisted SHA-256 digests. New writes use SQLite immediate transactions so invite redemption, membership changes, and capacity checks remain atomic.

Visibility changes, guest enrollment, account support, MCP, and messaging encryption are outside this migration. Browser demo and server use the same utility manifests and fictional fixtures. The demo runs locally in the browser.

## Database and deployment

Rails opens the existing SQLite schema and workspace JSON in place. The default path remains `data/common-ground.sqlite`, and Docker Compose uses the existing named volume and `/data/common-ground.sqlite`. IDs, memberships, stored timestamps, sample circles, and plugin configuration retain their existing representation. The Node runtime is needed to build the assets, run the HTTP integration tests, and build the demo. The production image runs Rails and Puma with prebuilt assets.

Before switching a self-hosted instance, stop the app and back up the database using the documented SQLite backup procedure. Smoke-test a copy with the configured origin and plugin directory. Confirm that a current account can sign in, an existing circle loads, and a representative write persists across a restart. Then deploy against the original volume using the Compose instructions. Keep the prior image and backup until those same checks pass on the upgraded instance. Restore the backup as part of rollback if writes made after cutover should be discarded.

Proceed with cutover once the API suite, existing-database compatibility checks, Vite builds, and Compose smoke test pass. Run the optional sample seed only for an existing account that should receive fictional data.
