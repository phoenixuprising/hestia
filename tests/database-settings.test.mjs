import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);

test("database selection, TLS defaults, and secret-file configuration", async () => {
  await exec("bundle", ["exec", "ruby", "tests/support/database_settings_contract.rb"]);
});
