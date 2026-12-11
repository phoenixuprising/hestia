import assert from "node:assert/strict";
import { test } from "node:test";
import { renderWorkspace } from "../web/views.mjs";

const plugin = { id: "signup", enabled: true, name: "Gathering", singular: "Gathering", icon: "users", tone: "sage", workflow: "signup", about: "A gathering", fields: [] };
const record = (id, title, needsHelp, date) => ({ id, title, plugin: "signup", author: "member", description: "A neighborly activity", data: { date }, progress: { count: 1, total: 4, mine: false }, availability: { needsHelp, remaining: 3, canSignUp: true, closed: false } });
function page(records) {
  const html = renderWorkspace({
    account: { id: "member", name: "Rowan" }, circles: [], route: { page: "overview" },
    circle: { id: "circle", name: "A <Circle>", role: "member", members: [], plugins: [plugin], records, canManage: false, timeZone: "UTC", availabilityDate: "2025-04-01" }
  });
  return html.match(/<main id="main"[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? "";
}

test("overview leads with one request, then schedule, then other requests", () => {
  const html = page([
    record("need-1", "First request", true, "2025-04-02"),
    record("need-2", "Second request", true, "2025-04-03"),
    record("event", "Upcoming gathering", false, "2025-04-04")
  ]);
  assert.match(html, /<h1>A &lt;Circle&gt;<\/h1>/);
  assert.ok(html.indexOf("First request") < html.indexOf("Coming up"));
  assert.ok(html.indexOf("Coming up") < html.indexOf("Upcoming gathering"));
  assert.ok(html.indexOf("Upcoming gathering") < html.indexOf("More ways to help"));
  assert.match(html, /href="\/circles\/circle\/board"/);
  assert.match(html, /href="\/circles\/circle\/calendar"/);
  assert.equal((html.match(/href="\/circles\/circle\/board"/g) ?? []).length, 1);
  assert.match(html, /href="\/circles\/circle\/activities\/need-1"/);
  assert.match(html, /href="\/circles\/circle\/activities\/need-2"/);
  assert.match(html, /href="\/circles\/circle\/activities\/event"/);
});

test("overview keeps distinct no-needs and no-schedule empty states and New activity action", () => {
  const html = page([]);
  assert.match(html, /No open requests\./);
  assert.match(html, /No upcoming activities are scheduled\./);
  assert.ok(html.indexOf("Needs a hand") < html.indexOf("Coming up"));
  assert.match(html, /<button class="btn btn-outline" data-action="new"[^>]*>.*?New activity/s);
});

test("upcoming-only overview retains its schedule and support-creation action", () => {
  const html = page([record("event", "Upcoming gathering", false, "2025-04-04")]);
  assert.match(html, /Upcoming gathering/);
  assert.match(html, /No open requests\./);
  assert.match(html, /<button class="btn btn-outline" data-action="new"[^>]*>.*?New activity/s);
  assert.ok(html.indexOf("Coming up") < html.indexOf("Needs a hand"));
  assert.ok(html.indexOf("Upcoming gathering") < html.indexOf("Needs a hand"));
  assert.match(html, /href="\/circles\/circle\/activities\/event"/);
});
