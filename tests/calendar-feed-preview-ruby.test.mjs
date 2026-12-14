import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

test("Ruby previews bounded offline calendar responses without exposing event data", { timeout: 20_000 }, async () => {
  const { stdout } = await promisify(execFile)("bundle", ["exec", "ruby", "tests/calendar_feed_preview_test.rb"]);
  assert.match(stdout, /0 failures, 0 errors/);
});

test("Ruby fetches calendar feeds with bounded offline SSRF and transport coverage", { timeout: 20_000 }, async () => {
  const { stdout } = await promisify(execFile)("bundle", ["exec", "ruby", "tests/calendar_feed_fetcher_test.rb"]);
  assert.match(stdout, /0 failures, 0 errors/);
});
