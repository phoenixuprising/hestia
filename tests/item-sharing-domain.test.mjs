import assert from "node:assert/strict";
import { test } from "node:test";
import { changeWorkspace, newWorkspace, workspaceView } from "../web/common/domain.mjs";
import { builtins, validatePlugin } from "../web/common/plugins.mjs";
import { activityForm } from "../web/dialogs.mjs";
import { renderWorkspace } from "../web/views.mjs";

const plugin = builtins.find(candidate => candidate.id === "item-sharing");
const organizer = { id: "rowan", name: "Rowan Fixture", role: "organizer" };
const lender = { id: "mara", name: "Mara Fixture", role: "member" };
const borrower = { id: "sage", name: "Sage Fixture", role: "member" };
const another = { id: "noor", name: "Noor Fixture", role: "member" };
const members = [organizer, lender, borrower, another];
const clock = { id: () => crypto.randomUUID(), now: () => "2026-11-26T10:00:00.000Z" };
const fails = (run, status) => assert.throws(run, error => error.status === status);

function setup(legacy = false) {
  const workspace = newWorkspace(builtins);
  if (legacy) delete workspace.loans;
  const activeMembers = [...members];
  const change = (input, member = organizer) => changeWorkspace(workspace, builtins, member, input, clock, activeMembers);
  change({ operation: "plugin.set", plugin: plugin.id, enabled: true });
  const input = { operation: "record.save", plugin: plugin.id, title: "Drill fixture", description: "", data: {} };
  const { id } = change(input, lender);
  const record = (member = organizer) => workspaceView(workspace, builtins, member, members).records.find(item => item.id === id);
  return { workspace, change, input, id, record, activeMembers };
}

test("item-sharing manifest is optional and requires only an item name", () => {
  for (const builtin of builtins) assert.equal(validatePlugin(builtin), builtin);
  assert.equal(plugin.defaultEnabled, false);
  assert.equal(newWorkspace(builtins).enabled.includes(plugin.id), false);
  assert.equal(plugin.fields.some(field => field.required), false);
  assert.deepEqual(plugin.fields.map(field => field.id), ["instructions"]);
  assert.throws(() => validatePlugin({ ...plugin, action: undefined }), /action label/);
});

test("legacy workspaces acquire a loans map only when a member borrows", () => {
  const { workspace, change, input, id, record } = setup(true);
  assert.equal(workspace.loans, undefined);
  assert.deepEqual(record().progress, { count: 0, total: 1, mine: 0, loan: null });
  const checkout = { operation: "loan.checkout", id };
  fails(() => change(checkout, lender), 400);
  fails(() => change({ ...checkout, borrower: another.id }, borrower), 400);
  const result = change(checkout, borrower);
  assert.equal(result.loanId, workspace.loans[id].id);
  assert.deepEqual(Object.keys(workspace.loans), [id]);
  assert.equal(record(borrower).progress.mine, 1);
  assert.equal(record(lender).progress.mine, 0);
  assert.equal(record(another).progress.loan.borrower, borrower.id);
  fails(() => change(checkout, borrower), 409);
  fails(() => change(checkout, another), 409);
  change({ ...input, id, title: "Updated drill", data: { instructions: "Use safely." } }, lender);
  assert.equal(record().progress.loan.id, result.loanId);
  fails(() => change({ operation: "record.remove", id }, lender), 409);
  const returned = { operation: "loan.return", id, loanId: result.loanId };
  fails(() => change(returned, organizer), 403);
  fails(() => change(returned, another), 403);
  fails(() => change({ ...returned, borrower: borrower.id }, lender), 400);
  change(returned, lender);
  assert.deepEqual(workspace.loans, {});
  fails(() => change(returned, borrower), 409);
  const next = change(checkout, another);
  assert.notEqual(next.loanId, result.loanId);
  fails(() => change(returned, lender), 409);
  assert.equal(record().progress.loan.id, next.loanId);
  change({ ...returned, loanId: next.loanId }, another);
  change({ operation: "record.remove", id }, lender);
  assert.equal(record(), undefined);
});

test("only lenders manage listings, including when another member is an organizer", () => {
  const { change, input, id, record } = setup();
  for (const member of [organizer, borrower, another]) {
    fails(() => change({ ...input, id, title: "Unauthorized update" }, member), 403);
    fails(() => change({ operation: "record.remove", id }, member), 403);
  }
  assert.equal(record().title, "Drill fixture");
  const unrelated = setup();
  fails(() => unrelated.change({ operation: "loan.checkout", id }, borrower), 404);
  fails(() => change({ operation: "loan.checkout", id: "not-a-record" }, borrower), 404);
  fails(() => change({ operation: "commitment.set", id, active: true }, borrower), 400);
  fails(() => change({ operation: "plugin.set", plugin: plugin.id, enabled: false }, lender), 403);
  const loan = change({ operation: "loan.checkout", id }, borrower);
  change({ operation: "plugin.set", plugin: plugin.id, enabled: false });
  assert.equal(record(), undefined);
  fails(() => change({ operation: "loan.return", id, loanId: loan.loanId }, lender), 404);
  change({ operation: "plugin.set", plugin: plugin.id, enabled: true });
  assert.equal(record().progress.loan.id, loan.loanId);
});

test("departed lenders cannot receive new loans and current borrowers can return existing ones", () => {
  const { change, id, record, activeMembers, workspace } = setup();
  const checkout = { operation: "loan.checkout", id };
  const loan = change(checkout, borrower);
  activeMembers.splice(activeMembers.findIndex(member => member.id === lender.id), 1);
  assert.equal(record().progress.loan.id, loan.loanId);
  change({ operation: "loan.return", id, loanId: loan.loanId }, borrower);
  fails(() => change(checkout, another), 409);
  const state = {
    account: borrower, circles: [{ id: "fixture-circle", name: "Fixture circle" }],
    circle: { id: "fixture-circle", name: "Fixture circle", timeZone: "UTC", role: "member",
      invites: [], publications: [], ...workspaceView(workspace, builtins, borrower, activeMembers) },
    route: { page: "activity", id }, filter: "all", query: "", mode: "all"
  };
  const page = renderWorkspace(state);
  assert.match(page, /Lender unavailable/);
  assert.doesNotMatch(page, /data-action="borrow-item"/);
});

test("item-sharing views expose the appropriate actions without a public publishing control", () => {
  const { workspace, change, id } = setup();
  const stateFor = member => ({
    account: member, circles: [{ id: "fixture-circle", name: "Fixture circle" }],
    circle: { id: "fixture-circle", name: "Fixture circle", timeZone: "UTC", role: member.role,
      invites: [], publications: [], ...workspaceView(workspace, builtins, member, members) },
    route: { page: "activity", id }, filter: "all", query: "", mode: "all"
  });
  const ownerView = renderWorkspace(stateFor(lender));
  assert.match(ownerView, /Available to borrow/);
  assert.match(ownerView, /data-action="edit"/);
  assert.doesNotMatch(ownerView, /data-action="borrow-item"/);
  const memberView = renderWorkspace(stateFor(borrower));
  assert.match(memberView, /data-action="borrow-item"/);
  assert.doesNotMatch(memberView, /data-action="edit"/);
  assert.doesNotMatch(renderWorkspace(stateFor(organizer)), /data-action="(?:publish|edit|remove-record)"/);
  const form = activityForm(stateFor(lender), plugin);
  assert.match(form, /Item name/);
  assert.match(form, /Borrowing instructions/);
  assert.match(form, /List item/);
  assert.doesNotMatch(form, /name="(?:address|contact|capacity)"/);
  change({ operation: "loan.checkout", id }, borrower);
  const checkedOut = renderWorkspace(stateFor(another));
  assert.match(checkedOut, /Checked out/);
  assert.match(checkedOut, /Sage Fixture/);
  assert.doesNotMatch(checkedOut, /data-action="(?:borrow-item|return-item)"/);
  assert.match(renderWorkspace(stateFor(borrower)), /data-action="return-item"/);
  assert.match(renderWorkspace(stateFor(lender)), /data-action="return-item"/);
  assert.match(renderWorkspace(stateFor(lender)), /disabled title="Mark the item returned/);
});
