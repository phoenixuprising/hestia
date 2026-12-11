import assert from "node:assert/strict";
import { test } from "node:test";
import { inviteLink, acceptInvite } from "../web/dialogs.mjs";

test("invitation dialogs expose the role, expiry, guidance, and usable join hint", () => {
  globalThis.location = { origin: "https://example.test" };
  try {
    const expiresAt = 1801656000000;
    const ready = inviteLink("fixture-code", { role: "organizer", expiresAt, timeZone: "America/Denver" });
    assert.match(ready, /Organizer/);
    const expectedDate = new Intl.DateTimeFormat(undefined, {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Denver"
    }).format(new Date(expiresAt));
    assert.ok(ready.includes(expectedDate));
    assert.match(ready, /America\/Denver/);
    assert.match(ready, /Anyone with this link can use it once/);
    assert.match(ready, /Share privately/);
    assert.match(ready, /id="invite-link" value="https:\/\/example\.test\/#invite=fixture-code" readonly/);
    assert.match(ready, /<div class="field"><label for="invite-link">Invite link<\/label><input id="invite-link"/);
    assert.doesNotMatch(ready, /<label class="field"><span>Invite link/);

    const join = acceptInvite("fixture-code");
    assert.match(join, /aria-describedby="invite-code-hint"/);
    assert.match(join, /id="invite-code-hint"/);
  } finally {
    delete globalThis.location;
  }
});
