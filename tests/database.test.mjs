import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { testDatabase } from "./support/database.mjs";

const exec = promisify(execFile);

test("backend schema, bound parameters, rollback, and lossless guarded transfer", { timeout: 40000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-database-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = await testDatabase(t, dir);
  const run = (args, env = source.env) => exec("bundle", ["exec", "ruby", ...args], { env });
  await run(["tests/support/database_contract.rb"]);
  await Promise.all(Array.from({ length: 4 }, () => run(["tests/support/database_concurrency.rb", "increment"])));
  await run(["tests/support/database_concurrency.rb", "verify"]);
  const snapshot = path.join(dir, "transfer.json");
  await source.snapshot(snapshot);
  assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
  const before = await readFile(snapshot, "utf8");
  const contents = JSON.parse(before);
  assert.ok(contents.tables.users.rows.length > 0);
  await assert.rejects(source.snapshot(snapshot), /already exists/);
  assert.equal(await readFile(snapshot, "utf8"), before);
  await assert.rejects(run(["bin/database", "import", snapshot]), /Destination must be empty/);

  const destinationDir = path.join(dir, "destination");
  const destination = await testDatabase(t, destinationDir);
  await run(["bin/database", "import", snapshot], destination.env);
  const copied = path.join(dir, "copied.json");
  await destination.snapshot(copied);
  const normalize = value => Object.fromEntries(Object.entries(value.tables).map(([table, entry]) =>
    [table, { ...entry, rows: entry.rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) }]));
  assert.deepEqual(normalize(JSON.parse(await readFile(copied, "utf8"))), normalize(contents));

  const invalid = structuredClone(contents);
  invalid.tables.members.rows[0][1] = "nonexistent-fixture-user";
  const broken = path.join(dir, "broken.json");
  await writeFile(broken, JSON.stringify(invalid), { mode: 0o600 });
  const empty = await testDatabase(t, path.join(dir, "empty"));
  await assert.rejects(run(["bin/database", "import", broken], empty.env), /No import was committed/);
  const emptySnapshot = path.join(dir, "empty.json");
  await empty.snapshot(emptySnapshot);
  assert.ok(Object.values(JSON.parse(await readFile(emptySnapshot, "utf8")).tables).every(table => table.rows.length === 0));
});

test("SQLite to PostgreSQL and back preserves every stored value", { timeout: 40000, skip: process.env.TEST_DB_ADAPTER !== "postgresql" }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-cross-backend-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sqlite = await testDatabase(t, path.join(dir, "source"), "sqlite3");
  const postgres = await testDatabase(t, path.join(dir, "postgres"), "postgresql");
  const restored = await testDatabase(t, path.join(dir, "restored"), "sqlite3");
  const run = (args, env) => exec("bundle", ["exec", "ruby", ...args], { env });
  await run(["tests/support/database_contract.rb"], sqlite.env);
  const original = path.join(dir, "original.json");
  const middle = path.join(dir, "postgres.json");
  const final = path.join(dir, "restored.json");
  await sqlite.snapshot(original);
  await run(["bin/database", "import", original], postgres.env);
  await postgres.snapshot(middle);
  await run(["bin/database", "import", middle], restored.env);
  await restored.snapshot(final);
  assert.deepEqual(JSON.parse(await readFile(middle, "utf8")), JSON.parse(await readFile(original, "utf8")));
  assert.deepEqual(JSON.parse(await readFile(final, "utf8")), JSON.parse(await readFile(original, "utf8")));
});
