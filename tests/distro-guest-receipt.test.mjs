import assert from "node:assert/strict";
import { test } from "node:test";
import { createDistroHandlers } from "../web/distro-actions.mjs";

const warning = "Anyone with this private link can edit or cancel this signup. Save it somewhere private.";

function fixture() {
  const route = { page: "public-distro", circleId: "fixture-circle", entryId: "fixture-entry", target: "fixture-meal" };
  const entry = { id: "fixture-entry", meal: { id: "fixture-meal", slot: "fixture-slot", date: "2072-02-07" },
    openForSignups: true, contributions: [], needs: [], mealNeeds: [] };
  const state = { route, distroPublic: { entry } };
  const dialog = { open: true };
  const link = { value: "https://hestia.invalid/fixture#edit=synthetic-capability", focused: false, selected: false,
    focus() { this.focused = true; }, select() { this.selected = true; } };
  const status = { textContent: "" };
  const body = { closest: () => dialog, querySelector(selector) { return selector.includes("input") ? link : status; } };
  const button = { isConnected: true, closest: () => body };
  let markup;
  const handlers = createDistroHandlers({ state,
    request: async (_path, body) => body ? { editToken: "synthetic-capability" } : entry,
    render() {}, showModal(value) { markup = value; } });
  return { handlers, dialog, link, status, button, get markup() { return markup; } };
}

async function openReceipt(f) {
  const originalFormData = globalThis.FormData;
  const originalLocation = globalThis.location;
  globalThis.FormData = class { getAll() { return []; } };
  globalThis.location = { origin: "https://hestia.invalid" };
  try {
    await f.handlers.forms["distro-contribution"]({ dataset: {} }, { name: "Fixture bread", quantity: "1", type: "food" });
  } finally {
    globalThis.FormData = originalFormData;
    if (originalLocation === undefined) delete globalThis.location;
    else globalThis.location = originalLocation;
  }
}

async function copy(f, promise, { missingClipboard = false } = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: missingClipboard ? {} : { clipboard: { writeText: value => {
    assert.equal(value, f.link.value);
    return promise;
  } } } });
  try { await f.handlers.action["distro-copy-link"](f.button); }
  finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
}

test("guest receipt keeps privacy instruction in frame description and has concise accessible controls", async () => {
  const f = fixture();
  await openReceipt(f);
  assert.equal((f.markup.match(new RegExp(warning, "g")) ?? []).length, 1);
  assert.match(f.markup, new RegExp(`<p>${warning.replaceAll(".", "\\.")}</p>`));
  assert.match(f.markup, /name="link"[^>]*readonly/);
  assert.match(f.markup, /class="btn btn-primary" data-action="distro-copy-link" autofocus>Copy private edit link/);
  assert.match(f.markup, /class="btn btn-outline" data-action="close">Done/);
  assert.match(f.markup, /role="status" data-distro-copy-status/);
  assert.doesNotMatch(f.markup, /<p><\/p>/);
  await copy(f, Promise.resolve());
  assert.equal(f.status.textContent, "Private edit link copied");
});

test("missing or rejected clipboard selects the readonly link for manual copy", async () => {
  for (const rejected of [false, true]) {
    const f = fixture();
    await openReceipt(f);
    await copy(f, rejected ? Promise.reject(new Error("unavailable")) : undefined, { missingClipboard: !rejected });
    assert.equal(f.link.focused, true);
    assert.equal(f.link.selected, true);
    assert.equal(f.status.textContent, "Clipboard unavailable. Copy the selected link manually.");
  }
});

test("late clipboard failure after dismissal does not focus or select the link", async () => {
  const f = fixture();
  await openReceipt(f);
  let rejectWrite;
  const pending = new Promise((_, reject) => { rejectWrite = reject; });
  const task = copy(f, pending);
  f.dialog.open = false;
  f.button.isConnected = false;
  rejectWrite(new Error("unavailable"));
  await task;
  assert.equal(f.link.focused, false);
  assert.equal(f.link.selected, false);
  assert.equal(f.status.textContent, "");
});
