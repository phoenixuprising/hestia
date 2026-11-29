# Database deployment and maintenance

Hestia supports SQLite (the default) and PostgreSQL 17. The database contains account and membership data, password/token hashes, and server-readable plaintext messages, activities, profiles, and circle settings. There is no end-to-end content encryption. Database backups and transfer files are private data, not public demo artifacts. Never commit them or put them under `public/`.

**Fresh plaintext database required.** This version rejects older encrypted schemas, previous migration markers, and unversioned application tables without converting or deleting them. Preserve existing databases, backups, and browser keys and configure a separate empty database/schema/volume. Do not delete a live database to make startup succeed. A live reset or content conversion requires separate operator approval.

Changing the backend does **not** move existing data. Use the explicit offline export/import procedure below only between matching plaintext versions.

## Default: SQLite on a persistent volume

`docker compose up -d --build` uses the unchanged single-app [`compose.yaml`](../compose.yaml). The app creates `/data/common-ground.sqlite` on its first start. The `circle-data` named volume persists the database across container replacement and image upgrades. Do not use `docker compose down -v` unless you intentionally want to delete that data.

From source, the default is `data/common-ground.sqlite`; `DB_PATH` selects another file. The app creates its parent directory. Keep the file and its parent directory private, on local durable storage, and writable by the app's UID (1000 in the image). SQLite's WAL and shared-memory sidecars belong beside the database. Do not put an actively written SQLite database on a network filesystem or share it across hosts.

## PostgreSQL Compose example

[`compose.postgresql.yaml`](../compose.postgresql.yaml) is a **standalone alternative**, not an override to merge with `compose.yaml`:

```sh
docker compose -f compose.postgresql.yaml up -d --build
```

Before starting it, provision two **different** passwords in private files outside this repository through your secret manager. Set `HESTIA_POSTGRES_PASSWORD_FILE` to the application password file and `HESTIA_POSTGRES_ADMIN_PASSWORD_FILE` to the PostgreSQL administrator password file. These variables contain paths, not passwords. Do not paste passwords into shell commands, Compose YAML, `.env`, image build arguments, or logs.

The files must be readable by the container processes. Local Compose file-backed secrets are bind mounts: `uid`, `gid`, and `mode` overrides do not fix host-file permissions. One option is to keep the source files in a host directory restricted to its owner (`0700`), with read permissions on the files that allow the container UIDs to read the mounted files. Keep the containing directory inaccessible to other host users. Confirm this works with your Docker platform and secret manager before deployment; do not make a home or repository directory world-readable to fix a secret mount.

On a **new empty** PostgreSQL volume, the initialization script creates the `hestia` database and a non-superuser `hestia` login. Only PostgreSQL receives the administrator secret. The app receives the application secret as `/run/secrets/hestia_password`, reads it directly, and does not require a password-bearing URL. Database data persists in `postgres-data`; the app does not need a SQLite volume. PostgreSQL has no host-published port. This example disables database TLS only for the private, same-host Compose network; restrict access to that network. Use verified TLS for a database across a network or an untrusted host.

PostgreSQL initialization variables and scripts apply only to a new volume. Replacing a password file does **not** change an existing database role's password. Rotate role passwords using your database administrator's supported procedure and update the mounted app secret together, then restart the app. Never delete a database volume just to apply a changed password.

## An existing PostgreSQL service

Have its administrator create a dedicated database and a dedicated non-superuser login that owns Hestia's schema. Hestia needs to create and alter its own tables, indexes, and constraints during startup, not administer other databases or roles. Use a separate schema/database, rather than mixing unrelated application tables into Hestia's schema.

Set these in the app service's deployment environment (or your process manager when running from source):

```text
DB_ADAPTER=postgresql
PGHOST=db.example.org
PGPORT=5432
PGDATABASE=hestia
PGUSER=hestia
PGPASSWORD_FILE=/run/secrets/hestia_password
PGSSLMODE=verify-full
PGSSLROOTCERT=/run/config/database-ca.pem
```

Mount the password file read-only and ensure the app can read it. The file may end with one LF or CRLF; other password bytes, including spaces, are preserved. `PGPASSWORD` is also supported for secret-manager environment injection, but avoid it when command inspection or container environment inspection would expose it. Supplying both password sources is rejected.

`PGSCHEMA` defaults to `public`; the chosen schema must already exist and be owned by the application role. `PGSSLMODE` defaults to `verify-full`, which checks the certificate chain and server hostname. `PGSSLROOTCERT` supplies a trusted CA file when needed. Use the database provider's CA and hostname, not `sslmode=disable` to bypass a connection error. Connection establishment and database lock waits are bounded to five seconds. `DB_POOL` defaults to 5 and must be positive.

`DB_ADAPTER` accepts only `sqlite3` or `postgresql`; unset means SQLite. `DB_PATH` has no effect on PostgreSQL. `DATABASE_URL` and Rails' environment-specific database URLs are deliberately unsupported, so they cannot silently override the selected adapter or mix credentials into a URL. Remove those variables and use the settings above. Run `bin/seed` with the same backend and connection settings as the app.

## Schema changes and transactional writes

Startup applies migrations inside the same exclusive write transaction used by application mutations. Fresh databases initialize the distinct `001_plaintext` baseline; compatible plaintext installations reopen idempotently. Encrypted or unversioned installations are refused before application-schema/data changes. The initial schemas are [`db/schema.sql`](../db/schema.sql) (SQLite strict tables and JSON checks) and [`db/schema.postgresql.sql`](../db/schema.postgresql.sql) (equivalent PostgreSQL constraints and 64-bit timestamps). Applied versions are recorded in `hestia_schema_migrations`.

Future additive migrations go in `db/migrate/NNN_description.sql`, in lexical order, starting after `001_plaintext`. Use portable SQL accepted by both engines; use `BIGINT` for millisecond timestamps and quote case-sensitive aliases. Do not modify already-applied migrations. Startup serializes concurrent Hestia migrators; a failed migration rolls back its SQL and version record. Back up before upgrading. Startup rejects migration versions unknown to the running code; downgrading code against a newer schema is not a supported migration procedure.

SQLite uses `BEGIN IMMEDIATE` for writes. PostgreSQL acquires a database-wide, transaction-scoped advisory lock before any application write, then uses read-committed isolation. That intentionally preserves the existing single-writer read/check/write semantics across processes: last-place signups, invitation redemption, membership removal, and workspace updates cannot overwrite one another. Circle views use a consistent read snapshot. PostgreSQL support is not a claim of horizontal-write scalability. Direct SQL writers must not bypass Hestia's transaction protocol; stop all writers for maintenance.

## Back up and restore

Keep backups encrypted with restricted access, preferably on a different host/storage system. All content in this version is server-readable; the backup tool does not encrypt it. Preserve deployment settings, utility manifests, and secret references separately; do not embed live credentials in backup scripts. Preserve browser keys from older encrypted installations separately; this version neither consumes nor converts them.

### SQLite

For the simplest consistent backup, stop **all** Hestia app processes using the database, then copy/archive the persistent volume, including any WAL sidecars. Do not copy only the live `.sqlite` file while writers are active. SQLite's online backup API or CLI `.backup` is an alternative when an appropriate SQLite client is already available; the runtime image does not promise to ship that CLI. A private logical `bin/database export` snapshot is also available for small installations.

Restore into a **separate** stopped instance/volume first, preserve file ownership/permissions, then start the same application version and verify sign-in, circle access, publications, commitments, and readable private messages/activities. An older encrypted backup requires its original compatible application version and keys, not this version. Do not overwrite a live database with a backup. Retain the original until the recovery has been verified.

### PostgreSQL

Use your provider's supported snapshots/PITR or PostgreSQL `pg_dump`/`pg_restore`, from tools compatible with the server version. Use a private `.pgpass`, a mounted secret, or your provider's credential flow; never put a password in a connection URI or command argument. For example, with connection settings and private credential lookup already configured:

```sh
umask 077
pg_dump --format=custom --file=/private/backups/hestia.dump
```

A normal dump is transactionally consistent while Hestia runs. Include roles/grants and recovery configuration in the database administrator's separate backup plan. Restore into a fresh database with the intended owner and verify it before switching traffic; do not use destructive `pg_restore --clean` against the running instance. The database tools are not bundled into the Hestia app image.

## Supported transfer between backends

This is a **planned maintenance export/import**, not automatic backend switching, live replication, or a zero-downtime migration. Use the **same Hestia code version** at source and destination. The tool loads the snapshot into memory, so this procedure targets the small instances Hestia currently supports.

1. Make and verify a native backup of the source. Stop **every** app process and other writer using it. Keep the source configuration and volume/database intact for rollback. Do not complete first-run setup on the destination.
2. Export to a new private path with the source connection settings:

   ```sh
   bin/database export /private/transfers/hestia-transfer.json
   ```

   In default Compose, with the app stopped:

   ```sh
   docker compose run --rm --no-deps app bin/database export /data/hestia-transfer.json
   ```

   The named volume keeps that private transfer file. Copy it through a secure administrator-controlled channel into the destination, or mount its parent directory read-only for import. No host directory is mounted automatically by the command. Avoid shell redirection of database contents into terminal history or logs.
3. Provision a fresh destination SQLite path or PostgreSQL database/schema and configure its connection. Run the same version's `bin/database import /private/transfers/hestia-transfer.json` with **destination** settings. The tool initializes the destination schema but rejects any existing application rows. It verifies the migration versions, complete table set, columns, and row shapes, inserts in foreign-key order, and commits all rows in one transaction. A constraint error rolls back the entire import. There is no force/overwrite option.
4. Export the destination to another private file and compare the stored values/counts through an administrator-controlled tool; row order can differ by backend. Start the destination alone and verify sign-in, organizer/member access, private messages/activities, publications, and signup capacity. Password verifiers, session and invitation hashes, IDs, timestamps, and plaintext content transfer unchanged. This does not decrypt older content; older encrypted exports are rejected because their migration versions/tables differ. Utility manifests, deployment secrets, and certificates are **not** in the database transfer.
5. Switch traffic only after verification, with the source kept stopped. If verification fails **before** destination writes are accepted, stop the destination and resume the unchanged source. Once users write to the new destination, the old source is stale: do not switch back without another planned transfer/reconciliation. Retain the source backup under your retention policy and securely dispose of temporary exports when no longer needed.

The export command exclusively creates a new file with mode `0600` and refuses to replace an existing path. It prints only a completion message, not row contents or credentials. Treat partial files from failed exports as sensitive and unusable. Exports are not encrypted by the tool and contain all data in the selected Hestia schema, so protect them like native database backups.

## Test both engines

`npm test` defaults to a new temporary SQLite database, regardless of a developer's normal app configuration. PostgreSQL tests use a new random `hestia_test_*` schema per test and drop only that schema afterward. Point them at a **disposable test database** using a test role allowed to create schemas; never provide a production connection:

```sh
TEST_DB_ADAPTER=postgresql PGHOST=127.0.0.1 PGDATABASE=hestia_test PGUSER=hestia_test PGSSLMODE=disable npm test
```

Provide test credentials through the same private secret mechanism if required. The same access, basic-login/plaintext-content, publication, invitation, persistence/restart, and concurrent slot/event capacity assertions run on both engines. Backend tests also cover parameter binding, 64-bit timestamps, foreign keys, JSON checks, write/DDL rollback, unchanged rejection of old encrypted/unversioned installations, idempotent plaintext startup, unknown-migration refusal, four-process read/modify/write contention, transfer refusal/rollback, and (on the PostgreSQL run) a SQLite → PostgreSQL → SQLite round trip with fixtures in every application table.
