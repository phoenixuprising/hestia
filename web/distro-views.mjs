import { pageHref, workspaceHref } from "./routes.mjs";
import { dateLabel, shiftMonth } from "./common/distros.mjs";
import { icon } from "./icons.mjs";
import { esc } from "./views.mjs";

const dateOptions = { weekday: "long", month: "long", day: "numeric" };
export const fullDistroDate = day => dateLabel(day, dateOptions);
export const distroTime = time => new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC", hour: "numeric", minute: "2-digit"
}).format(new Date("2000-01-01T" + time + "Z"));

export function distroLink(entry, { publicCircle, circleId, calendar, target } = {}) {
  return pageHref({ page: publicCircle ? "public-distro" : "distros", circleId: publicCircle || circleId,
    entryId: entry.id, calendar, target });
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

function publicationActions(entry, circleId, target) {
  if (!entry.canPublishSchedule) return "";
  return distroAction("publish", entry.public ? "Edit public schedule" : "Publish schedule", entry.id) +
    (entry.public ? distroAction("unpublish", "Unpublish", entry.id) +
      `<a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle: circleId, target }))}">Public link</a>` : "");
}

function directory(state) {
  const entries = (state.circle.distros ?? []).filter(entry => entry.plan);
  return `<div class="page-heading distro-heading"><div><h1>Distros</h1><p>Community meals</p></div>
    ${state.circle.canManage ? distroAction("new", "New distro", "", "New distro", "btn-primary") : ""}</div>
    <div class="distro-directory">${entries.map(entry => {
      const next = entry.nextMeal;
      return `<article class="panel distro-card">
        <div><div class="distro-title"><h2><a href="${esc(distroLink(entry, { circleId: state.circle.id }))}">${esc(entry.plan.title)}</a></h2>
          ${entry.canManage ? editButton(entry) : ""}</div>
          ${entry.plan.slots.map(slot => `<p>${esc(slotLabel(slot))}<small>${esc(slot.place)}</small></p>`).join("")}
          ${entry.canPublishSchedule ? `<div class="button-row">${publicationActions(entry, state.circle.id)}</div>` : ""}
        </div>${next ? tile(next.date) : ""}
      </article>`;
    }).join("") || '<p class="quiet">No distros scheduled.</p>'}</div>`;
}

function needed(entry) {
  const needs = entry.mealNeeds ?? [];
  if (!needs.length) return "";
  const rows = needs.map(need => {
    const { name, unit } = need.details;
    const remaining = need.remaining;
    const count = remaining === 0 ? "Covered" : remaining === null ? "Still needed" :
      [remaining, unit, "still needed"].filter(Boolean).join(" ");
    return `<li class="distro-row"><div><strong>${esc(name)}</strong><small>${need.type === "food" ? "Food" : "Supplies"} · ${esc(count)}</small></div>
      <div class="button-row">${need.canClaim ? distroAction("claim", "Bring this", need.id, "Bring this: " + name) : ""}
      ${need.canStop ? distroAction("stop-need", "Stop repeating", need.id, "Stop repeating " + name, "btn-link") : ""}</div>
    </li>`;
  }).join("");
  return `<section class="distro-needs panel"><h2>What’s needed</h2><ul class="distro-list">${rows}</ul></section>`;
}

export function canEditContribution(item, guestEdit) {
  return item && !item.editInWorkspace && (item.mine || guestEdit?.id === item.id);
}

function contributions(entry, meal, guestEdit, hasWorkspaceAccess, publicCircle) {
  const items = entry.contributions.filter(row => row.meal === meal.id && row.details);
  return `<section class="distro-contributions"><h2>What people are bringing</h2>
    ${["food", "supplies"].map(type => {
      const rows = items.filter(row => row.type === type);
      return `<h3 class="distro-contribution-${type}">${type === "food" ? "Food" : "Supplies"}</h3><ul class="distro-list">
        ${rows.map(item => {
          const { name, unit, ingredients, allergens, other } = item.details;
          const amount = [item.quantity, unit].filter(Boolean).join(" ");
          const hasDetails = ingredients || allergens?.length || other;
          const flags = [...(allergens ?? []), other].filter(Boolean);
          const reported = item.details.noAllergensReported === true ? "Reported allergens: None reported by contributor" :
            flags.length ? `Reported allergens: ${esc(flags.join(", "))}` : "Reported allergens: Not provided";
          const edit = item.editInWorkspace && hasWorkspaceAccess ?
            distroAction("edit-item", "Edit in workspace", item.id, "Edit " + name + " in workspace", "btn-link") :
            canEditContribution(item, guestEdit) ? distroAction("edit-item", "Edit", item.id, "Edit " + name, "btn-link") : "";
          return `<li class="distro-row"><div><strong>${esc(name)}</strong>${amount || item.need ? `<small>${esc([amount, item.need ? "Fills a need" : ""].filter(Boolean).join(" · "))}</small>` : ""}
            ${type === "food" && !publicCircle ? `<p class="distro-allergen-report">${reported}</p>` : ""}
            ${publicCircle ? (hasDetails ? `<details><summary>Ingredients &amp; allergens</summary>
              ${ingredients ? `<p class="preserve">Ingredients: ${esc(ingredients)}</p>` : ""}
              ${flags.length ? `<p>Allergens: ${esc(flags.join(", "))}</p>` : ""}</details>` : "") :
              (ingredients ? `<details><summary>Ingredients</summary><p class="preserve">Ingredients: ${esc(ingredients)}</p></details>` : "")}</div>
            ${edit}
          </li>`;
        }).join("") || '<li class="quiet distro-row">Nothing signed up yet.</li>'}</ul>`;
    }).join("")}</section>`;
}

export async function loadDistroPage(state, request, render, { refresh = false } = {}) {
  const route = state.route;
  const { entryId, circleId, target, calendar } = route;
  const publicPage = state.distroPublic;
  const page = publicPage ?? (refresh && state.distroPage?.route === route ? state.distroPage : { route });
  if (!publicPage) state.distroPage = page;
  if (!refresh) {
    page.loading = true;
    render();
  }
  try {
    if (!entryId) throw new Error("Distro not found.");
    const path = publicPage ? "/api/public-distros/" + encodeURIComponent(circleId) :
      "/api/circles/" + encodeURIComponent(state.circle.id) + "/distros";
    const query = new URLSearchParams({ page: "1", calendar: calendar ? "1" : "0" });
    if (target) query.set("target", target);
    const entry = await request(path + "/" + encodeURIComponent(entryId) + "?" + query);
    if (state.route === route) {
      page.entry = entry;
      page.error = "";
    }
  } catch (error) {
    if (state.route === route) page.error = error.message;
  } finally {
    page.loading = false;
    if (state.route === route && !refresh) render();
  }
}

export function currentDistro(state) {
  const publicCircle = state.distroPublic ? state.route.circleId : "";
  const raw = state.distroPublic?.entry ?? (state.distroPage?.route === state.route ? state.distroPage.entry : null);
  if (!raw) return { publicCircle };
  const entry = publicCircle ? { ...raw, plan: raw.public,
    needs: raw.needs.map(item => ({ ...item, details: item.public })),
    contributions: raw.contributions.map(item => ({ ...item, details: item.public })),
    mealNeeds: raw.mealNeeds?.map(item => ({ ...item, details: item.public })) } : raw;
  return { entry, publicCircle, meal: entry.meal, canManage: entry.canManage === true };
}

function calendar(entry, publicCircle, circleId) {
  const { month, meals } = entry;
  const first = month + "-01";
  const next = new Date(shiftMonth(month, 1) + "-01T00:00:00Z");
  next.setUTCDate(0);
  const href = date => distroLink(entry, { publicCircle, circleId, calendar: true, target: date });
  const cells = Array.from({ length: next.getUTCDate() }, (_, index) => {
    const day = month + "-" + String(index + 1).padStart(2, "0");
    const entries = meals.filter(item => item.date === day);
    return `<li class="distro-calendar-cell"><strong>${index + 1}</strong>
      ${entries.map(item => `<a href="${esc(distroLink(entry, { publicCircle, circleId, target: item.id }))}">${esc(fullDistroDate(day))}<span>${esc(distroTime(item.time))} · ${esc(item.place)}</span></a>`).join("")}</li>`;
  });
  const skip = new Date(first + "T00:00:00Z").getUTCDay();
  const blank = '<li class="distro-calendar-cell" aria-hidden="true"></li>';
  const days = Array.from({ length: 7 }, (_, index) => {
    const label = dateLabel("2020-01-" + (5 + index).toString().padStart(2, "0"), { weekday: "short" });
    return `<span>${esc(label)}</span>`;
  }).join("");
  return `<div class="distro-heading"><div><h1>Calendar</h1><p>${esc(entry.plan.title)}</p></div>
      <a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle, circleId }))}">Next meal</a></div>
    <div class="distro-calendar">
      <nav class="calendar-head" aria-label="Calendar months">
        <h2>${esc(dateLabel(first, { month: "long", year: "numeric" }))}</h2><div class="button-row">
        ${month > "2000-01" ? `<a class="btn btn-outline" href="${esc(href(shiftMonth(month, -1)))}">Previous month</a>` : ""}
        ${month < "2199-12" ? `<a class="btn btn-outline" href="${esc(href(shiftMonth(month, 1)))}">Next month</a>` : ""}</div>
      </nav>
      <div class="distro-weekdays" aria-hidden="true">${days}</div>
      <ul class="distro-month">${blank.repeat(skip)}${cells.join("")}</ul>
      <ul class="distro-agenda distro-list">${meals.map(item => `<li class="distro-row"><div>
        <a class="text-link" href="${esc(distroLink(entry, { publicCircle, circleId, target: item.id }))}">${esc(fullDistroDate(item.date))}</a>
        <small>${esc(distroTime(item.time))} · ${esc(item.place)}</small></div></li>`).join("")}</ul>
      ${!meals.length ? '<p class="quiet">No meals this month.</p>' : ""}
    </div>`;
}

function mealDetails(state, entry, meal, publicCircle, canManage) {
  const circleId = state.circle?.id;
  const upcoming = entry.upcoming;
  const calendarUrl = distroLink(entry, { publicCircle, circleId, calendar: true, target: meal.date.slice(0, 7) });
  const available = entry.openForSignups;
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
      ${entry.canPostNeed ? distroAction("need", "Needs") : ""}
      ${canManage ? distroAction("move", entry.public ? "Move private meal" : "Move") + distroAction("collaborators", "Collaborators") : ""}
      ${entry.publicMeal ? distroAction("move-public", "Move public meal") : ""}
      ${publicationActions(entry, circleId, entry.publicMeal?.id)}
    </div>
    ${needed(entry)}${contributions(entry, meal, state.route.guestEdit, hasWorkspaceAccess, publicCircle)}
    ${upcoming.length ? `<section class="distro-upcoming"><h2>Upcoming meals</h2><ul>${upcoming.map(item => `<li>
      <a class="text-link" href="${esc(distroLink(entry, { publicCircle, circleId, target: item.id }))}">${esc(fullDistroDate(item.date))}</a>
      <small>${esc(distroTime(item.time))} · ${esc(item.place)}</small></li>`).join("")}</ul></section>` : ""}
  </article>`;
}

export function renderDistros(state) {
  const circleId = state.circle?.id;
  const page = state.distroPublic ?? (state.distroPage?.route === state.route ? state.distroPage : null);
  if (page?.loading) return '<h1>Opening distro…</h1>';
  if (page?.error) return `<h1>Distro unavailable</h1><p role="alert">${esc(page.error)}</p>`;
  if (!state.distroPublic) {
    if (!state.circle?.plugins.find(plugin => plugin.id === "distros")?.enabled) return '<h1>Distros</h1><p>This utility is unavailable.</p>';
    if (!state.route.entryId) return directory(state);
  }
  const { entry, meal, publicCircle, canManage } = currentDistro(state);
  if (!entry) return `<h1>Distro unavailable</h1><a class="btn btn-link" href="${workspaceHref(circleId, "distros")}">Browse distros</a>`;
  if (state.route.calendar) return calendar(entry, publicCircle, circleId);
  if (!meal) return `<h1>${state.route.target ? "Meal unavailable" : "No upcoming meals"}</h1>
    ${state.route.target ? `<a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle, circleId }))}">View next meal</a>` : ""}
    <a class="btn btn-link" href="${esc(distroLink(entry, { publicCircle, circleId, calendar: true }))}">View calendar</a>`;
  return mealDetails(state, entry, meal, publicCircle, canManage);
}
