import assert from "node:assert/strict";
import { test } from "node:test";
import { renderAccount, renderPublic, renderSettingsContent, renderWorkspace } from "../web/views.mjs";
import { pageHref } from "../web/routes.mjs";
import { palettes } from "../.storybook/palette.js";

const appearance = { preference: "system", palette: "coastal", palettes };
const account = { name: "Rowan Fixture", handle: "rowan" };

test("settings content combines browser preferences and an inline profile form", () => {
  const html = renderSettingsContent(appearance, account);
  assert.match(html, /<h1 id="user-settings-heading" tabindex="-1">User Settings<\/h1>/);
  assert.match(html, /data-setting="appearance"/);
  assert.match(html, /value="system" selected/);
  assert.match(html, /data-setting="palette"/);
  assert.match(html, /value="coastal" selected/);
  assert.match(html, /id="palette-status" role="status"/);
  assert.match(html, /including before sign-in\. Documentation follows your device/);
  assert.match(html, /name="name"[^>]*required/);
  assert.match(html, /<span>Display name<\/span><input name="name" aria-describedby="profile-name-hint"/);
  assert.match(html, /id="profile-name-hint">Shown to fellow circle members<\/p>/);
  assert.match(html, /<dl class="username-display"><dt>Username<\/dt><dd>rowan <span class="quiet">Read-only<\/span><\/dd><\/dl>/);
  assert.doesNotMatch(html, /readonly-field|profile-username-hint|<input[^>]*value="rowan"/);
  assert.ok(html.indexOf('name="name"') < html.indexOf('<dl class="username-display">'));
  assert.ok(html.indexOf('<dl class="username-display">') < html.indexOf('>Save profile</button>'));
  assert.match(html, /data-form="profile"/);
  assert.doesNotMatch(html, /encryption-key|name="password"/);
});

test("demo settings omit profile editing copy and form when account is null", () => {
  const html = renderSettingsContent(appearance, null);
  assert.match(html, /User Settings/);
  assert.doesNotMatch(html, /edit(?:ing)? (?:your )?(?:identity|profile)|profile form|data-form="profile"/i);
});

test("settings requires authentication and offers a back path without a circle", () => {
  for (const authMode of ["login", "setup", "register"]) {
    const html = renderAccount({ account: null, route: { page: "user-settings" }, authMode, needsSetup: authMode === "setup" }, appearance);
    assert.doesNotMatch(html, /User Settings|Edit profile|data-setting=/);
  }
  const settings = renderAccount({ account, route: { page: "user-settings" } }, appearance);
  assert.match(settings, /Back to circles/);
  assert.match(settings, /data-form="profile"/);
  const circles = renderAccount({ account, route: { page: "overview" } }, appearance);
  assert.match(circles, /href="\/user-settings"[^>]*aria-label="User settings"[^>]*>.*?<\/a>\s*<button[^>]*data-action="logout"/s);
  assert.match(renderAccount({ account: null, route: { page: "user-settings" }, authMode: "login" }, appearance), /<h1>Sign in<\/h1>/);
  const publicHtml = renderPublic({ page: "public", listings: [], loading: false, error: "" }, false);
  assert.doesNotMatch(publicHtml, /User settings|Edit profile/);
  const workspace = renderWorkspace({ route: { page: "user-settings" }, account, circles: [], circle: { id: "circle", name: "Circle", role: "member", members: [], plugins: [], records: [], canManage: false } }, appearance);
  assert.match(workspace, /User Settings/);
});

test("workspace gear precedes sign-out and is the active settings link without privacy navigation", () => {
  const state = { route: { page: "user-settings" }, account, circles: [], circle: { id: "circle", name: "Circle", role: "member", members: [], plugins: [], records: [], canManage: false } };
  const html = renderWorkspace(state, appearance);
  assert.match(html, /href="\/user-settings"[^>]*aria-label="User settings"[^>]*aria-current="page"[^>]*>.*?<\/a>\s*<button[^>]*aria-label="Sign out"/s);
  assert.doesNotMatch(html, /href="[^"]*privacy/);
  assert.ok(pageHref({ page: "privacy", circleId: "circle" }).includes("privacy"));
});
