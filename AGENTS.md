# Hestia

Hestia is a privacy-first, self-hostable platform for mutual aid. Treat data minimization and least privilege as design requirements. Use synthetic people, events, and messages in tests and screenshots. Keep credentials, recovery material, invitations, databases, and backups out of source control.

## Visibility and participation

These are requirements for future development.

- Apply a per-resource visibility setting to each shared listing. Guests can view public listings, including from direct links, the aid board, and the calendar. Circle-only listings require the appropriate circle membership.
- Prefer public visibility for new events, cooking shifts, meal plans, and fundraiser summaries. Default household requests and rides to circle-only. Keep contact details, private notes, and attendee identities out of public views. Preserve resource visibility and access when changing how listings are stored.
- Make signup policy independent of listing visibility. Where a public event permits guest registration, collect a name and party size. Signed-in participants can use their profile on the same event. Account-required events enforce sign-in. Both registration paths share the same capacity checks. Confirm account enrollment and membership eligibility for account-required public events before implementing open enrollment.

## Account support

These are requirements for future development.

- Keep instance account support separate from circle membership and organizer privileges. Grant narrow operations such as initiating account recovery and revoking sessions. Content access comes from the person's own circle role and the listing's visibility.
- Have account holders complete recovery with a recovery method they control. Design the reset flow so support staff cannot sign in as the account holder.
- Share authorization logic across the web UI, public pages, API, and MCP. Check access to the specific resource on every request and keep private information out of responses, logs, and notifications.

## Extensions and MCP

- Build a versioned, scoped API so independently deployed utilities can integrate with shared data and workflows. Current bundled utilities use validated JSON manifests and shared workflows. Keep them working while evaluating extensions with their own behavior.
- Treat MCP as part of the core. An MCP connection acts on behalf of a user within the permission grant for that connection. Tool discovery should list only actions the user can perform within the approved scope. Recheck live permissions for the target circle and resource on every invocation, including calls made from cached tool lists.
- Preserve the same privacy limits for plugin service credentials. Scope each integration to the circles, resources, and actions it needs.

## Messaging

- Open design task. Decide how to provide end-to-end encryption for all messaging. Evaluate group key management, recovery, and multi-device access so access to server storage does not reveal message contents.
- Hestia stores message contents in SQLite and checks circle membership before granting access.

## AI-generated images

- Embed a visible, legible-at-displayed-size watermark in every AI-generated image itself: `AI generated` in the bottom-right corner and at least two diagonal `temp. demo image` watermarks. UI overlays and captions do not count.

## Development

- Rails serves the JSON API and Vite builds the frontend.
- Ruby was chosen primarily for readability. Keep request handling, domain rules, and database operations easy to follow. See [Architecture](docs/architecture.md).
- Use Ruby 3.4.9, Bundler, and Node.js 24 or newer. Install dependencies with `bundle install` and `npm ci`. Run `npm test` to verify the self-hosted server. Run `npm run build:demo` when changing the browser app or demo packaging.
