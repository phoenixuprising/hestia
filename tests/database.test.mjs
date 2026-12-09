import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { testDatabase } from "./support/database.mjs";

const exec = promisify(execFile);
const transferSnapshot = `require_relative "config/application"
Rails.application.initialize!
StorageEncryption.prepare!
puts JSON.generate(StorageEncryption.import(File.binread(ARGV.fetch(0))))`;
const sealTransfer = `require_relative "config/application"
Rails.application.initialize!
StorageEncryption.prepare!
File.write(ARGV.fetch(0), StorageEncryption.export(JSON.parse(ARGV.fetch(1))))`;

async function readSnapshot(file, env) {
  const { stdout } = await exec("bundle", ["exec", "ruby", "-e", transferSnapshot, file], { env });
  return JSON.parse(stdout);
}

test("backend schema, bound parameters, rollback, and lossless guarded transfer", { timeout: 40000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-database-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = await testDatabase(t, dir);
  const run = (args, env = source.env) => exec("bundle", ["exec", "ruby", ...args], { env });
  await run(["tests/support/database_contract.rb"]);
  await Promise.all(Array.from({ length: 4 }, () => run(["tests/support/database_concurrency.rb", "increment"])));
  await run(["tests/support/database_concurrency.rb", "verify"]);
  const snapshot = path.join(dir, "transfer.enc");
  await source.snapshot(snapshot);
  assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
  const before = await readFile(snapshot, "utf8");
  assert.match(before, /^v1\./);
  assert.ok(!before.includes("fixture-owner"));
  const contents = await readSnapshot(snapshot, source.env);
  assert.ok(contents.tables.users.rows.length > 0);
  await assert.rejects(source.snapshot(snapshot), /already exists/);
  assert.equal(await readFile(snapshot, "utf8"), before);
  await assert.rejects(run(["bin/database", "import", snapshot]), /Destination must be empty/);

  const destinationDir = path.join(dir, "destination");
  const destination = await testDatabase(t, destinationDir, source.env.DB_ADAPTER, source.env.HESTIA_STORAGE_KEY_FILE);
  await run(["bin/database", "import", snapshot], destination.env);
  const copied = path.join(dir, "copied.enc");
  await destination.snapshot(copied);
  const normalize = value => Object.fromEntries(Object.entries(value.tables).map(([table, entry]) =>
    [table, { ...entry, rows: entry.rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) }]));
  assert.deepEqual(normalize(await readSnapshot(copied, destination.env)), normalize(contents));

  const invalid = structuredClone(contents);
  invalid.tables.members.rows[0][1] = "nonexistent-fixture-user";
  const broken = path.join(dir, "broken.enc");
  await run(["-e", sealTransfer, broken, JSON.stringify(invalid)]);
  const wrongKey = await testDatabase(t, path.join(dir, "wrong-key"));
  await assert.rejects(run(["bin/database", "import", snapshot], wrongKey.env), /could not be unlocked/);
  const empty = await testDatabase(t, path.join(dir, "empty"), source.env.DB_ADAPTER, source.env.HESTIA_STORAGE_KEY_FILE);
  const tampered = path.join(dir, "tampered.enc");
  await writeFile(tampered, before.slice(0, 3) + (before[3] === "A" ? "B" : "A") + before.slice(4));
  await assert.rejects(run(["bin/database", "import", tampered], empty.env), /could not be unlocked/);
  await assert.rejects(run(["bin/database", "import", broken], empty.env), /No import was committed/);
  const emptySnapshot = path.join(dir, "empty.enc");
  await empty.snapshot(emptySnapshot);
  assert.ok(Object.values((await readSnapshot(emptySnapshot, empty.env)).tables).every(table => table.rows.length === 0));
});

test("SQLite to PostgreSQL and back preserves every stored value", { timeout: 40000, skip: process.env.TEST_DB_ADAPTER !== "postgresql" }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-cross-backend-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sqlite = await testDatabase(t, path.join(dir, "source"), "sqlite3");
  const postgres = await testDatabase(t, path.join(dir, "postgres"), "postgresql", sqlite.env.HESTIA_STORAGE_KEY_FILE);
  const restored = await testDatabase(t, path.join(dir, "restored"), "sqlite3", sqlite.env.HESTIA_STORAGE_KEY_FILE);
  const run = (args, env) => exec("bundle", ["exec", "ruby", ...args], { env });
  await run(["tests/support/database_contract.rb"], sqlite.env);
  const original = path.join(dir, "original.enc");
  const middle = path.join(dir, "postgres.enc");
  const final = path.join(dir, "restored.enc");
  await sqlite.snapshot(original);
  await run(["bin/database", "import", original], postgres.env);
  await postgres.snapshot(middle);
  await run(["bin/database", "import", middle], restored.env);
  await restored.snapshot(final);
  const originalData = await readSnapshot(original, sqlite.env);
  assert.deepEqual(await readSnapshot(middle, postgres.env), originalData);
  assert.deepEqual(await readSnapshot(final, restored.env), originalData);
});
