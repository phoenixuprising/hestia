import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { testDatabase } from "./support/database.mjs";
import { testServer } from "./support/server.mjs";
import { createMessageIdentity, encryptAccountProfile } from "../web/message-encryption.mjs";
import {
  decryptDistroContent, encryptDistroContent, encryptCircleSettings,
  encryptMemberProfile, newActivityKey, wrapActivityKey
} from "../web/activity-encryption.mjs";

test("distro persists encrypted details and protects guest edit capability", { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-distro-smoke-"));
  const db = await testDatabase(t, dir);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const code = "distro-test-bootstrap-fixture";
  const server = testServer({ env: { ...db.env, PORT: String(port), BIND_HOST: "127.0.0.1",
    APP_ORIGIN: origin, BOOTSTRAP_TOKEN: code } });
  t.after(async () => { try { await server.stop(); } finally { await rm(dir, { recursive: true, force: true }); } });
  await server.start();

  async function api(route, { body, status = 200, cookie } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    const response = await fetch(origin + "/api/" + route, body ? {
      method: "POST", headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    } : { headers });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }
  const circleId = crypto.randomUUID(), id = crypto.randomUUID(), slot = crypto.randomUUID();
  const key = await newActivityKey();
  const identity = await createMessageIdentity();
  const { cookie } = await api("setup", {body: {
    code, handle: "rowan", password: "fixture password for distro",
    publicKey: identity.publicKey,
    profile: await encryptAccountProfile("rowan", "Fixture Organizer", identity.publicKey),
    circle: {
      id: circleId, key: await wrapActivityKey(circleId, 1, key, identity.publicKey),
      settings: await encryptCircleSettings(circleId, 1, {name: "Fixture circle", timeZone: "UTC"}, key),
      memberProfile: await encryptMemberProfile(circleId, 1, identity.publicKey, "Fixture Organizer", key)
    }
  }});
  assert.ok(cookie);
  const circleRoute = "circles/" + circleId;
  const publicRoute = "public-distros/" + circleId + "/" + id;
  const change = (body, status = 200) => api(circleRoute + "/change", {body, cookie, status});
  const {data: circle} = await api(circleRoute, {cookie});
  const date = offset => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const plan = {title: "Private meal fixture", slug: "fixture-meal", key: 123456, zone: "UTC",
    slots: [{id: slot, rule: "once", date: date(7), time: "15:00", place: "Synthetic picnic shelter"}], moves: {}};
  const payload = {operation: "distro.save", id, slots: [slot], revision: 0,
    content: await encryptDistroContent(circle, id, "plan", plan, key)};
  await change(payload, 404);
  await change({operation: "plugin.set", plugin: "distros", enabled: true});
  const {data: saved} = await change(payload);
  const stored = saved.circle.distros.find(entry => entry.id === id);
  assert.equal(stored.title, undefined);
  assert.ok(!JSON.stringify(stored).includes(plan.slots[0].place));
  assert.deepEqual(await decryptDistroContent(circleId, id, "plan", stored.content, key), plan);
  await api(publicRoute, {status: 404});
  await change({...payload, public: {...plan, title: "Published meal fixture"}, revision: stored.revision});
  const {data: published} = await api(publicRoute);
  assert.equal(published.public.title, "Published meal fixture");
  assert.equal(published.creator, undefined);
  assert.equal(published.content, undefined);
  assert.ok(!JSON.stringify(published).includes(plan.title));
  const target = {meal: slot + "." + plan.key, slot, date: plan.slots[0].date};
  const needId = crypto.randomUUID();
  const need = {operation: "distro.need", entry: needId, type: "supplies", amount: 2, ...target,
    public: {name: "Fixture plates", unit: "packs"}};
  await api(publicRoute, {body: need, status: 401});
  await api(publicRoute, {body: need, cookie});
  const entry = crypto.randomUUID();
  const claim = {operation: "distro.contribution", entry, type: "supplies", need: needId, ...target,
    public: {name: "Fixture claim", unit: "packs", email: "fixture@example.invalid"}};
  await api(publicRoute, {body: {...claim, date: date(8), quantity: 1}, status: 404});
  await api(publicRoute, {body: claim, status: 409});
  const {data: receipt} = await api(publicRoute, {body: {...claim, quantity: 1}});
  assert.ok(receipt.editToken);
  const item = receipt.distro.contributions.find(item => item.id === entry);
  assert.equal(item.quantity, 1);
  assert.equal(item.public.name, "Fixture plates");
  assert.equal(item.public.email, undefined);
  assert.equal(item.author, undefined);
  assert.equal(item.token, undefined);
  await api(publicRoute, {body: {...claim, entry: crypto.randomUUID(), quantity: 2}, status: 409});
  await api(publicRoute, {body: {...claim, quantity: 2}, status: 404});
  await api(publicRoute, {body: {...claim, quantity: 2, token: receipt.editToken}});
  await api(publicRoute, {body: {operation: "distro.cancel", entry, token: receipt.editToken}});
  assert.deepEqual((await api(publicRoute)).data.contributions, []);

});
