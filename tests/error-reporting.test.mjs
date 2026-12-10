import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("Ruby error reporter tests pass", { timeout: 20_000 }, () => {
  const result = spawnSync("bundle", ["exec", "ruby", "tests/error_reporter_test.rb"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  assert.equal(result.error, undefined, output);
  assert.equal(result.status, 0, output);
});
