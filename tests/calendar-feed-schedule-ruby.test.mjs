import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

test("Ruby normalizes bounded offline calendar schedules with privacy and recurrence coverage", { timeout: 20_000 }, async () => {
  const { stdout, stderr } = await promisify(execFile)("bundle", ["exec", "ruby", "tests/calendar_feed_schedule_test.rb"]);
  assert.match(stdout, /0 failures, 0 errors/);
  assert.equal(stderr, "");
});
