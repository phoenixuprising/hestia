import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { testDatabase } from "./support/database.mjs";

const exec = promisify(execFile);
test("plaintext activities and chat validate fields and reject obsolete crypto payloads", { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-plaintext-contract-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const database = await testDatabase(t, dir);
  const { stdout } = await exec("bundle", ["exec", "ruby", "tests/support/plaintext_contract.rb"], { env: database.env, timeout: 12000 });
  assert.match(stdout, /Plaintext validation contract passed/);
});
