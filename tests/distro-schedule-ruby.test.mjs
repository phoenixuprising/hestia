import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

test("Ruby resolves occurrences and preserves booked meals on schedule edits", { timeout: 20_000 }, async () => {
  const { stdout } = await promisify(execFile)("bundle", ["exec", "ruby", "tests/support/distro_schedule_contract.rb"]);
  assert.match(stdout, /Distro schedule contract passed/);
});
