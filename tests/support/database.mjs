import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import path from "node:path";

const exec = promisify(execFile);

export async function testDatabase(t, dir, adapter = process.env.TEST_DB_ADAPTER ?? "sqlite3", keyFile) {
  if (!["sqlite3", "postgresql"].includes(adapter)) throw new Error("Unsupported TEST_DB_ADAPTER");
  const env = { ...process.env, DB_ADAPTER: adapter, DB_PATH: path.join(dir, "test.sqlite") };
  await mkdir(dir, { recursive: true });
  if (!keyFile) {
    keyFile = path.join(dir, "test-storage-key");
    await writeFile(keyFile, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  }
  env.HESTIA_STORAGE_KEY_FILE = keyFile;
  for (const name of ["DATABASE_URL", "DEVELOPMENT_DATABASE_URL", "TEST_DATABASE_URL", "PRODUCTION_DATABASE_URL"]) delete env[name];
  if (adapter === "postgresql") {
    if (!env.PGHOST || !env.PGDATABASE) throw new Error("PostgreSQL tests require an explicit PGHOST and PGDATABASE for a disposable test database");
    const schema = "hestia_test_" + crypto.randomUUID().replaceAll("-", "");
    await exec("bundle", ["exec", "ruby", "tests/support/schema.rb", "create", schema], { env });
    env.PGSCHEMA = schema;
    t.after(async () => {
      await exec("bundle", ["exec", "ruby", "tests/support/schema.rb", "drop", schema], { env });
    });
  }
  return {
    env,
    snapshot: async file => exec("bundle", ["exec", "ruby", "bin/database", "export", file], { env })
  };
}
