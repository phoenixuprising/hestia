const dayMs = 86_400_000;
const weekEpoch = Date.UTC(1970, 0, 4);
const iso = date => date.toISOString().slice(0, 10);
const dateOf = day => new Date(day + "T00:00:00Z");
const validDate = value => typeof value === "string" && value >= "2000-01-01" && value <= "2199-12-31" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dateOf(value).getTime()) && iso(dateOf(value)) === value;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function validAppointment(item) {
  return item && validDate(item.date) && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(item.time) &&
    typeof item.place === "string" && item.place.length > 0 && item.place.length <= 140;
}

export function validDistroPlan(plan, slotIds) {
  if (!plan || typeof plan.title !== "string" || !plan.title || plan.title.length > 110 ||
      typeof plan.slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(plan.slug) ||
      !Number.isInteger(plan.key) || plan.key < 10_000 || plan.key > 900_000_000 ||
      !Array.isArray(plan.slots) || plan.slots.length < 1 || plan.slots.length !== slotIds.length ||
      !plan.moves || typeof plan.moves !== "object" || Array.isArray(plan.moves)) return false;
  if (!plan.slots.every((item, index) => validAppointment(item) && uuid.test(item.id) &&
      item.id === slotIds[index] && ["once", "weekly", "monthly"].includes(item.rule)) ||
      !Object.entries(plan.moves).every(([id, item]) => id.startsWith(item?.slot + ".") &&
        uuid.test(item?.slot) && validAppointment(item) && (!item.previous || validAppointment(item.previous)))) return false;
  try {
    return typeof plan.zone === "string" && Boolean(new Intl.DateTimeFormat("en-US", { timeZone: plan.zone }));
  } catch {
    return false;
  }
}

export const allergens = ["Milk", "Eggs", "Fish", "Crustacean shellfish", "Tree nuts", "Peanuts", "Wheat", "Soy", "Sesame"];
export const dateLabel = (date, options) => new Intl.DateTimeFormat(undefined, { timeZone: "UTC", ...options }).format(dateOf(date));
export const localClock = zone => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone || "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { date: year + "-" + month + "-" + day, time: hour + ":" + minute };
};

export function shiftMonth(month, delta) {
  const date = dateOf(month + "-01");
  date.setUTCMonth(date.getUTCMonth() + delta);
  return iso(date).slice(0, 7);
}

function cycleFor(slot, day) {
  const date = dateOf(day);
  if (slot.rule === "weekly") return Math.floor((date.getTime() - weekEpoch) / (7 * dayMs));
  if (slot.rule === "monthly") return date.getUTCFullYear() * 12 + date.getUTCMonth();
  return 0;
}

function appointmentDate(slot, cycle) {
  const first = dateOf(slot.date);
  if (slot.rule === "weekly") return iso(new Date(weekEpoch + (cycle * 7 + first.getUTCDay()) * dayMs));
  if (slot.rule === "monthly") {
    const year = Math.floor(cycle / 12);
    const month = cycle % 12;
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return iso(new Date(Date.UTC(year, month, Math.min(first.getUTCDate(), last))));
  }
  return cycle === 0 ? slot.date : "";
}

export function occurrence(plan, id) {
  if (!id) return null;
  if (Object.hasOwn(plan.moves, id)) return { id, ...plan.moves[id] };
  const [slotId, counter, ...extra] = id.split(".");
  if (extra.length || !/^\d{1,9}$/.test(counter || "")) return null;
  const slot = plan.slots.find(item => item.id === slotId);
  if (!slot) return null;
  const cycle = Number(counter) - plan.key;
  if (cycle < 0 || cycle > 30_000) return null;
  const date = appointmentDate(slot, cycle);
  if (date < slot.date || date > "2199-12-31") return null;
  return { id, slot: slot.id, date, time: slot.time, place: slot.place };
}

const order = (a, b) => (a.date + a.time).localeCompare(b.date + b.time) || a.id.localeCompare(b.id);

export function occurrences(plan, start, end) {
  const result = Object.keys(plan.moves).map(id => occurrence(plan, id))
    .filter(meal => meal.date >= start && meal.date <= end);
  for (const slot of plan.slots) {
    const firstCycle = Math.max(cycleFor(slot, start), cycleFor(slot, slot.date));
    const lastCycle = cycleFor(slot, end);
    for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
      const id = slot.id + "." + (cycle + plan.key);
      if (Object.hasOwn(plan.moves, id)) continue;
      const meal = occurrence(plan, id);
      if (meal && meal.date >= start && meal.date <= end) result.push(meal);
    }
  }
  return result.sort(order);
}

export function nextMeals(plan, limit = 4) {
  const clock = localClock(plan.zone);
  const starts = [clock.date, ...plan.slots.map(slot => slot.date)];
  const lastStart = starts.sort().at(-1);
  const end = iso(new Date(dateOf(lastStart).getTime() + 96 * dayMs));
  return occurrences(plan, clock.date, end).filter(meal => meal.date !== clock.date || meal.time >= clock.time).slice(0, limit);
}

export function moveMeal(plan, meal, appointment) {
  return { ...plan, moves: {
    ...plan.moves, [meal.id]: {
      slot: meal.slot, ...appointment, previous: { date: meal.date, time: meal.time, place: meal.place }
    }
  } };
}

export function preserveBookedMeals(entry, plan, slots) {
  let next = { ...plan, slots, moves: { ...plan.moves } };
  const ids = new Set([...entry.contributions.map(item => item.meal),
    ...entry.needs.map(item => item.meal).filter(Boolean), ...Object.keys(plan.moves)]);
  const clock = localClock(plan.zone);
  for (const id of ids) {
    const before = occurrence(plan, id);
    if (!before) continue;
    const previousSlot = plan.slots.find(slot => slot.id === before.slot);
    const nextSlot = slots.find(slot => slot.id === before.slot);
    if (nextSlot && JSON.stringify(previousSlot) === JSON.stringify(nextSlot)) continue;
    if (!nextSlot || before.date + before.time < clock.date + clock.time) {
      next.moves[id] = { slot: before.slot, date: before.date, time: before.time, place: before.place, previous: before.previous };
      continue;
    }
    const generated = occurrence({ ...next, moves: {} }, id);
    if (!generated || generated.date + generated.time < clock.date + clock.time) {
      next.moves[id] = { slot: before.slot, date: before.date, time: before.time, place: before.place, previous: before.previous };
      continue;
    }
    const { date, time, place } = generated;
    if (before.date !== date || before.time !== time || before.place !== place) next = moveMeal(next, before, { date, time, place });
  }
  return next;
}

export function needsAt(entry, meal) {
  return entry.needs.filter(need => need.details && !need.stopped && (need.meal === meal.id ||
    (need.slots?.includes(meal.slot) && (!need.details.starts || meal.date >= need.details.starts) &&
      (!need.details.ends || meal.date <= need.details.ends))));
}

export function stillNeeded(entry, meal, need, editing) {
  const claims = entry.claims ?? entry.contributions;
  const pledges = claims.filter(item => item.meal === meal.id && item.need === need.id && (!editing || item.id !== editing));
  if (!need.amount) return pledges.length ? 0 : null;
  return Math.max(0, need.amount - pledges.reduce((total, item) => total + (item.quantity || 0), 0));
}
