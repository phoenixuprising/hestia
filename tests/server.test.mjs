import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { testDatabase } from "./support/database.mjs";
import { testFetch as fetch, testServer } from "./support/server.mjs";
import { todayIn } from "../web/common/domain.mjs";
import { createMessageIdentity, decryptAccountProfile, decryptMessage, encryptAccountProfile, encryptMessage, importMessageIdentity } from "../web/message-encryption.mjs";
import { acceptInvitation, decryptActivity, decryptCircleSettings, decryptMemberProfile, encryptActivity, encryptCircleSettings, encryptMemberProfile, makeInvitation, newActivityKey, unwrapActivityKey, wrapActivityKey } from "../web/activity-encryption.mjs";

const exec = promisify(execFile);

const setupCode = "test-only-configured-bootstrap";
const password = "fixture password for tests only";
const timeZone = "America/Denver";

test("circle access, commitments, installed plugins, and persisted messages", { timeout: 40000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "common-ground-test-"));
  await copyFile(new URL("../plugins/tool-library.example.json", import.meta.url), path.join(dir, "tool-library.json"));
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
  const ownerIdentity = await createMessageIdentity();
  const ownerMessageKey = await importMessageIdentity(ownerIdentity.privateKey, ownerIdentity.publicKey);
  let activityKey = await newActivityKey();
  async function circleInput(name, recipient, key, displayName, zone = timeZone) {
    const id = crypto.randomUUID();
    return {
      id, key: await wrapActivityKey(id, 1, key, recipient),
      settings: await encryptCircleSettings(id, 1, { name, timeZone: zone }, key),
      memberProfile: await encryptMemberProfile(id, 1, recipient, displayName, key)
    };
  }
  const encryptedSetup = await circleInput(ownerInput.circleName, ownerIdentity.publicKey, activityKey, "Rowan Fixture", "Pacific/Auckland");
  const setupInput = {
    code: setupCode, handle: "rowan", password, publicKey: ownerIdentity.publicKey, circle: encryptedSetup,
    profile: await encryptAccountProfile("rowan", "Rowan Fixture", ownerIdentity.publicKey)
  };
  await api("setup", { body: { ...setupInput, code: "wrong" }, status: 403 });
  const setup = await api("setup", { body: setupInput });
  const owner = setup.cookie;
  const base = "circles/" + setup.selectedCircle;
  assert.equal(setup.circles[0].name, "Encrypted circle");
  assert.equal((await decryptCircleSettings(encryptedSetup.id, setup.circles[0].encryptedSettings, activityKey)).name, ownerInput.circleName);

  async function encryptedPost(circle, author, body) {
    const message = { id: crypto.randomUUID(), plugin: "messages", author, body };
    const envelope = await encryptMessage(circle.id, message, circle.recipientKeys);
    return { id: message.id, plugin: message.plugin, envelope };
  }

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
  const fixture = await api(sampleRoute, { cookie: owner });
  assert.equal(fixture.role, "organizer");
  assert.equal(fixture.members.length, 6);
  assert.equal(fixture.plugins.find(plugin => plugin.id === "item-sharing").enabled, true);
  assert.equal(fixture.records.length, 8);
  assert.equal(fixture.messages.length, 3);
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
  assert.equal(normalCircle.plugins.find(plugin => plugin.id === "item-sharing").enabled, false);
  const trainFixture = fixture.records.find(record => record.plugin === "meal-trains");
  assert.ok(trainFixture.data.date > todayIn(timeZone));
  assert.equal(trainFixture.progress.count, 2);
  assert.equal(fixture.records.find(record => record.plugin === "fundraising").progress.amount, 18500);
  const activity = fixture.records.find(record => record.plugin === "cooking");
  assert.equal(activity.progress.participants.length, 3);
  assert.ok(activity.progress.participants.every(id => fixture.members.some(member => member.id === id)));
  assert.ok(fixture.records.some(record => record.id === activity.related));
  const fixturePost = await encryptedPost(fixture, setup.account.id, "Keep this edit.");
  await api(sampleRoute + "/send-message", { cookie: owner, body: fixturePost });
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
  assert.equal(await decryptMessage(seededCircle.id, seededCircle.messages.at(-1), ownerMessageKey), "Keep this edit.");
  assert.deepEqual(seededCircle.records, borrowed.circle.records);
  assert.deepEqual(seededCircle.members, fixture.members);
  assert.deepEqual(seededCircle.records.find(record => record.id === drill.id).progress.loan, ownerLoan);
  assert.deepEqual(seededCircle.records.find(record => record.id === ladder.id).progress.loan, ladder.progress.loan);
  await api(sampleRoute + "/change", { cookie: owner,
    body: { operation: "loan.return", id: drill.id, loanId: ownerLoan.id } });
  assert.equal((await api(sampleRoute, { cookie: owner })).records.find(record => record.id === drill.id).progress.loan, null);
  assert.equal((await api(base, { cookie: owner })).records.length, 0);

  await api("setup", { body: setupInput, status: 403 });
  await api(base, { status: 401 });
  await api(base + "/invite", { cookie: owner, body: { role: "member" }, site: "http://example.org", status: 403 });
  const memberIdentity = await createMessageIdentity();
  const memberMessageKey = await importMessageIdentity(memberIdentity.privateKey, memberIdentity.publicKey);
  const { secret, ...invitation } = await makeInvitation(setup.selectedCircle, { 1: activityKey });
  const invite = await api(base + "/invite", { cookie: owner, body: { role: "member", ...invitation } });
  const packet = await api("invite-keys", { body: { code: invite.code } });
  assert.equal(JSON.stringify(packet).includes(secret), false);
  const activityKeys = await acceptInvitation(packet, secret, memberIdentity.publicKey);
  const register = {
    code: invite.code, handle: "mara", password, activityKeys, publicKey: memberIdentity.publicKey,
    memberProfile: await encryptMemberProfile(setup.selectedCircle, 1, memberIdentity.publicKey, "Mara Fixture", activityKey),
    profile: await encryptAccountProfile("mara", "Mara Fixture", memberIdentity.publicKey)
  };
  const joined = await api("register", { body: register });
  const member = joined.cookie;
  await api("account-encryption-key", { cookie: member, body: { publicKey: ownerIdentity.publicKey }, status: 409 });
  await api("profile", { body: { name: "Mara Updated" }, status: 401 });
  await api("profile", { cookie: member, body: { name: "Mara Updated" }, site: "http://example.org", status: 403 });
  await api("profile", { cookie: member, body: { name: "   " }, status: 400 });
  await api("profile", { cookie: member, body: { name: "Mara Updated", handle: "rowan" }, status: 400 });
  await api("profile", { cookie: member, body: { name: "Mara Updated", userId: "rowan-id" }, status: 400 });
  const changedName = "Mara Updated";
  const updatedProfile = await api("profile", { cookie: member, body: {
    profile: await encryptAccountProfile("mara", changedName, memberIdentity.publicKey),
    circles: {
      [setup.selectedCircle]: await encryptMemberProfile(setup.selectedCircle, 1, memberIdentity.publicKey, changedName, activityKey)
    }
  } });
  assert.notEqual(updatedProfile.account.name, changedName);
  assert.equal(await decryptAccountProfile("mara", updatedProfile.account.profile, memberMessageKey), changedName);
  assert.equal(updatedProfile.account.handle, "mara");
  const updatedMember = (await api(base, { cookie: owner })).members.find(item => item.id === updatedProfile.account.id);
  assert.notEqual(updatedMember.name, changedName);
  assert.equal(await decryptMemberProfile(setup.selectedCircle, updatedMember.encryptedProfile, memberIdentity.publicKey, activityKey), changedName);
  await api("login", { body: { handle: "mara", password } });
  await api(sampleRoute, { cookie: member, status: 404 });
  await api("register", { body: { ...register, handle: "another" }, status: 400 });
  await api(base + "/invite", { cookie: member, body: { role: "member" }, status: 403 });

  const otherInput = await circleInput("Another circle", memberIdentity.publicKey, await newActivityKey(), changedName);
  const other = await api("circles", { cookie: member, body: otherInput });
  await api("circles/" + other.selectedCircle, { cookie: owner, status: 404 });
  await api("circles/" + other.selectedCircle + "/change", { cookie: owner, body: { operation: "message.send" }, status: 404 });

  const change = (body, cookie = owner, status = 200) => api(base + "/change", { body, cookie, status });
  async function activityPayload(pluginId, title, data, extra = {}) {
    const circle = await api(base, { cookie: owner });
    const plugin = circle.plugins.find(item => item.id === pluginId);
    const previous = circle.records.find(record => record.id === extra.id);
    if (previous?.content) Object.assign(previous, await decryptActivity(circle.id, previous, activityKey));
    return encryptActivity(circle, plugin, { title, data, ...extra }, activityKey);
  }
  const save = async (...values) => api(base + "/save-activity", { cookie: owner, body: await activityPayload(...values) });
  await change({ operation: "record.save", plugin: "events", title: "Plaintext is rejected." }, owner, 400);
  const firstDelivery = "2027-12-01";
  const train = await save("meal-trains", "Dinner delivery", { date: firstDelivery, endDate: "2027-12-03" });
  const wireTrain = train.circle.records.find(item => item.id === train.id);
  const openedTrain = await decryptActivity(setup.selectedCircle, wireTrain, activityKey);
  assert.equal(wireTrain.data.date, undefined);
  const takeDate = { operation: "commitment.set", id: train.id, active: true, slot: openedTrain.slotMap[firstDelivery] };
  const doubleBooking = await Promise.all([
    fetch(origin + "/api/" + base + "/change", { method: "POST", headers: { Cookie: owner, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(takeDate) }),
    fetch(origin + "/api/" + base + "/change", { method: "POST", headers: { Cookie: member, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(takeDate) })
  ]);
  assert.deepEqual(doubleBooking.map(res => res.status).sort(), [200, 409]);
  for (const res of doubleBooking) await res.json();
  const dropBookedDay = await activityPayload("meal-trains", "Dinner delivery", {
    date: "2027-12-02", endDate: "2027-12-04"
  }, { id: train.id });
  await api(base + "/save-activity", { cookie: owner, body: dropBookedDay, status: 409 });
  const updatedTrain = await save("meal-trains", "Dinner delivery", {
    date: firstDelivery, endDate: "2027-12-04"
  }, { id: train.id });
  const revisedTrain = updatedTrain.circle.records.find(record => record.id === train.id);
  assert.equal(revisedTrain.data.slots[0], takeDate.slot);
  assert.equal(revisedTrain.progress.slots[0].filled, true);

  const race = await save("events", "One remaining place", { date: "2026-12-10", capacity: "1" });
  const raceBody = JSON.stringify({ operation: "commitment.set", id: race.id, active: true });
  const raceResponses = await Promise.all([owner, member].map(cookie => fetch(origin + "/api/" + base + "/change", {
    method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, body: raceBody
  })));
  assert.deepEqual(raceResponses.map(res => res.status).sort(), [200, 409]);
  for (const res of raceResponses) await res.json();
  assert.equal((await api(base, { cookie: owner })).records.find(record => record.id === race.id).progress.count, 1);

  const plan = await save("meal-plans", "Soup for 20", { menu: "Soup", recipe: "https://mealie.example.org/recipes/soup" });
  const shift = await save("cooking", "Kitchen prep", { date: "2026-12-03", capacity: "1" }, { related: plan.id });
  const publishRoute = base + "/publish/" + shift.id;
  const publicCopy = { title: "Help in the kitchen", summary: "Bring an apron.", date: "2026-12-03" };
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
  assert.deepEqual(organizerView.records.find(record => record.id === shift.id).progress.participants, [joined.account.id]);
  assert.equal(organizerView.records.find(record => record.id === shift.id).related, plan.id);
  assert.equal((await api(base, { cookie: member })).records.find(record => record.id === shift.id).progress.participants, undefined);

  const fund = await save("fundraising", "Coats", { goal: "350" });
  const pledge = await change({ operation: "commitment.set", id: fund.id, active: true, amount: "50.25" }, member);
  assert.equal(pledge.circle.records.find(record => record.id === fund.id).progress.mine, 5025);
  const fundProgress = (await api(base, { cookie: owner })).records.find(record => record.id === fund.id).progress;
  assert.equal(fundProgress.amount, 5025);
  assert.equal(fundProgress.mine, 0);
  const memberCircle = await api(base, { cookie: member });
  const memberKey = await unwrapActivityKey(memberCircle.id, 1, memberCircle.activityKeys[1], memberMessageKey);
  const privatePlan = memberCircle.records.find(record => record.id === plan.id);
  assert.equal(privatePlan.title, undefined);
  assert.deepEqual(privatePlan.data, {});
  assert.equal((await decryptActivity(memberCircle.id, privatePlan, memberKey)).data.menu, "Soup");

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

  const clear = "A private message for the circle.";
  await change({ operation: "message.send", id: crypto.randomUUID(), plugin: "messages", body: clear }, member, 400);
  const encrypted = await encryptedPost(await api(base, { cookie: member }), joined.account.id, clear);
  await api(base + "/send-message", { cookie: member, body: encrypted });
  const encodedCircle = await api(base, { cookie: member });
  const mine = encodedCircle.messages.find(item => item.id === encrypted.id);
  assert.equal(await decryptMessage(encodedCircle.id, mine, memberMessageKey), clear);
  await assert.rejects(decryptMessage(encodedCircle.id, { ...mine, id: crypto.randomUUID() }, memberMessageKey));
  assert.equal(mine.envelope.keys, undefined);
  assert.equal(mine.body, undefined);
  await change({ operation: "record.remove", id: train.id }, member, 403);
  await stop();
  await database.snapshot(path.join(dir, "persisted.snapshot"));
  const bytes = await readFile(path.join(dir, "persisted.snapshot"));
  assert.ok(!bytes.includes(clear));
  assert.ok(!bytes.includes("Soup for 20"));
  assert.ok(!bytes.includes("mealie.example.org"));
  assert.ok(!bytes.includes(ownerInput.circleName));
  assert.ok(!bytes.includes("Pacific/Auckland"));
  assert.ok(!bytes.includes(firstDelivery));
  assert.ok(!bytes.includes(changedName));
  assert.ok(!bytes.includes("Rowan Fixture"));
  await start();
  const ownerCircle = await api(base, { cookie: owner });
  const received = ownerCircle.messages.find(item => item.id === encrypted.id);
  assert.equal(await decryptMessage(ownerCircle.id, received, ownerMessageKey), clear);
  await assert.rejects(decryptMessage(ownerCircle.id, received, memberMessageKey));
  const stalePost = await encryptedPost(ownerCircle, setup.account.id, "Before the membership changed.");
  const staleActivity = await activityPayload("events", "Submitted with the old key", { date: "2026-12-10", capacity: "2" });
  const preRemoval = await api(base + "/invite", { cookie: owner, body: { role: "member", ...invitation } });
  await api(base + "/remove-member/" + joined.account.id, { cookie: owner, body: {}, status: 409 });
  const nextActivityKey = await newActivityKey();
  const share = await wrapActivityKey(ownerCircle.id, 2, nextActivityKey, ownerIdentity.publicKey);
  await api(base + "/remove-member/" + joined.account.id, {
    cookie: owner, body: { rotation: { previousEpoch: 1, shares: { [setup.account.id]: share } } }
  });
  activityKey = nextActivityKey;
  await api("invite-keys", { body: { code: preRemoval.code }, status: 400 });
  await api(base + "/save-activity", { cookie: owner, body: staleActivity, status: 409 });
  const afterRemoval = await save("events", "After key rotation", { date: "2026-12-10", capacity: "2" });
  const newActivity = afterRemoval.circle.records.find(record => record.id === afterRemoval.id);
  assert.equal(newActivity.content.epoch, 2);
  await assert.rejects(decryptActivity(ownerCircle.id, newActivity, memberKey));
  await api(base + "/send-message", { cookie: owner, body: stalePost, status: 409 });
  const remaining = await api(base, { cookie: owner });
  const newPost = await encryptedPost(remaining, setup.account.id, "After the membership changed.");
  assert.deepEqual(Object.keys(newPost.envelope.keys), [setup.account.id]);
  await api(base + "/send-message", { cookie: owner, body: newPost });
  await api(base, { cookie: member, status: 404 });
  assert.equal((await api(base, { cookie: owner })).records.find(record => record.id === shift.id).progress.count, 0);
  const login = await api("login", { body: { handle: "rowan", password } });
  await api("logout", { cookie: login.cookie, body: {} });
  await api(base, { cookie: login.cookie, status: 401 });
});
