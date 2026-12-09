# Database deployment and maintenance

Hestia supports SQLite (the default) and PostgreSQL. Rails encrypts private records before writing them and decrypts them for authorized requests. Database IDs, relationship indexes, token digests, expiry timestamps, and a public calendar date index remain visible in native database files. Use encrypted volumes or provider-managed database storage to protect the entire database, including indexes and database logs. [Security decisions](security-decisions.md#server-side-encryption-at-rest)

## Storage key and fresh database

Generate a storage key once for the new instance. Use a secret manager or a protected directory outside both the repository and the database volume. This example creates a new private directory for the key file.

```sh
umask 077
hestia_key_dir=$(mktemp -d "$HOME/hestia-keys.XXXXXXXX")
openssl rand -hex 32 > "$hestia_key_dir/storage.key"
export HESTIA_STORAGE_KEY_FILE="$hestia_key_dir/storage.key"
```

Reuse that path on every restart and keep a protected copy of the key in separate custody from the backups. Restoring the database requires the same key. For Compose, the file must be readable by the app container's UID 1000. For a source deployment, grant read access to the Rails service account. The key file accepts 64 hex characters with an optional line ending. Keep key material out of Git, image layers, and database snapshots.

Start on a separate empty SQLite file or volume, or an empty PostgreSQL schema. For SQLite Compose, use a new project name to provision a separate volume, for example `docker compose --project-name hestia-encrypted up -d --build` once the app's port is available. For a source deployment choose a new `DB_PATH`. Startup checks the key and refuses prior schemas. Use first-run setup to create the new instance.

## Default: SQLite on a persistent volume

`docker compose up -d --build` uses the single-app [`compose.yaml`](../compose.yaml). The app creates `/data/common-ground.sqlite` on its first start. The `circle-data` named volume persists the database across container replacement and image upgrades. Do not use `docker compose down -v` unless you intentionally want to delete that data.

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

Startup applies migrations inside the same exclusive write transaction used by application mutations. Fresh databases initialize the `001_encrypted` baseline. An existing encrypted database reopens after the storage key unlocks its verifier. The initial schemas are [`db/schema.sql`](../db/schema.sql) and [`db/schema.postgresql.sql`](../db/schema.postgresql.sql). Applied versions are recorded in `hestia_schema_migrations`.

Future additive migrations go in `db/migrate/NNN_description.sql`, in lexical order, starting after `001_encrypted`. Use portable SQL accepted by both engines; use `BIGINT` for millisecond timestamps and quote case-sensitive aliases. Do not modify already-applied migrations. Startup serializes concurrent Hestia migrators; a failed migration rolls back its SQL and version record. Back up before upgrading. Startup rejects migration versions unknown to the running code; downgrading code against a newer schema is not a supported migration procedure.

SQLite uses `BEGIN IMMEDIATE` for writes. PostgreSQL acquires a database-wide, transaction-scoped advisory lock before any application write, then uses read-committed isolation. That intentionally preserves the existing single-writer read/check/write semantics across processes: last-place signups, invitation redemption, membership removal, and workspace updates cannot overwrite one another. Circle views use a consistent read snapshot. PostgreSQL support is not a claim of horizontal-write scalability. Direct SQL writers must not bypass Hestia's transaction protocol; stop all writers for maintenance.

## Back up and restore

The logical export command encrypts the entire transfer including database metadata. Native snapshots and dumps retain encrypted application fields and expose database structure and indexes. Encrypt native copies separately and restrict access. Keep the storage key, deployment settings, and utility manifests outside the copy. Older browser-encrypted backups require their original software and browser keys.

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
   bin/database export /private/transfers/hestia-transfer.enc
   ```

   In default Compose, with the app stopped:

   ```sh
   docker compose run --rm --no-deps app bin/database export /data/hestia-transfer.enc
   ```

   The named volume keeps that private transfer file. Copy it through a secure administrator-controlled channel into the destination, or mount its parent directory read-only for import. No host directory is mounted automatically by the command. Avoid shell redirection of database contents into terminal history or logs.
3. Provision a fresh destination SQLite path or PostgreSQL database/schema. Configure `HESTIA_STORAGE_KEY_FILE` with the source key and run `bin/database import /private/transfers/hestia-transfer.enc` with **destination** connection settings. The tool authenticates the transfer, checks the schema and that application tables are empty, and inserts rows in a single transaction. A constraint error rolls back the import.
4. Start the destination alone and verify sign-in, organizer/member access, private messages/activities, publications, and signup capacity. The transfer retains encrypted row values, IDs, and indexes. Utility manifests, deployment secrets, and certificates travel separately.
5. Switch traffic only after verification, with the source kept stopped. If verification fails **before** destination writes are accepted, stop the destination and resume the unchanged source. Once users write to the new destination, the old source is stale: do not switch back without another planned transfer/reconciliation. Retain the source backup under your retention policy and securely dispose of temporary exports when no longer needed.

The export command creates a new file with mode `0600` and refuses to replace an existing path. It writes an authenticated encrypted envelope under a key derived from the storage key. Keep the key separate and restrict access to both. An interrupted export can leave an incomplete file, which fails authentication on import.

## Test both engines

`npm test` defaults to a new temporary SQLite database, regardless of a developer's normal app configuration. PostgreSQL tests use a new random `hestia_test_*` schema per test and drop only that schema afterward. Point them at a **disposable test database** using a test role allowed to create schemas; never provide a production connection:

```sh
TEST_DB_ADAPTER=postgresql PGHOST=127.0.0.1 PGDATABASE=hestia_test PGUSER=hestia_test PGSSLMODE=disable npm test
```

Provide test credentials through the same private secret mechanism if required. Tests generate temporary storage keys and cover authentication, publication, invitations, restarts, concurrent writes, missing and mismatched keys, older schema rejection, and encrypted transfer authentication and rollback. The PostgreSQL run also covers a SQLite → PostgreSQL → SQLite round trip.
