import assert from "node:assert/strict";
import { test } from "node:test";
import { changeWorkspace, newWorkspace, workspaceView } from "../web/common/domain.mjs";
import { builtins } from "../web/common/plugins.mjs";
import { sampleCircle } from "../web/common/sample-circle.mjs";

const plugins = builtins.map(plugin => ({ ...plugin, defaultEnabled: plugin.defaultEnabled !== false }));
const organizer = { id: "synthetic-organizer", name: "Sample Organizer", role: "organizer" };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const clock = { id: () => crypto.randomUUID(), now: () => new Date().toISOString() };

test("fresh browser samples enable available and borrowed items without changing normal defaults", () => {
  const started = Date.now();
  const sample = sampleCircle(plugins, organizer);
  const view = () => workspaceView(sample.workspace, plugins, organizer, sample.members);
  assert.equal(view().plugins.find(plugin => plugin.id === "item-sharing").enabled, true);
  const items = view().records.filter(record => record.plugin === "item-sharing");
  assert.equal(items.length, 2);
  const drill = items.find(record => record.title === "Cordless drill and driver");
  const ladder = items.find(record => record.title === "Folding step ladder");
  assert.ok(drill);
  assert.ok(ladder);
  assert.equal(drill.progress.loan, null);
  assert.ok(drill.data.instructions);
  for (const item of items) {
    assert.ok(sample.members.some(member => member.id === item.author));
    assert.notEqual(item.author, organizer.id);
  }
  const loan = ladder.progress.loan;
  assert.match(loan.id, uuid);
  assert.ok(sample.members.some(member => member.id === loan.borrower));
  assert.notEqual(loan.borrower, ladder.author);
  assert.equal(new Date(loan.checkedOutAt).toISOString(), loan.checkedOutAt);
  assert.ok(Date.parse(loan.checkedOutAt) >= started - 86400000);
  assert.ok(Date.parse(loan.checkedOutAt) <= Date.now() - 86400000);
  const change = input => changeWorkspace(sample.workspace, plugins, organizer, input, clock, sample.members);
  assert.throws(() => change({ operation: "loan.return", id: ladder.id, loanId: loan.id }), error => error.status === 403);
  const borrowed = change({ operation: "loan.checkout", id: drill.id });
  assert.match(borrowed.loanId, uuid);
  assert.equal(view().records.find(record => record.id === drill.id).progress.loan.borrower, organizer.id);
  change({ operation: "loan.return", id: drill.id, loanId: borrowed.loanId });
  assert.equal(view().records.find(record => record.id === drill.id).progress.loan, null);
  const fresh = sampleCircle(plugins, organizer);
  assert.notEqual(fresh.workspace.loans[ladder.id].id, loan.id);
  assert.equal(fresh.workspace.loans[drill.id], undefined);
  assert.equal(newWorkspace(plugins).enabled.includes("item-sharing"), false);
  assert.equal(plugins.find(plugin => plugin.id === "item-sharing").defaultEnabled, false);
  assert.deepEqual(view().plugins.filter(plugin => plugin.enabled).map(plugin => plugin.id).sort(),
    [...newWorkspace(plugins).enabled, "item-sharing"].sort());
});

test("demo checkout persists across reload without upgrading an existing saved sample", async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let saved;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => saved ?? null,
    setItem: (_key, value) => { saved = value; }
  } });
  try {
    const fresh = await import("../web/demo.mjs?sample-items-fresh");
    const circle = await fresh.demoRequest("/api/circles/northside");
    assert.equal(circle.plugins.find(plugin => plugin.id === "item-sharing").enabled, true);
    const drill = circle.records.find(record => record.title === "Cordless drill and driver");
    const borrowed = await fresh.demoRequest("/api/circles/northside/change", { operation: "loan.checkout", id: drill.id });
    assert.ok(saved);
    const reloaded = await import("../web/demo.mjs?sample-items-reload");
    assert.deepEqual((await reloaded.demoRequest("/api/circles/northside")).records, borrowed.circle.records);
    const created = await reloaded.demoRequest("/api/circles", { name: "Normal synthetic circle", timeZone: "UTC" });
    const normal = await reloaded.demoRequest("/api/circles/" + created.selectedCircle);
    assert.equal(normal.plugins.find(plugin => plugin.id === "item-sharing").enabled, false);
    const existing = JSON.parse(saved).filter(item => item.id === "northside");
    existing[0].name = "User-edited sample";
    existing[0].workspace.enabled = existing[0].workspace.enabled.filter(id => id !== "item-sharing");
    existing[0].workspace.records = existing[0].workspace.records.filter(record => record.plugin !== "item-sharing");
    existing[0].workspace.loans = {};
    saved = JSON.stringify(existing);
    const oldSample = await import("../web/demo.mjs?sample-items-existing");
    const preserved = await oldSample.demoRequest("/api/circles/northside");
    assert.equal(preserved.name, "User-edited sample");
    assert.equal(preserved.plugins.find(plugin => plugin.id === "item-sharing").enabled, false);
    assert.equal(preserved.records.some(record => record.plugin === "item-sharing"), false);
    assert.equal(saved, JSON.stringify(existing));
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  }
});
