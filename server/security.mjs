import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { assert } from "../web/common/domain.mjs";

const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummy = "00".repeat(16) + "." + "00".repeat(64);
const attempts = new Map();
let runningHashes = 0;

export const opaqueToken = () => randomBytes(32).toString("base64url");
export const digest = value => createHash("sha256").update(value).digest("hex");

export function handleFrom(value) {
  const handle = typeof value === "string" ? value.trim().toLowerCase() : "";
  assert(/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(handle), 400, "Use 3–32 letters, numbers, periods, hyphens, or underscores for your username.");
  return handle;
}

export function passwordFrom(value, firstUse = false) {
  assert(typeof value === "string" && value.length <= 128 &&
    value.length >= (firstUse ? 12 : 1), 400, firstUse ? "Use a password with 12–128 characters." : "Enter your password.");
  return value;
}

async function deriveKey(password, salt) {
  assert(runningHashes < 4, 429, "Sign-in is busy. Try again shortly.");
  runningHashes++;
  try {
    return await derive(password, salt, 64, scryptOptions);
  } finally {
    runningHashes--;
  }
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  return salt.toString("hex") + "." + key.toString("hex");
}

export async function matchPassword(password, hash) {
  const [salt, key] = (hash || dummy).split(".");
  const actual = await deriveKey(password, Buffer.from(salt, "hex"));
  return timingSafeEqual(Buffer.from(key, "hex"), actual) && Boolean(hash);
}

export function tokensMatch(left, right) {
  return typeof left === "string" && timingSafeEqual(Buffer.from(digest(left)), Buffer.from(digest(right)));
}

export function throttle(key, limit, windowMs) {
  const now = Date.now();
  if (attempts.size > 2000) {
    for (const [oldKey, entry] of attempts) if (entry.until <= now) attempts.delete(oldKey);
    assert(attempts.size <= 2000 || attempts.has(key), 429, "Too many attempts. Try again later.");
  }
  let entry = attempts.get(key);
  if (!entry || entry.until <= now) {
    entry = { count: 0, until: now + windowMs };
    attempts.set(key, entry);
  }
  assert(entry.count < limit, 429, "Too many attempts. Try again later.");
  entry.count++;
}
