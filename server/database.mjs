import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase({ existing = false } = {}) {
  const databasePath = path.resolve(process.env.DB_PATH || "data/common-ground.sqlite");
  if (existing && !existsSync(databasePath)) {
    throw new Error("Database not found at " + databasePath + ". Start the app and complete setup first.");
  }
  if (!existing) mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
    db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
    transaction(db, () => {
      const columns = db.prepare("PRAGMA table_info(users)").all();
      if (!columns.some(column => column.name === "email")) db.exec("ALTER TABLE users ADD COLUMN email TEXT CHECK(email IS NULL OR length(email) <= 254)");
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function transaction(db, run) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = run();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
