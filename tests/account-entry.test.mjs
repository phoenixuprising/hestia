import assert from "node:assert/strict";
import { test } from "node:test";
import { renderAccount } from "../web/views.mjs";
import { palettes } from "../.storybook/palette.js";

const appearance = { preference: "system", palette: "coastal", palettes };
const render = options => renderAccount({ account: null, route: { page: "overview" }, ...options }, appearance);

test("first-time setup gives task guidance and accessible field constraints", () => {
  const html = render({ needsSetup: true });
  assert.match(html, /<h1>First-time setup<\/h1>/);
  assert.match(html, /This is for the instance operator/);
  assert.match(html, /href="\/docs\/operators\.html#install"/);
  assert.match(html, /server logs and keep it private/);
  assert.match(html, /name="handle" aria-describedby="account-username-hint" required minlength="3" maxlength="32"/);
  assert.match(html, /<label for="account-username">Username<\/label><input id="account-username"[^>]*><small id="account-username-hint">3–32 characters: letters A–Z, digits, periods, hyphens, or underscores\. Start with a letter or digit/);
  assert.match(html, /name="password" aria-describedby="account-password-hint" type="password" required minlength="12" maxlength="128"/);
  assert.match(html, /name="timeZone" aria-describedby="time-zone-hint" required/);
  assert.match(html, /valid time zone/);
});

test("registration identifies invitation requirement and existing-account path", () => {
  const html = render({ authMode: "register", inviteCode: "SYNTHETIC-CODE" });
  assert.match(html, /<h1>Register with an invite<\/h1>/);
  assert.match(html, /organizer’s invitation/);
  assert.match(html, /Already have an account\? Sign in/);
  assert.match(html, /href="\/docs\/participants\.html#joining"/);
  assert.match(html, /name="name" aria-describedby="account-name-hint" required maxlength="60"/);
  assert.match(html, /name="password" aria-describedby="account-password-hint" type="password" required minlength="12" maxlength="128"/);
  assert.match(html, /<label for="registration-invite">Invite link or code<\/label>\s*<input id="registration-invite" name="code" aria-describedby="registration-invite-hint"[^>]*value="SYNTHETIC-CODE">\s*<small id="registration-invite-hint">/);
});

test("sign-in form retains recovery guidance and public browsing", () => {
  const html = render({ authMode: "login" });
  assert.match(html, /<h1>Sign in<\/h1>/);
  assert.equal((html.match(/Password recovery isn’t available/g) ?? []).length, 1);
  assert.match(html, /href="\/docs\/participants\.html#keys"/);
  assert.match(html, /name="password" type="password" required maxlength="128" autocomplete="current-password"/);
  assert.match(html, /aria-label="Public browsing"/);
  assert.match(html, /Public board/);
  assert.ok(html.indexOf("account-guidance") < html.indexOf("account-browse"));
});

test("signed-in account without a circle separates browsing from account actions", () => {
  const html = renderAccount({ account: { id: "synthetic", name: "Sample Member", handle: "sample" }, route: { page: "overview" } }, appearance);
  assert.match(html, /Your circles/);
  assert.match(html, /data-action="create-circle"/);
  assert.match(html, /data-action="accept-invite"/);
  assert.match(html, /aria-label="Public browsing"/);
  assert.match(html, /data-action="logout"/);
  assert.ok(html.indexOf('aria-label="User settings"') < html.indexOf('data-action="logout"'));
  assert.ok(html.indexOf('data-action="logout"') < html.indexOf('aria-label="Public browsing"'));
});
