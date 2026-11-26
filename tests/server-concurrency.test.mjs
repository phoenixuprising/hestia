import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { testDatabase } from "./support/database.mjs";
import { testFetch, testServer } from "./support/server.mjs";
import { createMessageIdentity, encryptAccountProfile } from "../web/message-encryption.mjs";
import { acceptInvitation, encryptActivity, encryptCircleSettings, encryptMemberProfile, makeInvitation, newActivityKey, wrapActivityKey } from "../web/activity-encryption.mjs";

test("two Puma processes preserve capacity and sessions across concurrent writes and graceful restarts", { timeout: 60000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-two-process-"));
  const servers = [];
  const stop = async () => {
    const results = await Promise.allSettled(servers.map(server => server.stop()));
    const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, "Two-process graceful shutdown failed.");
  };
  t.after(async () => {
    try { await stop(); } finally { await rm(dir, { recursive: true, force: true }); }
  });
  const database = await testDatabase(t, dir);
  const reservations = [createServer(), createServer()];
  for (const reservation of reservations) {
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
  }
  const ports = reservations.map(reservation => reservation.address().port);
  await Promise.all(reservations.map(reservation => new Promise(resolve => reservation.close(resolve))));
  const origins = ports.map(port => "http://127.0.0.1:" + port);
  const setupCode = "synthetic-two-process-bootstrap";
  for (const [index, port] of ports.entries()) {
    servers.push(testServer({ env: { ...database.env, PORT: String(port), APP_ORIGIN: origins[index],
      BIND_HOST: "127.0.0.1", BOOTSTRAP_TOKEN: setupCode } }));
  }
  const start = () => Promise.all(servers.map(server => server.start()));
  await servers[0].start();
  await servers[1].start();
  async function api(index, route, { body, cookie, status = 200 } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    const response = await testFetch(origins[index] + "/api/" + route, body ? {
      method: "POST", headers: { ...headers, Origin: origins[index], "Content-Type": "application/json" }, body: JSON.stringify(body)
    } : { headers });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { ...data, cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }
  const ownerIdentity = await createMessageIdentity();
  const key = await newActivityKey();
  const circleId = crypto.randomUUID();
  const password = "synthetic lifecycle password";
  const setup = await api(0, "setup", { body: {
    code: setupCode, handle: "lifecycleowner", password, publicKey: ownerIdentity.publicKey,
    profile: await encryptAccountProfile("lifecycleowner", "Synthetic Owner", ownerIdentity.publicKey),
    circle: { id: circleId, key: await wrapActivityKey(circleId, 1, key, ownerIdentity.publicKey),
      settings: await encryptCircleSettings(circleId, 1, { name: "Synthetic lifecycle circle", timeZone: "UTC" }, key),
      memberProfile: await encryptMemberProfile(circleId, 1, ownerIdentity.publicKey, "Synthetic Owner", key) }
  } });
  const owner = setup.cookie;
  const base = "circles/" + circleId;
  const { secret, ...invitation } = await makeInvitation(circleId, { 1: key });
  const invite = await api(0, base + "/invite", { cookie: owner, body: { role: "member", ...invitation } });
  const packet = await api(1, "invite-keys", { body: { code: invite.code } });
  const memberIdentity = await createMessageIdentity();
  const member = await api(1, "register", { body: {
    code: invite.code, handle: "lifecyclemember", password, publicKey: memberIdentity.publicKey,
    activityKeys: await acceptInvitation(packet, secret, memberIdentity.publicKey),
    profile: await encryptAccountProfile("lifecyclemember", "Synthetic Member", memberIdentity.publicKey),
    memberProfile: await encryptMemberProfile(circleId, 1, memberIdentity.publicKey, "Synthetic Member", key)
  } });
  const circle = await api(0, base, { cookie: owner });
  const plugin = circle.plugins.find(item => item.id === "events");
  const event = await api(0, base + "/save-activity", { cookie: owner, body: await encryptActivity(circle, plugin, {
    title: "Synthetic capacity race", data: { date: "2027-12-01", capacity: "1" }
  }, key) });
  const action = active => ({ operation: "commitment.set", id: event.id, active });
  for (let cycle = 0; cycle < 3; cycle++) {
    const claims = await Promise.all([owner, member.cookie].map(async (cookie, index) => {
      const response = await testFetch(origins[index] + "/api/" + base + "/change", {
        method: "POST", headers: { Cookie: cookie, Origin: origins[index], "Content-Type": "application/json" },
        body: JSON.stringify(action(true))
      });
      await response.json();
      return response.status;
    }));
    assert.deepEqual(claims.sort(), [200, 409]);
    for (let index = 0; index < 2; index++) {
      const view = await api(index, base, { cookie: owner });
      assert.equal(view.records.find(record => record.id === event.id).progress.count, 1);
    }
    await Promise.all([api(0, base + "/change", { cookie: owner, body: action(false) }),
      api(1, base + "/change", { cookie: member.cookie, body: action(false) })]);
    await stop();
    await start();
    for (const [index, cookie] of [owner, member.cookie].entries()) {
      const view = await api(index, base, { cookie });
      assert.equal(view.records.find(record => record.id === event.id).progress.count, 0);
    }
  }
});
