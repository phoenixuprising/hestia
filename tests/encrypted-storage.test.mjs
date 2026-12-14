import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { testDatabase } from "./support/database.mjs";

const exec = promisify(execFile);
for (const mode of ["fresh", "upgrade", "plaintext", "tracked", "untracked-encrypted", "empty-encrypted", "empty-unversioned", "unknown-version", "wrong-key", "missing-key"]) {
  test("encrypted baseline safely handles " + mode + " storage", { timeout: 15000 }, async t => {
    const dir = await mkdtemp(path.join(tmpdir(), "hestia-storage-guard-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const database = await testDatabase(t, dir);
    const { stdout } = await exec("bundle", ["exec", "ruby", "tests/support/encrypted_storage.rb", mode], {
      env: database.env, timeout: 12000
    });
    assert.match(stdout, /Encrypted storage contract passed/);
  });
}
