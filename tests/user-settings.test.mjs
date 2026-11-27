import assert from "node:assert/strict";
import { test } from "node:test";
import * as dialogs from "../web/dialogs.mjs";
import { renderAccount } from "../web/views.mjs";

test("User settings offers browser-local Light, Dark and System without a profile or encryption key", () => {
  const html = dialogs.userSettings("system");
  assert.match(html, /User settings/);
  assert.match(html, /<label[^>]*>[\s\S]*Appearance[\s\S]*<select[^>]*data-setting="appearance"/);
  for (const choice of ["light", "dark", "system"]) assert.match(html, new RegExp(`<option value="${choice}"`));
  assert.match(html, /value="system" selected/);
  assert.match(html, /this browser/i);
  assert.doesNotMatch(html, /data-form="profile"|encryption-key|name="password"/);
  assert.match(renderAccount({ needsSetup: false }), /data-action="user-settings"/);
});
