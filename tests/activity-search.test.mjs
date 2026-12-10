import test from "node:test";
import assert from "node:assert/strict";
import { activityResults, matchingRecords } from "../web/views.mjs";

const plugins = [
  { id: "meals", name: "Meal trains", enabled: true, workflow: "slots", tone: "sage", icon: "hand", singular: "Meal" },
  { id: "rides", name: "Rides", enabled: true, workflow: "signup", tone: "sage", icon: "hand", singular: "Ride" }
];
const record = (id, plugin, title, needsHelp, mine = false) => ({
  id, plugin, title, description: "", data: {}, availability: { needsHelp }, progress: { mine }
});
function fixture({ records = [], page = "board", id = "meals", query = "", filter = "all", mode = "open" } = {}) {
  return {
    route: { page, id }, query, filter, mode,
    circle: { id: "circle", plugins, records }
  };
}

test("matching records preserves trimmed case-insensitive query and board filter intersections", () => {
  const state = fixture({ records: [record("1", "meals", "Sunday Dinner", true), record("2", "rides", "Dinner ride", false)], query: "  DINNER ", filter: "meals", mode: "open" });
  assert.deepEqual(matchingRecords(state).map(item => item.id), ["1"]);
  state.mode = "mine";
  assert.deepEqual(matchingRecords(state), []);
});

test("utility results remain utility-scoped and whitespace is inactive", () => {
  const state = fixture({ records: [record("1", "meals", "Dinner", true), record("2", "rides", "Dinner ride", true)], page: "utility", query: "   " });
  assert.deepEqual(matchingRecords(state).map(item => item.id), ["1"]);
  assert.match(activityResults(fixture({ page: "utility", query: "   " })), /No activities in this utility yet/);
  const noUtilityRecords = activityResults(fixture({ page: "utility", records: [record("1", "rides", "Lift", true)] }));
  assert.match(noUtilityRecords, /No activities in this utility yet/);
  assert.match(noUtilityRecords, /data-action="see-all-activities"/);
  assert.doesNotMatch(noUtilityRecords, /Meal trains to show|meal trains/);
  state.query = "missing";
  assert.match(activityResults(state), /Clear search/);
});

test("board empty states distinguish filtered, genuine empty, and no signup states", () => {
  assert.match(activityResults(fixture({ query: "absent" })), /Clear filters/);
  assert.match(activityResults(fixture()), /No activities yet/);
  assert.match(activityResults(fixture({ records: [record("1", "meals", "Covered", false)], mode: "mine" })), /See all activities/);
  assert.match(activityResults(fixture({ records: [record("1", "meals", "Need", true)], mode: "mine" })), /Browse open needs/);
  assert.match(activityResults(fixture({ records: [record("1", "meals", "Covered", false)], mode: "open" })), /No open needs/);
});
