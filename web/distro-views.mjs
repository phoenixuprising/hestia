import { dateLabel, localClock, needsAt, nextMeals, occurrence, occurrences, shiftMonth, stillNeeded } from "./common/distros.mjs";
import { icon } from "./icons.mjs";
import { esc } from "./views.mjs";

const dateOptions = { weekday: "long", month: "long", day: "numeric" };
export const fullDistroDate = day => dateLabel(day, dateOptions);
export const distroTime = time => new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC", hour: "numeric", minute: "2-digit"
}).format(new Date("2000-01-01T" + time + "Z"));

export function distroLink(entry, { publicCircle, calendar = false, target = "" } = {}) {
  const parts = publicCircle ? [calendar ? "public-distro-calendar" : "public-distro", publicCircle, entry.id, entry.plan.slug] :
    [calendar ? "distro-calendar" : "distros", entry.plan.slug];
  if (target) parts.push(target);
  return "#/" + parts.map(encodeURIComponent).join("/");
}

export function distroAction(action, label, id, name = label, tone = "btn-outline") {
  return `<button type="button" class="btn ${tone}" data-action="distro-${action}"${id ? ` data-id="${esc(id)}"` : ""} aria-label="${esc(name)}">${esc(label)}</button>`;
}

function tile(day) {
  return `<time class="distro-date" datetime="${esc(day)}">
    <span>${esc(dateLabel(day, { month: "short" }))}</span><b>${Number(day.slice(-2))}</b><span>${esc(dateLabel(day, { weekday: "short" }))}</span>
  </time>`;
}

function editButton(entry) {
  return `<button type="button" class="btn btn-link distro-edit" data-action="distro-edit" data-id="${esc(entry.id)}" aria-label="Edit ${esc(entry.plan.title)}">${icon("edit", 15)} Edit</button>`;
}

function slotLabel(slot) {
  const date = slot.rule === "weekly" ? dateLabel(slot.date, { weekday: "long" }) + "s" :
    slot.rule === "monthly" ? "Monthly on day " + Number(slot.date.slice(-2)) : fullDistroDate(slot.date);
  return date + " · " + distroTime(slot.time);
}
export { slotLabel };

function directory(state) {
  const entries = (state.circle.distros ?? []).filter(entry => entry.plan);
  return `<div class="page-heading distro-heading"><div><h1>Distros</h1><p>Community meals</p></div>
    ${state.circle.role === "organizer" ? distroAction("new", "New distro", "", "New distro", "btn-primary") : ""}</div>
    <div class="distro-directory">${entries.map(entry => {
      const [next] = nextMeals(entry.plan, 1);
      return `<article class="panel distro-card">
        <div><div class="distro-title"><h2><a href="${esc(distroLink(entry))}">${esc(entry.plan.title)}</a></h2>
          ${entry.creator === state.account.id ? editButton(entry) : ""}</div>
          ${entry.plan.slots.map(slot => `<p>${esc(slotLabel(slot))}<small>${esc(slot.place)}</small></p>`).join("")}
        </div>${next ? tile(next.date) : ""}
      </article>`;
    }).join("") || '<p class="quiet">No distros scheduled.</p>'}</div>`;
}

function needed(entry, meal, canManage, account, available) {
  const needs = needsAt(entry, meal);
  if (!needs.length) return "";
  const rows = needs.map(need => {
    const { name, unit } = need.details;
    const remaining = stillNeeded(entry, meal, need);
    const count = remaining === 0 ? "Covered" : remaining === null ? "Still needed" :
      [remaining, unit, "still needed"].filter(Boolean).join(" ");
    return `<li class="distro-row"><div><strong>${esc(name)}</strong><small>${need.type === "food" ? "Food" : "Supplies"} · ${esc(count)}</small></div>
      <div class="button-row">${available && remaining !== 0 ? distroAction("claim", "Bring this", need.id, "Bring this: " + name) : ""}
      ${need.slots && account && (canManage || need.mine) ? distroAction("stop-need", "Stop repeating", need.id, "Stop repeating " + name, "btn-link") : ""}</div>
    </li>`;
  }).join("");
  return `<section class="distro-needs panel"><h2>What’s needed</h2><ul class="distro-list">${rows}</ul></section>`;
}

export function canEditContribution(item, guestEdit) {
  return item && !item.editInWorkspace && (item.mine || guestEdit?.id === item.id);
}

function contributions(entry, meal, guestEdit, hasWorkspaceAccess) {
  const items = entry.contributions.filter(row => row.meal === meal.id && row.details);
  return `<section class="distro-contributions"><h2>What people are bringing</h2>
    ${["food", "supplies"].map(type => {
      const rows = items.filter(row => row.type === type);
      return `<h3>${type === "food" ? "Food" : "Supplies"}</h3><ul class="distro-list">
        ${rows.map(item => {
          const { name, unit, ingredients, allergens, other } = item.details;
          const amount = [item.quantity, unit].filter(Boolean).join(" ");
          const hasDetails = ingredients || allergens?.length || other;
          const flags = [...(allergens ?? []), other].filter(Boolean);
          const edit = item.editInWorkspace && hasWorkspaceAccess ?
            distroAction("edit-item", "Edit in workspace", item.id, "Edit " + name + " in workspace", "btn-link") :
            canEditContribution(item, guestEdit) ? distroAction("edit-item", "Edit", item.id, "Edit " + name, "btn-link") : "";
          return `<li class="distro-row"><div><strong>${esc(name)}</strong>${amount || item.need ? `<small>${esc([amount, item.need ? "Fills a need" : ""].filter(Boolean).join(" · "))}</small>` : ""}
            ${hasDetails ? `<details><summary>Ingredients &amp; allergens</summary>
              ${ingredients ? `<p class="preserve">Ingredients: ${esc(ingredients)}</p>` : ""}
              ${flags.length ? `<p>Allergens: ${esc(flags.join(", "))}</p>` : ""}</details>` : ""}</div>
            ${edit}
          </li>`;
        }).join("") || '<li class="quiet distro-row">Nothing signed up yet.</li>'}</ul>`;
    }).join("")}</section>`;
}

export function currentDistro(state) {
  const isPublic = Boolean(state.distroPublic);
  const publicCircle = isPublic ? state.route.circleId : "";
  const raw = isPublic ? state.distroPublic.entry :
    state.circle?.distros?.find(candidate => candidate.plan?.slug === state.route.slug);
  if (!raw) return { publicCircle };
  const entry = isPublic ? { ...raw, plan: raw.public,
    needs: raw.needs.map(item => ({ ...item, details: item.public })),
    contributions: raw.contributions.map(item => ({ ...item, details: item.public })) } : raw;
  const selected = !state.route.calendar && state.route.target;
  const meal = selected ? occurrence(entry.plan, selected) : nextMeals(entry.plan, 1)[0];
  const canManage = !isPublic && state.account?.id === entry.creator;
  return { entry, publicCircle, meal, canManage };
}

function calendar(entry, target, publicCircle) {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(target) && (target >= "2000-01" && target <= "2199-12") ?
    target : (nextMeals(entry.plan, 1)[0]?.date ?? localClock(entry.plan.zone).date).slice(0, 7);
  const first = month + "-01";
  const next = new Date(shiftMonth(month, 1) + "-01T00:00:00Z");
  next.setUTCDate(0);
  const end = next.toISOString().slice(0, 10);
  const meals = occurrences(entry.plan, first, end);
  const href = date => distroLink(entry, { publicCircle, calendar: true, target: date });
  const cells = Array.from({ length: next.getUTCDate() }, (_, index) => {
    const day = month + "-" + String(index + 1).padStart(2, "0");
    const entries = meals.filter(item => item.date === day);
    return `<li class="distro-calendar-cell"><strong>${index + 1}</strong>
      ${entries.map(item => `<a href="${esc(distroLink(entry, { publicCircle, target: item.id }))}">${esc(fullDistroDate(day))}<span>${esc(distroTime(item.time))} · ${esc(item.place)}</span></a>`).join("")}</li>`;
  });
  const skip = new Date(first + "T00:00:00Z").getUTCDay();
  const blank = '<li class="distro-calendar-cell" aria-hidden="true"></li>';
  const days = Array.from({ length: 7 }, (_, index) => {
    const label = dateLabel("2020-01-" + (5 + index).toString().padStart(2, "0"), { weekday: "short" });
    return `<span>${esc(label)}</span>`;
  }).join("");
  return `<div class="distro-heading"><div><h1>Calendar</h1><p>${esc(entry.plan.title)}</p></div>
      <a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle }))}">Next meal</a></div>
    <div class="distro-calendar">
      <nav class="calendar-head" aria-label="Calendar months">
        <h2>${esc(dateLabel(first, { month: "long", year: "numeric" }))}</h2><div class="button-row">
        ${month > "2000-01" ? `<a class="btn btn-outline" href="${esc(href(shiftMonth(month, -1)))}">Previous month</a>` : ""}
        ${month < "2199-12" ? `<a class="btn btn-outline" href="${esc(href(shiftMonth(month, 1)))}">Next month</a>` : ""}</div>
      </nav>
      <div class="distro-weekdays" aria-hidden="true">${days}</div>
      <ul class="distro-month">${blank.repeat(skip)}${cells.join("")}</ul>
      <ul class="distro-agenda distro-list">${meals.map(item => `<li class="distro-row"><div>
        <a class="text-link" href="${esc(distroLink(entry, { publicCircle, target: item.id }))}">${esc(fullDistroDate(item.date))}</a>
        <small>${esc(distroTime(item.time))} · ${esc(item.place)}</small></div></li>`).join("")}</ul>
      ${!meals.length ? '<p class="quiet">No meals this month.</p>' : ""}
    </div>`;
}

function mealDetails(state, entry, meal, publicCircle, canManage) {
  const upcoming = nextMeals(entry.plan, 12).filter(item => (item.date + item.time) > (meal.date + meal.time)).slice(0, 3);
  const calendarUrl = distroLink(entry, { publicCircle, calendar: true, target: meal.date.slice(0, 7) });
  const clock = localClock(entry.plan.zone);
  const available = meal.date + meal.time >= clock.date + clock.time;
  const hasWorkspaceAccess = state.circles?.some(circle => circle.id === publicCircle);
  return `<article class="distro-detail">
    <div class="distro-hero panel">${tile(meal.date)}
      <div class="distro-hero-info"><div class="distro-title"><h1>${esc(entry.plan.title)}</h1>${canManage ? editButton(entry) : ""}</div>
        <p>${esc(fullDistroDate(meal.date))} · ${esc(distroTime(meal.time))}</p><p>${icon("pin", 16)} ${esc(meal.place)}</p>
      </div>
      <div class="distro-primary-actions">
        ${available ? distroAction("bring", "Bring something", "", "Bring something", "btn-primary") : ""}
        <a class="btn btn-link" href="${esc(calendarUrl)}">View calendar</a>
      </div>
    </div>
    ${meal.previous ? `<p class="distro-notice"><strong>Schedule changed.</strong> Previously ${esc(fullDistroDate(meal.previous.date))} at ${esc(distroTime(meal.previous.time))} · ${esc(meal.previous.place)}. Existing signups stay with this meal.</p>` : ""}
    <div class="button-row distro-manager">
      ${available && state.account ? distroAction("need", "Needs") : ""}
      ${canManage ? distroAction("move", "Move") + distroAction("collaborators", "Collaborators") : ""}
      ${canManage && entry.public ? `<a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle: state.circle.id }))}">Public link</a>` : ""}
    </div>
    ${needed(entry, meal, canManage, state.account, available)}${contributions(entry, meal, state.route.guestEdit, hasWorkspaceAccess)}
    ${upcoming.length ? `<section class="distro-upcoming"><h2>Upcoming meals</h2><ul>${upcoming.map(item => `<li>
      <a class="text-link" href="${esc(distroLink(entry, { publicCircle, target: item.id }))}">${esc(fullDistroDate(item.date))}</a>
      <small>${esc(distroTime(item.time))} · ${esc(item.place)}</small></li>`).join("")}</ul></section>` : ""}
  </article>`;
}

export function renderDistros(state) {
  if (state.distroPublic?.loading) return '<h1>Opening distro…</h1>';
  if (state.distroPublic?.error) return `<h1>Distro unavailable</h1><p role="alert">${esc(state.distroPublic.error)}</p>`;
  if (!state.distroPublic) {
    if (!state.circle?.plugins.find(plugin => plugin.id === "distros")?.enabled) return '<h1>Distros</h1><p>This utility is unavailable.</p>';
    if (!state.route.slug) return directory(state);
  }
  const { entry, meal, publicCircle, canManage } = currentDistro(state);
  if (!entry) return '<h1>Distro unavailable</h1><a class="btn btn-link" href="#/distros">Browse distros</a>';
  if (state.route.calendar) return calendar(entry, state.route.target, publicCircle);
  if (!meal) return `<h1>${state.route.target ? "Meal unavailable" : "No upcoming meals"}</h1>
    ${state.route.target ? `<a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle }))}">View next meal</a>` : ""}
    <a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle, calendar: true }))}">View calendar</a>`;
  return mealDetails(state, entry, meal, publicCircle, canManage);
}
