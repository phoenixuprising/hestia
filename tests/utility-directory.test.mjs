import assert from "node:assert/strict";
import { test } from "node:test";
import { renderWorkspace } from "../web/views.mjs";

const plugins = [
  { id: "meals", enabled: true, name: "Meal sharing", singular: "Meal", icon: "users", tone: "sage", workflow: "signup", about: "Share meals", fields: [] },
  { id: "rides", enabled: false, name: "Ride board", singular: "Ride", icon: "users", tone: "sage", workflow: "signup", about: "Coordinate rides", fields: [] }
];
function page({ role = "organizer", updated = false, destination = "directory" } = {}) {
  return renderWorkspace({
    account: { id: "rowan", name: "Rowan" }, circles: [], route: { page: destination }, filter: "all", query: "",
    circle: { id: "circle", name: "Northside Mutual Aid", role, canManage: role === "organizer", members: [],
      plugins: plugins.map(plugin => ({ ...plugin, enabled: updated ? !plugin.enabled : plugin.enabled })), records: [], timeZone: "UTC" }
  });
}

for (const role of ["organizer", "member"]) {
  test(`${role} can open only enabled utilities and sees circle availability`, () => {
    const html = page({ role });
    const [meals, rides] = html.match(/<article class="panel utility-card">[\s\S]*?<\/article>/g);
    assert.match(meals, /Enabled for this circle/);
    assert.match(meals, /href="\/circles\/circle\/utilities\/meals">Open Meal sharing<\/a>/);
    assert.match(rides, /Disabled for this circle/);
    assert.doesNotMatch(rides, /utility-open/);
    if (role === "organizer") {
      assert.match(meals, /aria-label="Disable for this circle: Meal sharing"[^>]*data-action="toggle-plugin"/);
      assert.match(rides, /aria-label="Enable for this circle: Ride board"[^>]*data-action="toggle-plugin"/);
    } else {
      assert.doesNotMatch(html, /data-action="toggle-plugin"/);
    }
  });
}

test("updated utility availability is reflected in the directory, sidebar and board filter", () => {
  const directory = page({ updated: true });
  assert.match(directory, /aria-label="Enable for this circle: Meal sharing"/);
  assert.match(directory, /aria-label="Disable for this circle: Ride board"/);
  assert.doesNotMatch(directory, /href="\/circles\/circle\/utilities\/meals"/);
  assert.match(directory, /href="\/circles\/circle\/utilities\/rides">Open Ride board<\/a>/);
  const board = page({ updated: true, destination: "board" });
  assert.doesNotMatch(board, /<option value="meals"/);
  assert.match(board, /<option value="rides"/);
});
