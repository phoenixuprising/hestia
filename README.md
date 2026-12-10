# Hestia

Hestia is a self-hostable mutual aid workspace. A circle has a shared member list, aid board, and calendar. New activities use the same form and signup patterns across utilities. Link a menu to a cooking shift, a ride to an event, or any activity to another activity in the same circle.

| Utility | What members can do |
| --- | --- |
| Meal trains | Set a delivery window and claim or release individual dates |
| Events | Set capacity and RSVP |
| Cooking shifts | Post a kitchen shift, list volunteer spots, and sign up |
| Meal planning | Share menus, servings, and a recipe link from Mealie or another source |
| Fundraising | Set a USD goal and add, update, or withdraw pledges |
| Rides | Ask for a driver or offer passenger seats |

Hestia uses Ruby on Rails for its API, with SQLite by default or configurable PostgreSQL, and Vite to build the browser frontend. Readability is the primary reason for using Ruby. See the [architecture overview](docs/architecture.md).

## Public guides

Open **Documentation** or **AI usage** at the bottom of the app, including before signing in. The static guides are served at `/docs/` and `/docs/ai.html`; they need no account or JavaScript. The documentation landing page links to participant, organizer, and self-hosting operator guides, as well as the existing source documentation. The standalone demo includes the same public pages and relative navigation links.

## Run with Docker Compose

**Fresh database and storage key required.** Start with a separate empty database or volume. Startup rejects older schemas before making schema changes. Provision a key file once and keep it outside the project and database volume. [Storage key and restart setup](docs/database.md#storage-key-and-fresh-database)

Build and start the app from the project directory.

```sh
HESTIA_BUILD_REVISION="$(git rev-parse HEAD)" \
HESTIA_BUILD_REPOSITORY="$(git remote get-url origin)" \
docker compose up -d --build
docker compose logs app
```

Follow [first-run setup](#first-run-setup) using the code from `docker compose logs app`.

For a remote deployment, set `APP_ORIGIN` to the exact HTTPS origin people will visit, such as `https://aid.example.org`. Keep the default loopback port binding and point a TLS reverse proxy on the same host at `127.0.0.1:8080`. If your proxy runs in a container, connect it to the app’s private network and forward to the app service on port 8080.

```sh
APP_ORIGIN=https://aid.example.org \
HESTIA_BUILD_REVISION="$(git rev-parse HEAD)" \
HESTIA_BUILD_REPOSITORY="$(git remote get-url origin)" \
docker compose up -d --build
```

## Storybook UI previews

The production catalog is available at `/storybook/`. A request to `/storybook` redirects to the canonical `/storybook/` path; there is no `/storybook-demo` alias. Its Docker build generates a CSP manifest from the final static HTML, and Rails enables its document-specific CSP only when both document digests match the packaged manifest. Keep the manifest generator and final HTML in the same build stage.

Run the isolated visual component catalog with Node.js 24 or newer:

```sh
npm ci
npm run storybook
```

The server binds to `127.0.0.1` (port 6006 by default). Build static previews with `npm run build:storybook`; output goes to ignored `storybook-static/`. These synthetic, isolated visuals use existing UI helpers and styles; they do not run app behavior or represent a deployable Hestia application.

## Run from source

Install Ruby 3.4.9, Bundler, and Node.js 24 or newer. Set `HESTIA_STORAGE_KEY_FILE` to your [storage key file](docs/database.md#storage-key-and-fresh-database), then build the frontend and start Rails with Puma.

```sh
bundle install
npm ci
npm run build
npm start
```

Follow [first-run setup](#first-run-setup) using the code printed in the terminal.

## Running version

The footer shows the build's short commit SHA and links to that exact full commit on GitHub. Source builds (`npm run build` and `npm run build:demo`) read `HEAD` and the `origin` repository from the checkout at build time. They do not describe later working-tree edits. Rebuild after changing source or switching revisions.

Container builds exclude `.git`, so pass `HESTIA_BUILD_REVISION` and `HESTIA_BUILD_REPOSITORY` as shown in the Compose commands above. A direct Docker build accepts the same names as `--build-arg` values. For a source archive or CI checkout without Git metadata, supply both variables when running the frontend build:

```sh
HESTIA_BUILD_REVISION=0123456789abcdef0123456789abcdef01234567 \
HESTIA_BUILD_REPOSITORY=https://github.com/phoenixuprising/hestia \
npm run build
```

Use the actual source commit, not the illustrative value above. The revision must be a full 40-character hexadecimal SHA. Repository origins must be credential-free `https://github.com/owner/repository` or `git@github.com:owner/repository` URLs; a `.git` suffix is removed and links always use HTTPS. Other hosts, credentials, query strings, fragments, and local paths are rejected. An explicit but incomplete or invalid pair does not fall back to the checkout.

The validated revision and repository are baked into the static HTML, including the standalone demo. Missing or invalid metadata displays **Version unknown** without a commit link. The deployed app does not inspect Git, read build variables, or contact GitHub to determine its version. GitHub is opened only when someone clicks the commit link, without a referrer.

## First-run setup

Open the app at `APP_ORIGIN`, which defaults to [http://localhost:8080](http://localhost:8080). Enter the first-run setup code, pick a username and password, and name your first circle. In **Circle settings**, create an invitation for a member or co-organizer. Each link can be redeemed once within three days.

## Appearance

After signing in, open **User Settings** with the gear beside **Sign out** in the workspace sidebar. The page lets you choose **Light**, **Dark**, or **System**; System is the default and follows live device/OS appearance changes. On supported accounts, edit your display name inline on the same page; your username is shown read-only. Appearance and palette controls are browser-only and do not change your account or circle.

Appearance is saved only in this browser's local storage for this instance, not in your account or circle. It also applies before sign-in. On a shared browser, the choice is shared by people using that browser profile; it does not follow you to another device. Blocked storage defaults to System; a change still applies for the current page and a message explains that it cannot be saved. Invalid saved values are treated as System.

The script-free documentation pages follow the OS preference, not the app's saved override. App and documentation palettes use the standard CSS `light-dark()` function (Chrome/Edge 123+, Firefox 120+, Safari 17.5+); older browsers without this feature are not supported by the appearance controls.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `APP_ORIGIN` | `http://localhost:8080` with Compose, `http://localhost:<PORT>` from source | Canonical origin for invite links, session cookie security, and same-origin checks |
| `APP_PORT` | `8080` | Host port published by Docker Compose |
| `PORT` | `8080` | Puma HTTP port when running from source |
| `BIND_HOST` | `127.0.0.1` | Puma listener address when running from source |
| `DB_ADAPTER` | `sqlite3` | Database backend: `sqlite3` or `postgresql` |
| `DB_PATH` | `/data/common-ground.sqlite` with Compose, `data/common-ground.sqlite` from source | SQLite file path; ignored by PostgreSQL |
| `HESTIA_STORAGE_KEY_FILE` | Required | Path to a private file containing a 32-byte storage key encoded as 64 hex characters. Compose mounts the file into Rails. |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` | `localhost`, `5432`, `hestia`, `hestia` | PostgreSQL connection settings |
| `PGPASSWORD_FILE` | Unset | Read PostgreSQL password from a mounted private file; `PGPASSWORD` is an alternative, not an additional source |
| `PGSSLMODE`, `PGSSLROOTCERT` | `verify-full`, unset | PostgreSQL TLS verification and optional trusted CA file |
| `PGSCHEMA`, `DB_POOL` | `public`, `5` | Existing PostgreSQL schema and connection pool size |
| `PLUGIN_DIR` | `plugins/` | Directory of utility manifests |
| `BOOTSTRAP_TOKEN` | Random at first start | Supply a setup code of at least 24 characters through a local secret or environment variable |

Default Docker Compose stores SQLite in the persistent `circle-data` volume. PostgreSQL deployments can use the standalone [Compose example](compose.postgresql.yaml) or an existing database service. See [Database deployment and maintenance](docs/database.md) for secret-file setup, storage, migrations, backups/restores, and the supported offline export/import procedure for switching backends. Changing `DB_ADAPTER` alone does not transfer data. `DATABASE_URL` is deliberately unsupported so it cannot override the selected backend.

### Optional private error reporting

Error reporting is off unless `ERROR_REPORTING_DSN` is supplied. See [error reporting setup](docs/error-reporting.md) for the opt-in GlitchTip overlay and two-step account/project setup. Keep all secrets in your deployment environment, never in this repository.

## Load sample data

After completing setup, run the seed command from the project directory with your username.

```sh
npm run seed -- your-username
```

With Docker Compose, run the seed command inside the app container.

```sh
docker compose exec app bin/seed your-username
```

Use the same database backend and connection settings for the seed command as for the app (including `DB_PATH` for SQLite or the PostgreSQL settings). Reload the app and choose **Northside Mutual Aid (Sample)** from the circle picker. The script makes your account the sample circle’s organizer and fills it with fictional people, linked activities, signups, pledges, and item-sharing listings from the browser demo. The sample enables Item sharing and includes an available drill and a checked-out ladder; normal new circles keep Item sharing disabled. Dates are calculated when you seed the circle. The fictional members have no sign-in credentials.

The command creates one sample circle per username. Rerunning it preserves the circle, including edits, original dates, and active loans. Existing sample circles are not automatically updated with new sample data.

## Data and access

- Accounts use a username, password, and display name. The app requires no email, phone number, or third-party identity.
- The server checks circle membership for every circle read or write. Organizers manage membership and enabled utilities. Members can edit or delete their own activities.
- Passwords are salted and hashed with scrypt. Sessions and invites use random tokens whose hashes are stored in the configured database. Cookies are HTTP-only, same-site, and secure at an HTTPS origin. [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Hestia encrypts private records and transfer files using an operator-held key. Rails decrypts content for authorized use. Database IDs, relationships, expiry timestamps, and public calendar dates remain visible in raw database copies, so use encrypted database storage and encrypt native backups as well. [Storage details](docs/security-decisions.md#server-side-encryption-at-rest)
- Signing in on another browser gives normal access without generating, exporting, transferring, or importing encryption keys. Passkey authentication and PRF-based encryption are deferred; no account recovery/reset feature is added.
- Removing a member revokes future app access, cancels outstanding invitations, and releases the member’s commitments. Their activities stay in the circle. Organizers can remove other activities, but item-sharing listings remain lender-managed. Fundraising displays aggregate pledges to the circle and each member’s own amount.
- The app makes no analytics or tracking requests. Recipe URLs are optional outbound links and load only when clicked. Fundraising tracks pledges, and members arrange payment separately.

This starter targets small circles on a single host. Keep a copy of account credentials in a password manager. Email-based account recovery is unavailable.

### Publish an activity

Organizers can open an activity, choose **Publish listing**, and enter a public title and optional summary, date, and time. Guests can open the public link or find the listing on the **Public board**. Dated listings also appear on the **Public calendar**.

Edit the public copy separately from the circle activity. Unpublishing it removes it from Hestia’s public pages. Removing the activity or disabling its utility also removes the public copy.

### Lend and borrow items

An organizer can enable **Item sharing** in **Utility directory**. Members can then list their own items with an item name, optional description, and optional borrowing instructions. No address or contact details are required.

Open a listing to see whether it is available and choose **Borrow item**. An item can have only one active borrower, including when members request it at the same time. The borrower or lender can choose **Mark returned** to make it available again. Returns identify the specific loan, so an old return action cannot release a newer loan. **Refresh availability** updates an open listing.

Only the lender can edit or remove the listing, including when another member is an organizer. A checked-out listing cannot be removed until its item is marked returned. Listings and loan details remain within the circle and cannot be published. Disabling the utility hides its listings without discarding active loans. Removing a borrower from the circle does not pretend a physical item was returned; its lender can still mark it returned. Returned loan details are not retained as history. If a lender leaves the circle, new borrowing is blocked and a current borrower can still mark the item returned. Departed lenders lose circle access; their listings are not automatically deleted or reassigned. Organizer cleanup or ownership transfer for these listings is not implemented.

Approval, due dates, reminders, and reservations are not part of this first version.

## Add a utility

The built-in **Item sharing** utility implements actual checkout and returns. For a separate example of a custom capacity-limited signup manifest, copy [plugins/tool-library.example.json](plugins/tool-library.example.json) to `plugins/tool-library.json`. Restart the server, then enable **Tool library** from **Utility directory**. The same manifest can be copied to other installations.

The manifest defines the fields and action shown in the utility. Rails validates declared fields, authorizes writes, and enforces signup rules; the browser renders private content only in the member workspace. Plugins are declarative JSON and run through the host’s existing workflows.

| Workflow | Fields required by the host | Behavior |
| --- | --- | --- |
| `list` | None | Shared records, with optional scheduling |
| `signup` | `capacity` of type `number` | Capacity-limited signups |
| `slots` | `date` and `endDate` of type `date` | One member per day in a window of up to 45 days |
| `pledge` | `goal` of type `money` | Totals and per-member pledges in USD |
| `lending` | None | One active borrower per item, lender-managed listings, lender/borrower returns, circle-only |

Use a unique lowercase `id`, a `name`, a `singular` label, an `about` description, an `icon`, a `tone`, a `workflow`, and a `fields` array. Participation workflows also require an `action` label. Field types include `text`, `textarea`, `date`, `time`, `number`, `money`, `url`, and `choice`. A choice field has an `options` array of strings. Add a `date` field with that exact ID to make an activity appear on the calendar. A `time` field adds the local start time. The [manifest validator](web/common/plugins.mjs) lists the supported icons, colors, and field constraints.

Each circle’s organizer controls which installed utilities are enabled. Disabling a utility hides its records and preserves them for re-enabling. Keep IDs and existing field meanings stable when updating a manifest.

## Development

```sh
npm test
npm run build:demo
```

The integration suite builds the Vite frontend and exercises the Rails API over HTTP. It defaults to isolated SQLite databases; [PostgreSQL test instructions](docs/database.md#test-both-engines) run the same suite against temporary schemas in a disposable test database. Rebuild with `npm run build` after editing the frontend or use `npm run build -- --watch` while Rails runs. The standalone build in `dist/` uses the shared sample fixtures and saves demo changes in the browser.
