import assert from "node:assert/strict";
import { test } from "node:test";
import { moveMeal, needsAt, occurrence, occurrences, preserveBookedMeals, stillNeeded } from "../web/common/distros.mjs";

const slot = (id, rule, date, time, place) => ({ id, rule, date, time, place });
const plan = (slots, moves = {}) => ({ key: 50240600, zone: "UTC", slots, moves });

test("calendar keeps separate weekly slots and clamps short months", () => {
  const schedule = plan([
    slot("sunday", "weekly", "2072-02-07", "15:00", "Maple Park"),
    slot("wednesday", "weekly", "2072-02-10", "18:00", "Cedar Center"),
    slot("monthly", "monthly", "2072-01-31", "12:00", "Hall")
  ]);
  const month = occurrences(schedule, "2072-02-01", "2072-02-29");
  assert.deepEqual(month.slice(0, 2).map(({ date, time, place }) => [date, time, place]),
    [["2072-02-07", "15:00", "Maple Park"], ["2072-02-10", "18:00", "Cedar Center"]]);
  assert.equal(month.filter(meal => meal.slot === "monthly")[0].date, "2072-02-29");
  assert.equal(occurrences(schedule, "2072-03-01", "2072-03-31").find(meal => meal.slot === "monthly").date, "2072-03-31");
});

test("moves retain occurrence identifiers, old details and existing bookings", () => {
  const schedule = plan([slot("main", "weekly", "2072-02-07", "15:00", "Maple Park")]);
  const [meal] = occurrences(schedule, "2072-02-01", "2072-02-07");
  const booked = { contributions: [{ meal: meal.id }], needs: [] };
  const updated = preserveBookedMeals(booked, schedule, [slot("main", "weekly", "2072-02-08", "17:00", "Hall")]);
  assert.equal(occurrence(updated, meal.id).date, "2072-02-08");
  assert.equal(occurrence(updated, meal.id + ".junk"), null);
  assert.deepEqual(occurrence(updated, meal.id).previous, { date: "2072-02-07", time: "15:00", place: "Maple Park" });
  assert.equal(occurrences(updated, "2072-02-07", "2072-02-08").length, 1);
  const removed = preserveBookedMeals(booked, schedule, [slot("other", "monthly", "2072-02-15", "12:00", "Hall")]);
  assert.equal(occurrence(removed, meal.id).date, meal.date);
  const moved = moveMeal(schedule, meal, { date: "2072-02-10", time: "18:00", place: "Cedar Center" });
  assert.equal(occurrence(moved, meal.id).date, "2072-02-10");
  assert.deepEqual(occurrences(moved, "2072-02-07", "2072-02-07"), []);
});

test("schedule edits preserve the historical booked meal", () => {
  const schedule = plan([slot("old", "weekly", "2020-04-06", "12:00", "Old Hall")]);
  const [booked] = occurrences(schedule, "2020-04-06", "2020-04-06");
  const updated = preserveBookedMeals({ contributions: [{ meal: booked.id }], needs: [] }, schedule,
    [slot("new", "weekly", "2020-04-07", "17:00", "New Hall")]);
  assert.equal(occurrence(updated, booked.id).date, "2020-04-06");
  assert.equal(occurrence(updated, booked.id).place, "Old Hall");
  const edited = preserveBookedMeals({ contributions: [{ meal: booked.id }], needs: [] }, schedule,
    [slot("old", "weekly", "2020-04-06", "17:00", "New Hall")]);
  assert.equal(occurrence(edited, booked.id).place, "Old Hall");
  const renamed = preserveBookedMeals({ contributions: [{ meal: booked.id }], needs: [] }, schedule, schedule.slots);
  assert.deepEqual(renamed.moves, {});
});

test("recurring need scope and remaining quantities are occurrence-local", () => {
  const schedule = plan([
    slot("sunday", "weekly", "2072-02-07", "15:00", "Maple Park"),
    slot("wednesday", "weekly", "2072-02-10", "18:00", "Cedar Center")
  ]);
  const [sunday, first, , second] = occurrences(schedule, "2072-02-07", "2072-02-17");
  const need = { id: "plates", slots: ["wednesday"], amount: 10, details: { ends: "2072-02-17" } };
  const entry = { needs: [need], contributions: [{ id: "offer", need: "plates", meal: first.id, quantity: 4 }] };
  assert.deepEqual(needsAt(entry, sunday), []);
  assert.deepEqual(needsAt(entry, first), [need]);
  assert.deepEqual(needsAt(entry, second), [need]);
  assert.equal(stillNeeded(entry, first, need), 6);
  assert.equal(stillNeeded(entry, first, need, "offer"), 10);
  assert.equal(stillNeeded(entry, second, need), 10);
  need.details.ends = "2072-02-16";
  assert.deepEqual(needsAt(entry, second), []);
  need.stopped = true;
  assert.deepEqual(needsAt(entry, first), []);
});
