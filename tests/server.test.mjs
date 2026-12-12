import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { testDatabase } from "./support/database.mjs";
import { testFetch as fetch, testServer } from "./support/server.mjs";
import { addDays, todayIn } from "../web/common/display.mjs";

const exec = promisify(execFile);

const setupCode = "test-only-configured-bootstrap";
const password = "fixture password for tests only";
const timeZone = "America/Denver";

test("circle access, commitments, installed plugins, and persisted private activities", { timeout: 40000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "common-ground-test-"));
  await copyFile(new URL("../plugins/tool-library.example.json", import.meta.url), path.join(dir, "tool-library.json"));
  const largePlugin = { id: "large-form", name: "Large form fixture", singular: "Form", about: "Synthetic size regression",
    workflow: "list", tone: "mint", icon: "notebook",
    fields: Array.from({ length: 12 }, (_, index) => ({ id: "notes" + index, label: "Notes " + index, type: "textarea" })) };
  await writeFile(path.join(dir, "large-form.json"), JSON.stringify(largePlugin));
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  let server;
  t.after(async () => {
    try { await server?.stop(); } finally { await rm(dir, { recursive: true, force: true }); }
  });
  const database = await testDatabase(t, dir);
  server = testServer({ env: { ...database.env, PORT: String(port), BIND_HOST: "127.0.0.1", APP_ORIGIN: origin,
    PLUGIN_DIR: dir, BOOTSTRAP_TOKEN: setupCode } });
  const { start, stop } = server;
  await start();

  const home = await fetch(origin);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const asset = (await home.text()).match(/<script type="module"[^>]+src="([^"]+)"/)?.[1];
  assert.ok(asset);
  const script = await fetch(new URL(asset, origin));
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /javascript/);
  assert.ok((await script.text()).length > 0);

  const settings = await fetch(origin + "/user-settings");
  assert.equal(settings.status, 200);
  assert.equal(settings.headers.get("cache-control"), "no-store");
  const settingsShell = await settings.text();
  assert.match(settingsShell, /data-route="\{&quot;page&quot;:&quot;user-settings&quot;\}"/);
  assert.doesNotMatch(settingsShell, /data-action="user-settings"|data-form="profile"/);

  async function api(route, { body, cookie, status = 200, site = origin } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    const options = body ? {
      method: "POST", headers: { ...headers, Origin: site, "Content-Type": "application/json" }, body: JSON.stringify(body)
    } : { headers };
    const res = await fetch(origin + "/api/" + route, options);
    const text = await res.text();
    assert.ok(text, `${route}: empty HTTP ${res.status} response\n${server.diagnostics}`);
    const data = JSON.parse(text);
    assert.equal(res.status, status, JSON.stringify(data));
    return { ...data, cookie: res.headers.get("set-cookie")?.split(";")[0] };
  }

  assert.equal((await api("session")).needsSetup, true);
  const ownerInput = { code: setupCode, handle: "rowan", name: "Rowan", password, circleName: "Neighborhood Circle", timeZone };
  const setupInput = ownerInput;
  await api("setup", { body: { ...setupInput, code: "wrong" }, status: 403 });
  const setup = await api("setup", { body: setupInput });
  const owner = setup.cookie;
  const base = "circles/" + setup.selectedCircle;
  assert.equal(setup.circles[0].name, ownerInput.circleName);
  assert.equal(setup.account.name, ownerInput.name);
  assert.equal(setup.account.publicKey, undefined);
  await api("login", { body: { handle: "rowan", password: "wrong password" }, status: 401 });
  await api("login", { body: { handle: "rowan", password, publicKey: "obsolete" }, status: 400 });
  await api("circles", { cookie: owner, body: { name: "Fixture", timeZone, settings: {} }, status: 400 });
  await api(base + "/invite", { cookie: owner, body: { role: "member", packet: {} }, status: 400 });

  const seed = handle => exec("bin/seed", [handle], {
    env: database.env
  });
  await assert.rejects(seed("missing-user"), /No account with that username/);
  assert.equal((await api("session", { cookie: owner })).circles.length, 1);
  const newSeed = await seed("rowan");
  assert.match(newSeed.stdout, /Created Northside Mutual Aid/);
  const savedCircles = (await api("session", { cookie: owner })).circles;
  assert.equal(savedCircles.length, 2);
  const sample = savedCircles.find(circle => circle.name === "Northside Mutual Aid (Sample)");
  const sampleRoute = "circles/" + sample.id;
  const sampleBoard = await fetch(origin + "/" + sampleRoute + "/board");
  assert.equal(sampleBoard.status, 200);
  assert.match(await sampleBoard.text(), /data-route="\{&quot;page&quot;:&quot;board&quot;,&quot;circleId&quot;:&quot;sample-[a-f0-9-]+&quot;\}"/);
  const sampleActivity = await fetch(origin + "/" + sampleRoute + "/activities/rivera-meals");
  assert.equal(sampleActivity.status, 200);
  assert.match(await sampleActivity.text(), /data-route="\{&quot;page&quot;:&quot;activity&quot;,&quot;circleId&quot;:&quot;sample-[a-f0-9-]+&quot;,&quot;id&quot;:&quot;rivera-meals&quot;\}"/);
  assert.equal((await fetch(origin + "/circles/not-a-valid-circle/board")).status, 404);
  assert.equal((await fetch(origin + "/" + sampleRoute + "/activities/UPPER_invalid")).status, 404);
  const fixture = await api(sampleRoute, { cookie: owner });
  assert.equal(fixture.role, "organizer");
  assert.equal(fixture.members.length, 6);
  assert.equal(fixture.plugins.find(plugin => plugin.id === "item-sharing").enabled, true);
  assert.equal(fixture.records.length, 8);
  const sampleItems = fixture.records.filter(record => record.plugin === "item-sharing");
  assert.equal(sampleItems.length, 2);
  const drill = sampleItems.find(record => record.title === "Cordless drill and driver");
  const ladder = sampleItems.find(record => record.title === "Folding step ladder");
  assert.ok(drill);
  assert.ok(ladder);
  assert.equal(drill.progress.loan, null);
  assert.equal(ladder.progress.count, 1);
  assert.ok(drill.data.instructions);
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  for (const item of sampleItems) {
    assert.match(item.author, uuid);
    assert.ok(fixture.members.some(member => member.id === item.author));
    assert.notEqual(item.author, setup.account.id);
    if (item.progress.loan) {
      assert.match(item.progress.loan.id, uuid);
      assert.match(item.progress.loan.borrower, uuid);
      assert.notEqual(item.progress.loan.borrower, item.author);
      assert.ok(fixture.members.some(member => member.id === item.progress.loan.borrower));
      assert.equal(new Date(item.progress.loan.checkedOutAt).toISOString(), item.progress.loan.checkedOutAt);
      assert.ok(Date.parse(item.progress.loan.checkedOutAt) <= Date.now());
    }
  }
  const normalCircle = await api(base, { cookie: owner });
  assert.equal(normalCircle.canManage, true);
  assert.equal(normalCircle.members.find(person => person.id === setup.account.id).canRemove, false);
  assert.equal(normalCircle.plugins.find(plugin => plugin.id === "item-sharing").enabled, false);
  const trainFixture = fixture.records.find(record => record.plugin === "meal-trains");
  assert.ok(trainFixture.data.date > todayIn(timeZone));
  assert.equal(trainFixture.progress.count, 2);
  assert.equal(fixture.records.find(record => record.plugin === "fundraising").progress.amount, 18500);
  const activity = fixture.records.find(record => record.plugin === "cooking");
  assert.equal(activity.progress.participants.length, 3);
  assert.ok(activity.progress.participants.every(id => fixture.members.some(member => member.id === id)));
  assert.ok(fixture.records.some(record => record.id === activity.related));
  const sampleEdit = await api(sampleRoute + "/save-activity", { cookie: owner, body: {
    id: trainFixture.id, plugin: "meal-trains", title: trainFixture.title, description: "Preserve this user edit.",
    data: trainFixture.data
  } });
  assert.equal(sampleEdit.circle.records.find(record => record.id === trainFixture.id).description, "Preserve this user edit.");
  const borrowed = await api(sampleRoute + "/change", { cookie: owner,
    body: { operation: "loan.checkout", id: drill.id } });
  const ownerLoan = borrowed.circle.records.find(record => record.id === drill.id).progress.loan;
  assert.equal(ownerLoan.borrower, setup.account.id);
  await api(sampleRoute + "/change", { cookie: owner,
    body: { operation: "loan.return", id: ladder.id, loanId: ladder.progress.loan.id }, status: 403 });
  await api(sampleRoute + "/change", { cookie: owner,
    body: { operation: "record.remove", id: drill.id }, status: 403 });
  const rerun = await seed("rowan");
  assert.match(rerun.stdout, /already exists/);
  assert.equal((await api("session", { cookie: owner })).circles.length, 2);
  const seededCircle = await api(sampleRoute, { cookie: owner });
  assert.equal(seededCircle.records.find(record => record.id === trainFixture.id).description, "Preserve this user edit.");
  assert.deepEqual(seededCircle.records, borrowed.circle.records);
  assert.deepEqual(seededCircle.members, fixture.members);
  assert.deepEqual(seededCircle.records.find(record => record.id === drill.id).progress.loan, ownerLoan);
  assert.deepEqual(seededCircle.records.find(record => record.id === ladder.id).progress.loan, ladder.progress.loan);
  const expiredOrganizerInvite = await api(sampleRoute + "/invite", { cookie: owner, body: { role: "organizer" } });
  const expiredOrganizerId = expiredOrganizerInvite.circle.invites.find(item => item.role === "organizer").id;
  await exec("bundle", ["exec", "ruby", "-r", "./config/environment", "-e",
    'Database.write { |db| db.execute("UPDATE invites SET expires_at=? WHERE id=?", [0, ARGV.fetch(0)]) }', expiredOrganizerId], { env: database.env });
  await api("register", { body: { code: expiredOrganizerInvite.code, handle: "expiredorganizer", name: "Fixture", password }, status: 400 });
  const organizerInvite = await api(sampleRoute + "/invite", { cookie: owner, body: { role: "organizer" } });
  const organizerJoin = await api("register", { body: { code: organizerInvite.code, handle: "sampleorganizer", name: "Sample Organizer", password } });
  assert.equal((await api(sampleRoute, { cookie: organizerJoin.cookie })).role, "organizer");
  await api(sampleRoute + "/change", { cookie: owner,
    body: { operation: "loan.return", id: drill.id, loanId: ownerLoan.id } });
  assert.equal((await api(sampleRoute, { cookie: owner })).records.find(record => record.id === drill.id).progress.loan, null);
  assert.equal((await api(base, { cookie: owner })).records.length, 0);

  await api("setup", { body: setupInput, status: 403 });
  await api(base, { status: 401 });
  await api(base + "/invite", { cookie: owner, body: { role: "member" }, site: "http://example.org", status: 403 });
  const invite = await api(base + "/invite", { cookie: owner, body: { role: "member" } });
  assert.match(invite.code, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(invite.expiresAt, invite.circle.invites.find(item => item.role === "member")?.expiresAt);
  const register = { code: invite.code, handle: "mara", name: "Mara Fixture", password };
  const joined = await api("register", { body: register });
  const member = joined.cookie;
  const revocableInvite = await api(base + "/invite", { cookie: owner, body: { role: "member" } });
  const revokeRoute = base + "/revoke-invite/" + revocableInvite.circle.invites.find(item => item.role === "member").id;
  await api(revokeRoute, { cookie: member, body: {}, status: 403 });
  await api("account-encryption-key", { cookie: member, body: { publicKey: "obsolete" }, status: 404 });
  await api("profile", { body: { name: "Mara Updated" }, status: 401 });
  await api("profile", { cookie: member, body: { name: "Mara Updated" }, site: "http://example.org", status: 403 });
  await api("profile", { cookie: member, body: { name: "   " }, status: 400 });
  await api("profile", { cookie: member, body: { profile: { ciphertext: "obsolete" } }, status: 400 });
  await api("profile", { cookie: member, body: { name: "Mara Updated", handle: "rowan" }, status: 400 });
  await api("profile", { cookie: member, body: { name: "Mara Updated", userId: "rowan-id" }, status: 400 });
  const changedName = "Mara Updated";
  const updatedProfile = await api("profile", { cookie: member, body: { name: changedName } });
  assert.equal(updatedProfile.account.name, changedName);
  assert.equal(updatedProfile.account.handle, "mara");
  const updatedMember = (await api(base, { cookie: owner })).members.find(item => item.id === updatedProfile.account.id);
  assert.equal(updatedMember.name, changedName);
  await api("login", { body: { handle: "mara", password } });
  await api(sampleRoute, { cookie: member, status: 404 });
  await api("register", { body: { ...register, handle: "another" }, status: 400 });
  await api(base + "/invite", { cookie: member, body: { role: "member" }, status: 403 });

  const otherInput = { name: "Another circle", timeZone };
  const other = await api("circles", { cookie: member, body: otherInput });
  await api("circles/" + other.selectedCircle, { cookie: owner, status: 404 });
  await api("circles/" + other.selectedCircle + "/change", { cookie: owner, body: { operation: "record.save", plugin: "events", title: "Unauthorized cross-circle save", data: { date: "2026-12-10", capacity: "2" } }, status: 404 });

  const change = (body, cookie = owner, status = 200) => api(base + "/change", { body, cookie, status });
  async function activityPayload(plugin, title, data, extra = {}) {
    return { plugin, title, data, ...extra };
  }
  const save = async (...values) => api(base + "/save-activity", { cookie: owner, body: await activityPayload(...values) });
  await change({ operation: "record.save", plugin: "events", title: "Incomplete activity fixture" }, owner, 400);
  const today = todayIn(timeZone);
  const futureDate = days => addDays(today, days);
  const firstDelivery = futureDate(5);
  const train = await save("meal-trains", "Dinner delivery", { date: firstDelivery, endDate: futureDate(7) });
  const wireTrain = train.circle.records.find(item => item.id === train.id);
  assert.equal(wireTrain.data.date, firstDelivery);
  const takeDate = { operation: "commitment.set", id: train.id, active: true, slot: firstDelivery };
  const doubleBooking = await Promise.all([
    fetch(origin + "/api/" + base + "/change", { method: "POST", headers: { Cookie: owner, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(takeDate) }),
    fetch(origin + "/api/" + base + "/change", { method: "POST", headers: { Cookie: member, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(takeDate) })
  ]);
  assert.deepEqual(doubleBooking.map(res => res.status).sort(), [200, 409]);
  for (const res of doubleBooking) await res.json();
  const dropBookedDay = await activityPayload("meal-trains", "Dinner delivery", {
    date: futureDate(6), endDate: futureDate(8)
  }, { id: train.id });
  await api(base + "/save-activity", { cookie: owner, body: dropBookedDay, status: 409 });
  const updatedTrain = await save("meal-trains", "Dinner delivery", {
    date: firstDelivery, endDate: futureDate(8)
  }, { id: train.id });
  const revisedTrain = updatedTrain.circle.records.find(record => record.id === train.id);
  assert.equal(revisedTrain.progress.slots[0].date, takeDate.slot);
  assert.equal(revisedTrain.progress.slots[0].filled, true);

  const race = await save("events", "One remaining place", { date: futureDate(10), capacity: "1" });
  const raceBody = JSON.stringify({ operation: "commitment.set", id: race.id, active: true });
  const raceResponses = await Promise.all([owner, member].map(cookie => fetch(origin + "/api/" + base + "/change", {
    method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: raceBody
  })));
  assert.deepEqual(raceResponses.map(res => res.status).sort(), [200, 409]);
  for (const res of raceResponses) await res.json();
  assert.equal((await api(base, { cookie: owner })).records.find(record => record.id === race.id).progress.count, 1);

  const plan = await save("meal-plans", "Soup for 20", { menu: "Soup", recipe: "https://mealie.example.org/recipes/soup" });
  const shift = await save("cooking", "Kitchen prep", { date: futureDate(3), capacity: "1" }, { related: plan.id });
  const publishRoute = base + "/publish/" + shift.id;
  const publicCopy = { title: "Help in the kitchen", summary: "Bring an apron.", date: futureDate(3) };
  assert.deepEqual((await api("public-listings")).listings, []);
  await api(publishRoute, { body: publicCopy, status: 401 });
  await api(publishRoute, { cookie: member, body: publicCopy, status: 403 });
  await api(publishRoute, { cookie: owner, body: { ...publicCopy, attendees: ["private"] }, status: 400 });
  const published = await api(publishRoute, { cookie: owner, body: publicCopy });
  const listingId = published.circle.publications.find(item => item.recordId === shift.id).id;
  assert.notEqual(listingId, shift.id);
  const expected = { id: listingId, ...publicCopy, time: "" };
  assert.deepEqual((await api("public-listings")).listings, [expected]);
  assert.deepEqual((await api("public-listings?calendar=1")).listings, [expected]);
  assert.deepEqual(await api("public-listings/" + listingId), { ...expected, cookie: undefined });
  assert.equal((await api(base, { cookie: member })).publications, undefined);
  await api(publishRoute, { cookie: owner, body: { title: "Kitchen volunteers" } });
  assert.equal((await api("public-listings/" + listingId)).title, "Kitchen volunteers");
  assert.deepEqual((await api("public-listings?calendar=1")).listings, []);
  await api(base + "/unpublish/" + shift.id, { cookie: owner, body: {} });
  await api("public-listings/" + listingId, { status: 404 });
  const join = { operation: "commitment.set", id: shift.id, active: true };
  await change(join, member);
  await change(join, member);
  await change(join, owner, 409);
  const organizerView = await api(base, { cookie: owner });
  assert.equal(organizerView.members.find(person => person.id === joined.account.id).canRemove, true);
  assert.deepEqual(organizerView.records.find(record => record.id === shift.id).progress.participants, [joined.account.id]);
  assert.equal(organizerView.records.find(record => record.id === shift.id).related, plan.id);
  assert.equal((await api(base, { cookie: member })).records.find(record => record.id === shift.id).progress.participants, undefined);

  const fund = await save("fundraising", "Coats", { goal: "350", date: futureDate(-1) });
  const pledge = await change({ operation: "commitment.set", id: fund.id, active: true, amount: "50.25" }, member);
  assert.equal(pledge.circle.records.find(record => record.id === fund.id).progress.mine, 5025);
  assert.equal(pledge.circle.records.find(record => record.id === fund.id).availability.needsHelp, false);
  const fundProgress = (await api(base, { cookie: owner })).records.find(record => record.id === fund.id).progress;
  assert.equal(fundProgress.amount, 5025);
  assert.equal(fundProgress.mine, 0);
  const memberCircle = await api(base, { cookie: member });
  assert.equal(memberCircle.canManage, false);
  assert.ok(memberCircle.members.every(person => !person.canRemove));
  const privatePlan = memberCircle.records.find(record => record.id === plan.id);
  assert.equal(privatePlan.title, "Soup for 20");
  assert.equal(privatePlan.data.menu, "Soup");

  const catalog = (await api(base, { cookie: owner })).plugins;
  assert.equal(catalog.find(plugin => plugin.id === "tool-library").enabled, false);
  const tool = { operation: "plugin.set", plugin: "tool-library", enabled: true };
  await change(tool, member, 403);
  await change(tool);
  const tools = await save("tool-library", "Loan a drill", { equipment: "16 V driver", capacity: "1" });
  assert.ok(tools.id);
  await api(base + "/publish/" + tools.id, { cookie: owner, body: { title: "Tools to borrow" } });
  const hidden = await change({ ...tool, enabled: false });
  assert.ok(!hidden.circle.records.find(record => record.id === tools.id));
  assert.deepEqual((await api("public-listings")).listings, []);
  assert.ok((await change(tool)).circle.records.find(record => record.id === tools.id));
  await api(base + "/publish/" + tools.id, { cookie: owner, body: { title: "Tools to borrow" } });
  await change({ operation: "record.remove", id: tools.id });
  assert.deepEqual((await api("public-listings")).listings, []);

  await change({ operation: "plugin.set", plugin: largePlugin.id, enabled: true });
  const largeInput = { plugin: largePlugin.id, title: "Large form fixture",
    data: Object.fromEntries(largePlugin.fields.map(field => [field.id, "x".repeat(3000)])) };
  assert.ok(Buffer.byteLength(JSON.stringify(largeInput)) > 32_768);
  const large = await api(base + "/save-activity", { cookie: owner, body: largeInput });
  assert.deepEqual(large.circle.records.find(record => record.id === large.id).data, largeInput.data);
  for (const character of ["界", "\u0001"]) {
    const input = { ...largeInput, operation: "record.save", id: large.id, description: character.repeat(4000),
      data: Object.fromEntries(largePlugin.fields.map(field => [field.id, character.repeat(3000)])) };
    const saved = await change(input);
    assert.deepEqual(saved.circle.records.find(record => record.id === large.id).data, input.data);
  }
  for (const route of ["/save-activity", "/change"]) {
    await api(base + route, { cookie: owner, body: { ...largeInput, description: "x".repeat(262_144) }, status: 413 });
  }
  await api("profile", { cookie: owner, body: { name: "x".repeat(32_768) }, status: 413 });
  await change({ operation: "record.remove", id: large.id });

  const clear = "Private activity description marker 7341.";
  const privateActivity = await save("events", "Private persistence fixture", { date: futureDate(14), capacity: "2" }, { description: clear });
  const encodedCircle = await api(base, { cookie: member });
  const storedPrivateActivity = encodedCircle.records.find(item => item.id === privateActivity.id);
  assert.equal(storedPrivateActivity.description, clear);
  await change({ operation: "record.remove", id: train.id }, member, 403);
  await stop();
  await database.snapshot(path.join(dir, "persisted.snapshot"));
  const bytes = await readFile(path.join(dir, "persisted.snapshot"));
  for (const value of [clear, "Soup for 20", "mealie.example.org", ownerInput.circleName, firstDelivery, changedName]) {
    assert.ok(!bytes.includes(value));
  }
  if (database.env.DB_ADAPTER === "sqlite3") {
    const data = await readFile(database.env.DB_PATH);
    for (const value of [clear, "Soup for 20", "mealie.example.org", ownerInput.circleName, changedName]) assert.ok(!data.includes(value));
  }
  for (const secret of [password, owner.split("=")[1], invite.code]) assert.ok(!bytes.includes(secret));
  await start();
  const ownerCircle = await api(base, { cookie: owner });
  assert.equal(ownerCircle.records.find(item => item.id === privateActivity.id).description, clear);
  await api(revokeRoute, { cookie: owner, body: { rotation: {} }, status: 400 });
  await api(revokeRoute, { cookie: owner, body: {} });
  await api("register", { body: { code: revocableInvite.code, handle: "revokedinvite", name: "Fixture", password }, status: 400 });
  const outstandingInvite = await api(base + "/invite", { cookie: owner, body: { role: "member" } });
  await api(base + "/remove-member/" + joined.account.id, { cookie: owner, body: {} });
  await api("register", { body: { code: outstandingInvite.code, handle: "removedinvite", name: "Fixture", password }, status: 400 });
  await save("events", "After membership removal", { date: "2026-12-10", capacity: "2" });
  await api(base, { cookie: member, status: 404 });
  assert.equal((await api(base, { cookie: owner })).records.find(record => record.id === shift.id).progress.count, 0);
  const login = await api("login", { body: { handle: "rowan", password } });
  await api("logout", { cookie: login.cookie, body: {} });
  await api(base, { cookie: login.cookie, status: 401 });
});
