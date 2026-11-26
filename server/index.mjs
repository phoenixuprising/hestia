import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { builtins, validatePlugin } from "../web/common/plugins.mjs";
import {
  assert, changeWorkspace, circleInfo, newWorkspace, RequestError, textValue, workspaceView
} from "../web/common/domain.mjs";
import { digest, handleFrom, hashPassword, matchPassword, opaqueToken, passwordFrom, throttle, tokensMatch } from "./security.mjs";

import { openDatabase, transaction } from "./database.mjs";

process.umask(0o077);

const port = Number(process.env.PORT || 8080);
const bind = process.env.BIND_HOST || "127.0.0.1";
const origin = new URL(process.env.APP_ORIGIN || ("http://localhost:" + port));
const secure = origin.protocol === "https:";
if (origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password ||
    (!secure && (origin.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)))) {
  throw new Error("Set APP_ORIGIN to an HTTPS origin, or a loopback HTTP origin for local use.");
}
const cookieName = secure ? "__Host-cg_session" : "cg_session";
const webRoot = fileURLToPath(new URL("../web/", import.meta.url));
const pluginDirectory = process.env.PLUGIN_DIR || fileURLToPath(new URL("../plugins/", import.meta.url));
const plugins = builtins.map(plugin => ({ ...validatePlugin(plugin), defaultEnabled: true }));
if (existsSync(pluginDirectory)) {
  for (const name of readdirSync(pluginDirectory).filter(name => name.endsWith(".json") && !name.endsWith(".example.json")).sort()) {
    const manifestPath = path.join(pluginDirectory, name);
    if (!statSync(manifestPath).isFile()) continue;
    const plugin = validatePlugin(JSON.parse(readFileSync(manifestPath, "utf8")));
    if (plugins.some(candidate => candidate.id === plugin.id)) throw new Error("Duplicate plugin ID: " + plugin.id);
    plugins.push({ ...plugin, defaultEnabled: false });
  }
}

const db = openDatabase();

const clock = { id: randomUUID, now: () => new Date().toISOString() };
const day = 86400000;
const sessionDays = 14;
const inviteDays = 3;
const setupRequired = () => !db.prepare("SELECT 1 FROM users LIMIT 1").get();
const bootstrap = setupRequired() ? process.env.BOOTSTRAP_TOKEN || opaqueToken() : "";
if (bootstrap) {
  if (bootstrap.length < 24) throw new Error("BOOTSTRAP_TOKEN must be at least 24 characters.");
  if (!process.env.BOOTSTRAP_TOKEN) console.log("First-run setup code: " + bootstrap);
}

function sessionFor(req) {
  const token = (req.headers.cookie ?? "").split(";").map(item => item.trim())
    .find(item => item.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  return db.prepare(
    "SELECT users.id, users.handle, users.name, sessions.token FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token=? AND sessions.expires_at>?"
  ).get(digest(token), Date.now()) ?? null;
}

function setSession(res, id, previousToken) {
  const token = opaqueToken();
  transaction(db, () => {
    db.prepare("DELETE FROM sessions WHERE expires_at<=? OR token=?").run(Date.now(), previousToken ?? "");
    db.prepare("INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)").run(digest(token), id, Date.now() + day * sessionDays);
  });
  setSessionCookie(res, token, day * sessionDays / 1000);
}

function setSessionCookie(res, token, seconds) {
  res.setHeader("Set-Cookie",
    cookieName + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + seconds + (secure ? "; Secure" : "")
  );
}

function userView(id) {
  return {
    account: db.prepare("SELECT id,handle,name,email FROM users WHERE id=?").get(id),
    circles: db.prepare(
      "SELECT circles.id, circles.name, circles.time_zone AS timeZone, members.role " +
      "FROM members JOIN circles ON circles.id=members.circle_id WHERE members.user_id=? ORDER BY circles.name"
    ).all(id),
    needsSetup: false
  };
}

function createCircle(userId, info) {
  const id = randomUUID();
  db.prepare("INSERT INTO circles (id,name,time_zone,workspace) VALUES (?,?,?,?)")
    .run(id, info.name, info.timeZone, JSON.stringify(newWorkspace(plugins)));
  db.prepare("INSERT INTO members (circle_id,user_id,role) VALUES (?,?,'organizer')").run(id, userId);
  return id;
}

function memberOf(circleId, userId) {
  const row = db.prepare(
    "SELECT circles.*, members.role FROM circles " +
    "JOIN members ON members.circle_id=circles.id AND members.user_id=? WHERE circles.id=?"
  ).get(userId, circleId);
  assert(row, 404, "Circle not found.");
  return row;
}

function organizer(circle) {
  assert(circle.role === "organizer", 403, "Only organizers can manage the circle.");
}

function circleView(circle, memberId) {
  const members = db.prepare(
    "SELECT users.id, users.name, members.role FROM members " +
    "JOIN users ON users.id=members.user_id WHERE members.circle_id=? ORDER BY members.role DESC, users.name"
  ).all(circle.id);
  return {
    id: circle.id, name: circle.name, timeZone: circle.time_zone, role: circle.role,
    ...workspaceView(JSON.parse(circle.workspace), plugins, { id: memberId, role: circle.role }, members),
    invites: circle.role === "organizer" ? db.prepare(
      "SELECT id, role, expires_at AS expiresAt FROM invites " +
      "WHERE circle_id=? AND expires_at>? ORDER BY expires_at DESC"
    ).all(circle.id, Date.now()) : []
  };
}

function validInvite(code) {
  const token = textValue(code, 80, "Invite code", true);
  assert(/^[\w-]{43}$/.test(token), 400, "Enter a valid invitation code.");
  const invite = db.prepare("SELECT * FROM invites WHERE token=? AND expires_at>?").get(digest(token), Date.now());
  assert(invite, 400, "This invitation has expired or was already used.");
  return invite;
}

function useInvite(invite, userId) {
  assert(!db.prepare("SELECT 1 FROM members WHERE circle_id=? AND user_id=?").get(invite.circle_id, userId),
    409, "You already belong to this circle.");
  db.prepare("INSERT INTO members (circle_id,user_id,role) VALUES (?,?,?)").run(invite.circle_id, userId, invite.role);
  db.prepare("DELETE FROM invites WHERE id=?").run(invite.id);
  return invite.circle_id;
}

function emailFrom(value) {
  if (value === undefined || value === null) return null;
  assert(typeof value === "string" && value.length <= 320, 400, "Enter an email address of 254 characters or fewer.");
  const email = value.trim();
  if (!email) return null;
  assert(email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email), 400, "Enter a valid email address.");
  return email;
}

function newUser(handle, name, hash, email) {
  assert(!db.prepare("SELECT 1 FROM users WHERE handle=?").get(handle), 409, "That username is already in use.");
  const id = randomUUID();
  db.prepare("INSERT INTO users (id,handle,name,password,email) VALUES (?,?,?,?,?)").run(id, handle, name, hash, email);
  return id;
}

async function accountAction(res, session, input, action) {
  throttle("auth", 120, 60000);
  const handle = handleFrom(input.handle);
  throttle("handle:" + handle, 12, 15 * 60000);
  const password = passwordFrom(input.password, action !== "login");
  if (action === "login") {
    const user = db.prepare("SELECT id, password FROM users WHERE handle=?").get(handle);
    assert(await matchPassword(password, user?.password), 401, "Username or password is incorrect.");
    setSession(res, user.id, session?.token);
    return userView(user.id);
  }
  const name = textValue(input.name, 60, "Display name", true);
  const email = emailFrom(input.email);
  if (action === "setup") {
    assert(setupRequired() && bootstrap && tokensMatch(input.code, bootstrap), 403, "First-run setup requires the server's setup code.");
  } else {
    validInvite(input.code);
  }
  const hash = await hashPassword(password);
  const { userId, selectedCircle } = transaction(db, () => {
    if (action === "setup") assert(setupRequired(), 409, "First-run setup is already complete.");
    const invite = action === "register" ? validInvite(input.code) : null;
    const userId = newUser(handle, name, hash, email);
    const selectedCircle = invite ? useInvite(invite, userId) : createCircle(userId, circleInfo({ name: input.circleName, timeZone: input.timeZone }));
    return { userId, selectedCircle };
  });
  setSession(res, userId, session?.token);
  return { ...userView(userId), selectedCircle };
}

async function readJson(req) {
  assert(/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""), 415, "Expected a JSON request.");
  assert(Number(req.headers["content-length"] ?? 0) <= 32768, 413, "This request is too large.");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    assert(size <= 32768, 413, "This request is too large.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert(value && typeof value === "object" && !Array.isArray(value), 400, "Expected a JSON object.");
    return value;
  } catch {
    throw new RequestError(400, "Invalid JSON request.");
  }
}

function changeCircle(circleId, user, input, action, key) {
  return transaction(db, () => {
    const circle = memberOf(circleId, user.id);
    if (action === "change" && !key) {
      const workspace = JSON.parse(circle.workspace);
      const result = changeWorkspace(workspace, plugins, { id: user.id, role: circle.role }, input, clock);
      db.prepare("UPDATE circles SET workspace=? WHERE id=?").run(JSON.stringify(workspace), circleId);
      return { ...result, circle: circleView(memberOf(circleId, user.id), user.id) };
    }
    organizer(circle);
    if (action === "settings" && !key) {
      const info = circleInfo(input);
      db.prepare("UPDATE circles SET name=?,time_zone=? WHERE id=?").run(info.name, info.timeZone, circleId);
      return { ...userView(user.id), circle: circleView(memberOf(circleId, user.id), user.id) };
    }
    if (action === "invite" && !key) {
      assert(["member", "organizer"].includes(input.role), 400, "Choose an invitation role.");
      db.prepare("DELETE FROM invites WHERE expires_at<=?").run(Date.now());
      const { count } = db.prepare("SELECT count(*) AS count FROM invites WHERE circle_id=?").get(circleId);
      assert(count < 25, 409, "Revoke an outstanding invitation to create another one.");
      const code = opaqueToken();
      const expiresAt = Date.now() + day * inviteDays;
      db.prepare("INSERT INTO invites (id,token,circle_id,role,expires_at) VALUES (?,?,?,?,?)")
        .run(randomUUID(), digest(code), circleId, input.role, expiresAt);
      return { code, expiresAt, circle: circleView(circle, user.id) };
    }
    if (action === "revoke-invite" && key) {
      db.prepare("DELETE FROM invites WHERE circle_id=? AND id=?").run(circleId, key);
      return { circle: circleView(circle, user.id) };
    }
    if (action === "remove-member" && key) {
      assert(key !== user.id, 400, "An organizer cannot remove their own membership.");
      const member = db.prepare("SELECT role FROM members WHERE circle_id=? AND user_id=?").get(circleId, key);
      assert(member, 404, "Member not found.");
      const workspace = JSON.parse(circle.workspace);
      workspace.commitments = workspace.commitments.filter(item => item.member !== key);
      db.prepare("DELETE FROM members WHERE circle_id=? AND user_id=?").run(circleId, key);
      db.prepare("UPDATE circles SET workspace=? WHERE id=?").run(JSON.stringify(workspace), circleId);
      return { circle: circleView(memberOf(circleId, user.id), user.id) };
    }
    throw new RequestError(404, "API route not found.");
  });
}

async function api(req, res, parts) {
  const session = sessionFor(req);
  const [root, id, action, key] = parts;
  if (req.method === "GET") {
    if (root === "session" && parts.length === 1) {
      return session ? userView(session.id) : { account: null, circles: [], needsSetup: setupRequired() };
    }
    assert(session, 401, "Sign in to continue.");
    if (root === "circles" && parts.length === 2) return circleView(memberOf(id, session.id), session.id);
    throw new RequestError(404, "API route not found.");
  }
  assert(req.method === "POST", 405, "Method not allowed.");
  assert(req.headers.origin === origin.origin, 403, "Requests must come from this app's origin.");
  const input = await readJson(req);
  if (parts.length === 1 && ["login", "register", "setup"].includes(root)) {
    return accountAction(res, session, input, root);
  }
  assert(session, 401, "Sign in to continue.");
  if (root === "profile" && parts.length === 1) {
    assert(Object.keys(input).every(key => ["name", "email"].includes(key)) && Object.keys(input).length > 0, 400, "Only account settings can be changed.");
    const updates = [];
    const values = [];
    if (Object.hasOwn(input, "name")) { updates.push("name=?"); values.push(textValue(input.name, 60, "Display name", true)); }
    if (Object.hasOwn(input, "email")) { updates.push("email=?"); values.push(emailFrom(input.email)); }
    db.prepare("UPDATE users SET " + updates.join(",") + " WHERE id=?").run(...values, session.id);
    return userView(session.id);
  }
  if (root === "logout" && parts.length === 1) {
    db.prepare("DELETE FROM sessions WHERE token=?").run(session.token);
    setSessionCookie(res, "", 0);
    return { ok: true };
  }
  if (root === "accept-invite" && parts.length === 1) {
    throttle("invite:" + session.id, 12, 15 * 60000);
    const selectedCircle = transaction(db, () => useInvite(validInvite(input.code), session.id));
    return { ...userView(session.id), selectedCircle };
  }
  if (root === "circles" && parts.length === 1) {
    const selectedCircle = transaction(db, () => createCircle(session.id, circleInfo(input)));
    return { ...userView(session.id), selectedCircle };
  }
  if (root === "circles" && [3, 4].includes(parts.length)) return changeCircle(id, session, input, action, key);
  throw new RequestError(404, "API route not found.");
}

const mime = new Map([
  [".html", "text/html; charset=utf-8"], [".mjs", "text/javascript; charset=utf-8"], [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"], [".webp", "image/webp"], [".woff2", "font/woff2"]
]);

function staticFile(req, res, url) {
  assert(["GET", "HEAD"].includes(req.method), 405, "Method not allowed.");
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new RequestError(400, "Invalid path.");
  }
  const file = pathname === "/" ? path.resolve(webRoot, "index.html") : path.resolve(webRoot, "." + pathname);
  const type = mime.get(path.extname(file));
  assert(file.startsWith(webRoot) && type && existsSync(file) && statSync(file).isFile(), 404, "Page not found.");
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
  if (req.method === "HEAD") res.end();
  else createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

function json(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

const server = createServer({ requestTimeout: 20000, headersTimeout: 10000, maxHeaderSize: 16384 }, async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  if (secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  try {
    const url = new URL(req.url, origin.origin);
    if (url.pathname.startsWith("/api/")) {
      json(res, 200, await api(req, res, url.pathname.slice(5).split("/")));
    } else {
      staticFile(req, res, url);
    }
  } catch (error) {
    if (!(error instanceof RequestError)) console.error(error);
    if (!res.headersSent) json(res, error.status ?? 500, { error: error.status ? error.message : "The request could not be completed." });
    else res.end();
  }
});

server.listen(port, bind, () => console.log("Hestia listening at " + origin.origin));
