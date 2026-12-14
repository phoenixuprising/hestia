import assert from "node:assert/strict";
import { test } from "node:test";
import { bindCalendarPreview, calendarFeedDialog, createCalendarPreview, validFeedName } from "../web/calendar-feed-preview.mjs";
import { renderWorkspace } from "../web/views.mjs";

function fixture() {
  const pending = [];
  let state;
  const preview = createCalendarPreview({ delay: 0, fetchPreview(url) {
    return new Promise((resolve, reject) => pending.push({ url, resolve, reject }));
  }, update(value) { state = value; } });
  return { preview, pending, state: () => state };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 10));

test("Calendar offers Add calendar only to organizers", () => {
  for (const canManage of [true, false]) {
    const html = renderWorkspace({ account: { id: "fixture", name: "Fixture" }, circles: [],
      route: { page: "calendar" }, circle: { id: "circle", name: "Fixture circle", timeZone: "UTC",
        members: [], plugins: [], records: [], canManage } });
    assert.equal(html.includes('data-action="add-calendar"'), canManage);
  }
});

test("preview is accessible, editable and starts with disabled private save", () => {
  const html = calendarFeedDialog();
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /name="feed-name" required/);
  assert.match(html, /data-feed-retry hidden/);
  assert.match(html, /data-feed-save disabled>Save calendar/);
  assert.match(html, /data-feed-spinner/);
  assert.match(html, /stay private/);
  assert.doesNotMatch(html, /type="submit"|data-form=|>Publish/);
});

test("only the latest URL result applies and URL changes reset name and error", async () => {
  const f = fixture();
  f.preview.input("first synthetic input");
  assert.equal(f.state().checking, true);
  await tick();
  f.preview.name("My source");
  f.preview.input("second synthetic input");
  assert.equal(f.state().name, "");
  await tick();
  f.pending[1].resolve({ name: "Latest calendar" });
  await tick();
  f.pending[0].resolve({ name: "Stale calendar" });
  await tick();
  assert.equal(f.state().name, "Latest calendar");
  assert.equal(f.state().checking, false);
  f.preview.input("");
  assert.equal(f.state().status, "");
  assert.equal(f.state().name, "");
});

test("user name edits survive pending responses, including clearing the name", async () => {
  const f = fixture();
  f.preview.input("synthetic input");
  await tick();
  f.preview.name("");
  f.pending[0].resolve({ name: "Publisher name" });
  await tick();
  assert.equal(f.state().name, "");
});

test("temporary failure offers retry without overwriting edited source name", async () => {
  const f = fixture();
  f.preview.input("synthetic input");
  await tick();
  f.pending[0].reject(Object.assign(new Error("not displayed"), { status: 503 }));
  await tick();
  assert.equal(f.state().retry, true);
  assert.match(f.state().status, /temporarily unavailable/);
  f.preview.name("My calendar");
  const retry = f.preview.retry();
  assert.equal(f.state().retry, false);
  f.pending[1].resolve({ name: "Publisher name" });
  await retry;
  assert.equal(f.state().name, "My calendar");
});

test("closing or switching prevents stale success and error updates", async () => {
  for (const fail of [true, false]) {
    const f = fixture();
    f.preview.input("synthetic input");
    await tick();
    const before = f.state();
    f.preview.close();
    if (fail) f.pending[0].reject(Object.assign(new Error("stale"), { status: 503 }));
    else f.pending[0].resolve({ name: "Stale calendar" });
    await tick();
    assert.equal(f.state(), before);
  }
  const f = fixture();
  f.preview.input("synthetic input");
  f.preview.close();
  await tick();
  assert.equal(f.pending.length, 0);
});

test("stale failure cannot replace a newer successful preview", async () => {
  const f = fixture();
  f.preview.input("first");
  await tick();
  f.preview.input("second");
  await tick();
  f.pending[1].resolve({ name: "Current" });
  await tick();
  const before = f.state();
  f.pending[0].reject(Object.assign(new Error("stale"), { status: 503 }));
  await tick();
  assert.equal(f.state(), before);
});
