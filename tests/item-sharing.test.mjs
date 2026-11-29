import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { testDatabase } from "./support/database.mjs";
import { testFetch as fetch, testServer } from "./support/server.mjs";

test("item sharing is circle-only, lender-managed, and transactionally exclusive", { timeout: 90000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-item-sharing-"));
  const pluginDir = path.join(dir, "plugins");
  await mkdir(pluginDir);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const setupCode = "item-sharing-test-bootstrap";
  const password = "fixture password for item sharing";
  const servers = [];
  const stop = async () => {
    const results = await Promise.allSettled(servers.map(server => server.stop()));
    const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, "Item-sharing test servers did not stop gracefully.");
  };
  t.after(async () => {
    try { await stop(); } finally { await rm(dir, { recursive: true, force: true }); }
  });
  const database = await testDatabase(t, dir);
  const newServer = serverPort => testServer({ env: { ...database.env, PORT: String(serverPort),
    BIND_HOST: "127.0.0.1", APP_ORIGIN: "http://127.0.0.1:" + serverPort,
    PLUGIN_DIR: pluginDir, BOOTSTRAP_TOKEN: setupCode } });
  servers.push(newServer(port));
  await servers[0].start();

  async function api(route, { body, cookie, status = 200, site = origin } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    const response = await fetch(origin + "/api/" + route, body ? {
      method: "POST", headers: { ...headers, Origin: site, "Content-Type": "application/json" }, body: JSON.stringify(body)
    } : { headers });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { ...data, cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }
  const owner = await api("setup", { body: {
    code: setupCode, handle: "rowan", name: "Organizer Fixture", password,
    circleName: "Tool Circle Fixture", timeZone: "UTC"
  } });
  const circleId = owner.selectedCircle;
  const base = "circles/" + circleId;
  async function register(handle, target = circleId) {
    const invite = await api("circles/" + target + "/invite", { cookie: owner.cookie, body: { role: "member" } });
    return api("register", { body: { code: invite.code, handle, name: handle + " Fixture", password } });
  }
  const lender = await register("mara");
  const firstBorrower = await register("sage");
  const secondBorrower = await register("noor");
  const other = await api("circles", { cookie: owner.cookie, body: { name: "Unrelated Circle Fixture", timeZone: "UTC" } });
  const otherId = other.selectedCircle;
  const outsider = await register("ellis", otherId);
  const change = (input, actor = owner, status = 200) => api(base + "/change", { cookie: actor.cookie, body: input, status });
  const view = (actor = owner) => api(base, { cookie: actor.cookie });
  const item = (circle, id) => circle.records.find(record => record.id === id);
  const available = record => {
    assert.deepEqual(record.progress, { count: 0, total: 1, mine: 0, loan: null });
  };
  const exec = promisify(execFile);
  const inspectWorkspace = async ruby => exec("bundle", ["exec", "ruby", "-r./config/environment", "-e", ruby], {
    env: { ...database.env, PLUGIN_DIR: pluginDir, FIXTURE_CIRCLE_ID: circleId }
  });
  await inspectWorkspace(`Database.write do |db|
    id = ENV.fetch("FIXTURE_CIRCLE_ID")
    data = JSON.parse(db.get_first_value("SELECT workspace FROM circles WHERE id=?", [id]))
    data.delete("loans")
    data["compatibilityFixture"] = { "preserved" => true }
    db.execute("UPDATE circles SET workspace=? WHERE id=?", [JSON.generate(data), id])
  end`);
  const plugin = (await view()).plugins.find(candidate => candidate.id === "item-sharing");
  assert.equal(plugin.enabled, false);
  assert.equal(plugin.workflow, "lending");
  const enabled = { operation: "plugin.set", plugin: plugin.id, enabled: true };
  await change(enabled, lender, 403);
  async function payload(title, extra = {}) {
    return { plugin: plugin.id, title, data: {}, ...extra };
  }
  await api(base + "/save-activity", { cookie: lender.cookie, body: await payload("Not enabled"), status: 404 });
  await change(enabled);
  const name = "Cordless drill fixture";
  const instructions = "Use the spare battery; wipe the case before returning.";
  const description = "Synthetic item for lending tests, not a real location.";
  const saved = await api(base + "/save-activity", { cookie: lender.cookie, body: await payload(name, {
    description, data: { instructions }
  }) });
  const id = saved.id;
  const wire = item(saved.circle, id);
  available(wire);
  assert.equal(wire.canEdit, true);
  assert.equal(wire.canRemove, true);
  assert.equal(wire.canPublish, false);
  assert.deepEqual(wire.availability, {
    needsHelp: true, lenderActive: true, canBorrow: false, canReturn: false
  });
  const organizerItem = item(await view(), id);
  assert.equal(organizerItem.canEdit, false);
  assert.equal(organizerItem.canPublish, false);
  assert.equal(organizerItem.availability.canBorrow, true);
  assert.equal(wire.author, lender.account.id);
  assert.equal(wire.title, name);
  assert.equal(wire.description, description);
  assert.deepEqual(wire.data, { instructions });
  const minimal = await api(base + "/save-activity", { cookie: lender.cookie, body: await payload("Name-only item fixture") });
  available(item(minimal.circle, minimal.id));
  await api(base + "/save-activity", { cookie: lender.cookie, body: await payload("  "), status: 400 });
  await api(base + "/save-activity", { cookie: lender.cookie,
    body: await payload("Invalid instructions", { data: { instructions: "x".repeat(3001) } }), status: 400 });

  const edit = await payload("Renamed by someone else", { id });
  await api(base + "/save-activity", { cookie: owner.cookie, body: edit, status: 403 });
  await api(base + "/save-activity", { cookie: firstBorrower.cookie, body: edit, status: 403 });
  await api(base + "/save-activity", { cookie: lender.cookie, body: { ...edit, author: owner.account.id }, status: 400 });
  await api(base + "/save-activity", { cookie: lender.cookie, body: { ...edit, content: { ciphertext: "obsolete" } }, status: 400 });
  await api(base + "/save-activity", { cookie: lender.cookie, body: { ...edit, data: { unexpected: "field" } }, status: 400 });
  await api(base + "/save-activity", { cookie: lender.cookie, body: { ...edit, plugin: "events" }, status: 400 });
  await change({ operation: "record.remove", id }, owner, 403);
  await change({ operation: "record.remove", id }, firstBorrower, 403);
  await api(base, { status: 401 });
  await api(base, { cookie: outsider.cookie, status: 404 });
  await api(base + "/save-activity", { cookie: outsider.cookie, body: edit, status: 404 });
  await change({ operation: "loan.checkout", id }, outsider, 404);
  await api("circles/" + otherId + "/change", { cookie: outsider.cookie, body: { operation: "loan.checkout", id }, status: 404 });
  await change({ operation: "loan.checkout", id: crypto.randomUUID() }, firstBorrower, 404);
  await change({ operation: "loan.checkout", id }, lender, 400);
  await change({ operation: "loan.checkout", id, borrower: secondBorrower.account.id }, firstBorrower, 400);
  await api(base + "/change", { cookie: firstBorrower.cookie, body: { operation: "loan.checkout", id }, site: "https://outside.example", status: 403 });
  await change({ operation: "commitment.set", id, active: true }, firstBorrower, 400);
  await api(base + "/publish/" + id, { cookie: owner.cookie, body: { title: "Must not be public" }, status: 403 });
  assert.deepEqual((await api("public-listings")).listings, []);
  await api("public-listings/" + id, { status: 404 });

  const peerReservation = createServer().listen(0, "127.0.0.1");
  await once(peerReservation, "listening");
  const peerPort = peerReservation.address().port;
  await new Promise(resolve => peerReservation.close(resolve));
  servers.push(newServer(peerPort));
  await servers[1].start();
  const serverOrigins = [origin, "http://127.0.0.1:" + peerPort];
  const checkout = { operation: "loan.checkout", id };
  const requests = await Promise.all([firstBorrower, secondBorrower].map((actor, index) => fetch(serverOrigins[index] + "/api/" + base + "/change", {
    method: "POST", headers: { Cookie: actor.cookie, Origin: serverOrigins[index], "Content-Type": "application/json" },
    body: JSON.stringify(checkout)
  })));
  const results = await Promise.all(requests.map(response => response.json()));
  assert.deepEqual(requests.map(response => response.status).sort(), [200, 409]);
  const winnerIndex = requests.findIndex(response => response.status === 200);
  const winner = [firstBorrower, secondBorrower][winnerIndex];
  const loser = [firstBorrower, secondBorrower][1 - winnerIndex];
  const firstLoan = item(results[winnerIndex].circle, id).progress.loan;
  assert.equal(firstLoan.borrower, winner.account.id);
  assert.equal(results[winnerIndex].loanId, firstLoan.id);
  assert.ok(!Number.isNaN(Date.parse(firstLoan.checkedOutAt)));
  assert.equal(item((await view(winner)), id).progress.mine, 1);
  assert.equal(item((await view(loser)), id).progress.mine, 0);
  assert.equal(item((await view(lender)), id).progress.count, 1);
  const compatible = await inspectWorkspace(`Database.with_connection do |db|
    data = JSON.parse(db.get_first_value("SELECT workspace FROM circles WHERE id=?", [ENV.fetch("FIXTURE_CIRCLE_ID")]))
    puts JSON.generate(data.slice("compatibilityFixture", "loans"))
  end`);
  const migrated = JSON.parse(compatible.stdout.trim());
  assert.deepEqual(migrated.compatibilityFixture, { preserved: true });
  assert.deepEqual(Object.keys(migrated.loans), [id]);
  assert.deepEqual(migrated.loans[id], firstLoan);
  await change(checkout, loser, 409);
  await change(checkout, winner, 409);
  await change({ operation: "record.remove", id }, lender, 409);
  await api(base + "/save-activity", { cookie: lender.cookie, body: await payload(name, { id, description, data: { instructions } }) });
  assert.equal(item((await view()), id).progress.loan.id, firstLoan.id);
  const returned = { operation: "loan.return", id, loanId: firstLoan.id };
  await change(returned, loser, 403);
  await change(returned, owner, 403);
  await change(returned, outsider, 404);
  await change({ operation: "loan.return", id }, winner, 400);
  await change({ ...returned, loanId: crypto.randomUUID() }, winner, 409);
  await change(returned, winner);
  available(item((await view()), id));
  await change(returned, winner, 409);
  const secondLoanResult = await change(checkout, loser);
  const secondLoan = item(secondLoanResult.circle, id).progress.loan;
  assert.notEqual(secondLoan.id, firstLoan.id);
  await change(returned, lender, 409);
  assert.equal(item((await view()), id).progress.loan.id, secondLoan.id);
  const concurrentReturns = await Promise.all([lender, loser].map((actor, index) => fetch(serverOrigins[index] + "/api/" + base + "/change", {
    method: "POST", headers: { Cookie: actor.cookie, Origin: serverOrigins[index], "Content-Type": "application/json" },
    body: JSON.stringify({ ...returned, loanId: secondLoan.id })
  })));
  await Promise.all(concurrentReturns.map(response => response.json()));
  assert.deepEqual(concurrentReturns.map(response => response.status).sort(), [200, 409]);
  available(item((await view()), id));

  const third = await change(checkout, firstBorrower);
  const thirdLoan = item(third.circle, id).progress.loan;
  await change({ ...enabled, enabled: false });
  assert.equal(item((await view()), id), undefined);
  await change(checkout, secondBorrower, 404);
  await change({ operation: "loan.return", id, loanId: thirdLoan.id }, lender, 404);
  await change(enabled);
  assert.equal(item((await view()), id).progress.loan.id, thirdLoan.id);
  await stop();
  const snapshot = path.join(dir, "private-snapshot.json");
  await database.snapshot(snapshot);
  const stored = [await readFile(snapshot)];
  if (database.env.DB_ADAPTER === "sqlite3") stored.push(await readFile(database.env.DB_PATH));
  for (const bytes of stored) {
    for (const plaintext of [name, instructions, description, "Name-only item fixture"]) assert.ok(bytes.includes(plaintext), plaintext);
  }
  await Promise.all(servers.map(server => server.start()));
  assert.equal(item((await view()), id).progress.loan.id, thirdLoan.id);
  await api(base + "/remove-member/" + firstBorrower.account.id, { cookie: owner.cookie, body: {} });
  await change({ operation: "loan.return", id, loanId: thirdLoan.id }, firstBorrower, 404);
  assert.equal(item((await view()), id).progress.loan.id, thirdLoan.id, "Removing a borrower must not pretend the physical item was returned");
  await change({ operation: "loan.return", id, loanId: thirdLoan.id }, lender);
  await change({ operation: "record.remove", id: minimal.id }, lender);
  assert.equal(item((await view()), minimal.id), undefined);
  const finalCheckout = await change(checkout, secondBorrower);
  const finalLoan = item(finalCheckout.circle, id).progress.loan;
  await api(base + "/remove-member/" + lender.account.id, { cookie: owner.cookie, body: {} });
  const finalReturn = { operation: "loan.return", id, loanId: finalLoan.id };
  await api(base, { cookie: lender.cookie, status: 404 });
  await change(finalReturn, lender, 404);
  await change({ operation: "record.remove", id }, lender, 404);
  await api(base + "/save-activity", { cookie: lender.cookie, body: edit, status: 404 });
  assert.equal(item((await view()), id).progress.loan.id, finalLoan.id);
  await change(finalReturn, secondBorrower);
  available(item((await view()), id));
  await change(checkout, secondBorrower, 409);
  await change(checkout, owner, 409);
  await change({ operation: "record.remove", id }, owner, 403);
  assert.equal((await view()).members.some(member => member.id === lender.account.id), false);
});
