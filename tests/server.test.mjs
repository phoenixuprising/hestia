import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { todayIn } from "../web/common/domain.mjs";
import { openDatabase } from "../server/database.mjs";

const exec = promisify(execFile);

const setupCode = "test-only-configured-bootstrap";
const password = "fixture password for tests only";
const timeZone = "America/Denver";

test("email migration upgrades legacy users atomically without losing users or sessions", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "common-ground-migration-"));
  const databasePath = path.join(dir, "legacy.sqlite");
  const db = new DatabaseSync(databasePath);
  const schema = readFileSync(new URL("../server/schema.sql", import.meta.url), "utf8")
    .replace(/  password TEXT NOT NULL,\n  email TEXT CHECK\(email IS NULL OR length\(email\) <= 254\)/, "  password TEXT NOT NULL");
  db.exec(schema);
  const token = "legacy-session-token";
  const digest = createHash("sha256").update(token).digest("hex");
  db.prepare("INSERT INTO users (id,handle,name,password) VALUES (?,?,?,?)").run("legacy-user", "legacy", "Legacy User", "hash");
  db.prepare("INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)").run(digest, "legacy-user", Date.now() + 60000);
  db.close();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const previousPath = process.env.DB_PATH;
  process.env.DB_PATH = databasePath;
  const upgraded = openDatabase();
  try {
    assert.ok(upgraded.prepare("PRAGMA table_info(users)").all().some(column => column.name === "email"));
    const user = upgraded.prepare("SELECT id,handle,name,email FROM users").get();
    assert.equal(user.id, "legacy-user");
    assert.equal(user.handle, "legacy");
    assert.equal(user.name, "Legacy User");
    assert.equal(user.email, null);
    assert.equal(upgraded.prepare("SELECT token,user_id FROM sessions").get().token, digest);
    assert.equal(upgraded.prepare("SELECT count(*) AS count FROM sessions").get().count, 1);
  } finally {
    upgraded.close();
    if (previousPath === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = previousPath;
  }
});

test("circle access, commitments, installed plugins, and persisted messages", { timeout: 20000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "common-ground-test-"));
  await copyFile(new URL("../plugins/tool-library.example.json", import.meta.url), path.join(dir, "tool-library.json"));
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  let child;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  };
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const start = async () => {
    child = spawn(process.execPath, ["server/index.mjs"], {
      env: { ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", APP_ORIGIN: origin,
        DB_PATH: path.join(dir, "test.sqlite"), PLUGIN_DIR: dir, BOOTSTRAP_TOKEN: setupCode },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let diagnostics = "";
    child.stderr.on("data", data => { diagnostics += data; });
    await Promise.race([
      new Promise(resolve => child.stdout.on("data", data => {
        if (String(data).includes("listening at")) resolve();
      })),
      once(child, "exit").then(() => { throw new Error("Test server stopped: " + diagnostics); })
    ]);
  };
  await start();

  async function api(route, { body, cookie, status = 200, site = origin } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    const options = body ? {
      method: "POST", headers: { ...headers, Origin: site, "Content-Type": "application/json" }, body: JSON.stringify(body)
    } : { headers };
    const res = await fetch(origin + "/api/" + route, options);
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return { ...data, cookie: res.headers.get("set-cookie")?.split(";")[0] };
  }

  assert.equal((await api("session")).needsSetup, true);
  const ownerInput = { code: setupCode, handle: "rowan", name: "Rowan", password, email: "rowan@example.test", circleName: "Neighborhood Circle", timeZone };
  await api("setup", { body: { ...ownerInput, code: "wrong" }, status: 403 });
  const setup = await api("setup", { body: ownerInput });
  const owner = setup.cookie;
  assert.equal(setup.account.email, "rowan@example.test");
  const base = "circles/" + setup.selectedCircle;

  const seed = handle => exec(process.execPath, ["server/seed.mjs", handle], {
    env: { ...process.env, DB_PATH: path.join(dir, "test.sqlite") }
  });
  await assert.rejects(seed("missing-user"), /No account with that username/);
  assert.equal((await api("session", { cookie: owner })).circles.length, 1);
  const newSeed = await seed("rowan");
  assert.match(newSeed.stdout, /Created Northside Mutual Aid/);
  const savedCircles = (await api("session", { cookie: owner })).circles;
  assert.equal(savedCircles.length, 2);
  const sample = savedCircles.find(circle => circle.name === "Northside Mutual Aid (Sample)");
  const sampleRoute = "circles/" + sample.id;
  const fixture = await api(sampleRoute, { cookie: owner });
  assert.equal(fixture.role, "organizer");
  assert.equal(fixture.members.length, 6);
  assert.equal(fixture.records.length, 6);
  assert.equal(fixture.messages.length, 3);
  const trainFixture = fixture.records.find(record => record.plugin === "meal-trains");
  assert.ok(trainFixture.data.date > todayIn(timeZone));
  assert.equal(trainFixture.progress.count, 2);
  assert.equal(fixture.records.find(record => record.plugin === "fundraising").progress.amount, 18500);
  const activity = fixture.records.find(record => record.plugin === "cooking");
  assert.equal(activity.progress.participants.length, 3);
  assert.ok(activity.progress.participants.every(id => fixture.members.some(member => member.id === id)));
  assert.ok(fixture.records.some(record => record.id === activity.related));
  await api(sampleRoute + "/change", { cookie: owner, body: { operation: "message.send", plugin: "messages", body: "Keep this edit." } });
  const rerun = await seed("rowan");
  assert.match(rerun.stdout, /already exists/);
  assert.equal((await api("session", { cookie: owner })).circles.length, 2);
  assert.equal((await api(sampleRoute, { cookie: owner })).messages.at(-1).body, "Keep this edit.");
  assert.equal((await api(base, { cookie: owner })).records.length, 0);

  await api("setup", { body: ownerInput, status: 403 });
  await api(base, { status: 401 });
  await api(base + "/invite", { cookie: owner, body: { role: "member" }, site: "http://example.org", status: 403 });
  const invite = await api(base + "/invite", { cookie: owner, body: { role: "member" } });
  const register = { code: invite.code, handle: "mara", name: "Mara", password };
  await api("register", { body: { ...register, email: "invalid" }, status: 400 });
  const joined = await api("register", { body: register });
  const member = joined.cookie;
  assert.equal(joined.account.email, null);
  await api("profile", { body: { name: "Mara Updated" }, status: 401 });
  await api("profile", { cookie: member, body: { name: "Mara Updated" }, site: "http://example.org", status: 403 });
  await api("profile", { cookie: member, body: { name: "   " }, status: 400 });
  await api("profile", { cookie: member, body: { name: "Mara Updated", handle: "rowan" }, status: 400 });
  await api("profile", { cookie: member, body: { name: "Mara Updated", userId: "rowan-id" }, status: 400 });
  await api("profile", { cookie: member, body: { email: "not-an-email" }, status: 400 });
  const updatedProfile = await api("profile", { cookie: member, body: { name: " Mara Updated ", email: "  mara@example.test  " } });
  assert.equal(updatedProfile.account.email, "mara@example.test");
  assert.equal(updatedProfile.account.name, "Mara Updated");
  assert.equal(updatedProfile.account.handle, "mara");
  const memberList = (await api(base, { cookie: owner })).members;
  assert.equal(memberList.find(item => item.id === updatedProfile.account.id).name, "Mara Updated");
  assert.ok(memberList.every(item => !Object.hasOwn(item, "email")));
  assert.equal((await api("profile", { cookie: member, body: { email: "new@example.test" } })).account.email, "new@example.test");
  assert.equal((await api("profile", { cookie: member, body: { email: "   " } })).account.email, null);
  await api("login", { body: { handle: "mara", password } });
  await api(sampleRoute, { cookie: member, status: 404 });
  await api("register", { body: { ...register, handle: "another" }, status: 400 });
  await api(base + "/invite", { cookie: member, body: { role: "member" }, status: 403 });

  const other = await api("circles", { cookie: member, body: { name: "Another circle", timeZone } });
  await api("circles/" + other.selectedCircle, { cookie: owner, status: 404 });
  await api("circles/" + other.selectedCircle + "/change", { cookie: owner, body: { operation: "message.send" }, status: 404 });

  const change = (body, cookie = owner, status = 200) => api(base + "/change", { body, cookie, status });
  const save = (plugin, title, data, extra = {}) => change({ operation: "record.save", plugin, title, data, ...extra });
  const train = await save("meal-trains", "Dinner delivery", { date: "2026-12-01", endDate: "2026-12-03" });
  const takeDate = { operation: "commitment.set", id: train.id, active: true, slot: "2026-12-01" };
  const doubleBooking = await Promise.all([
    fetch(origin + "/api/" + base + "/change", { method: "POST", headers: { Cookie: owner, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(takeDate) }),
    fetch(origin + "/api/" + base + "/change", { method: "POST", headers: { Cookie: member, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(takeDate) })
  ]);
  assert.deepEqual(doubleBooking.map(res => res.status).sort(), [200, 409]);
  for (const res of doubleBooking) await res.json();

  const plan = await save("meal-plans", "Soup for 20", { menu: "Soup", recipe: "https://mealie.example.org/recipes/soup" });
  const shift = await save("cooking", "Kitchen prep", { date: "2026-12-03", capacity: "1" }, { related: plan.id });
  const join = { operation: "commitment.set", id: shift.id, active: true };
  await change(join, member);
  await change(join, member);
  await change(join, owner, 409);
  const organizerView = await api(base, { cookie: owner });
  assert.deepEqual(organizerView.records.find(record => record.id === shift.id).progress.participants, [joined.account.id]);
  assert.equal(organizerView.records.find(record => record.id === shift.id).related, plan.id);
  assert.equal((await api(base, { cookie: member })).records.find(record => record.id === shift.id).progress.participants, undefined);

  const fund = await save("fundraising", "Coats", { goal: "350" });
  const pledge = await change({ operation: "commitment.set", id: fund.id, active: true, amount: "50.25" }, member);
  assert.equal(pledge.circle.records.find(record => record.id === fund.id).progress.mine, 5025);
  const fundProgress = (await api(base, { cookie: owner })).records.find(record => record.id === fund.id).progress;
  assert.equal(fundProgress.amount, 5025);
  assert.equal(fundProgress.mine, 0);

  const catalog = (await api(base, { cookie: owner })).plugins;
  assert.equal(catalog.find(plugin => plugin.id === "tool-library").enabled, false);
  const tool = { operation: "plugin.set", plugin: "tool-library", enabled: true };
  await change(tool, member, 403);
  await change(tool);
  const tools = await save("tool-library", "Loan a drill", { equipment: "16 V driver", capacity: "1" });
  assert.ok(tools.id);
  const hidden = await change({ ...tool, enabled: false });
  assert.ok(!hidden.circle.records.find(record => record.id === tools.id));
  assert.ok((await change(tool)).circle.records.find(record => record.id === tools.id));

  const post = { operation: "message.send", plugin: "messages", body: "A sample message for the circle." };
  const sent = await change(post, member);
  await change({ operation: "record.remove", id: train.id }, member, 403);
  await stop();
  await start();
  assert.equal((await api(base, { cookie: owner })).messages.find(item => item.id === sent.id).body, post.body);
  await api(base + "/remove-member/" + joined.account.id, { cookie: owner, body: {} });
  await api(base, { cookie: member, status: 404 });
  assert.equal((await api(base, { cookie: owner })).records.find(record => record.id === shift.id).progress.count, 0);
  const login = await api("login", { body: { handle: "rowan", password } });
  await api("logout", { cookie: login.cookie, body: {} });
  await api(base, { cookie: login.cookie, status: 401 });
});
