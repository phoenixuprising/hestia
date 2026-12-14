import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

test("calendar preview HTTP authorization, privacy and error handling work offline", { timeout: 30_000 }, async () => {
  const { stdout } = await promisify(execFile)("bundle", ["exec", "ruby", "tests/calendar_feed_http_test.rb"]);
  assert.match(stdout, /0 failures, 0 errors/);
});
