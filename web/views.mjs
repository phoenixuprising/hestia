import { demo } from "./config.mjs";
import { pageHref, workspaceHref } from "./routes.mjs";
import { addDays, safeLink, todayIn } from "./common/display.mjs";
import { actionLabel } from "./common/plugins.mjs";
import { icon } from "./icons.mjs";
import { renderDistros } from "./distro-views.mjs";

const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = value => String(value ?? "").replace(/[&<>"']/g, character => escapes[character]);
export const initials = name => name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
export const pluginOf = (state, id) => state.circle.plugins.find(plugin => plugin.id === id);
export const recordOf = (state, id) => state.circle.records.find(record => record.id === id);
export const circleToday = state => state.circle.availabilityDate ?? todayIn(state.circle.timeZone);
const nameOf = (state, id) => state.circle.members.find(member => member.id === id)?.name ?? "Former member";
const activityUrl = (state, id) => workspaceHref(state.circle.id, "activity", id);
const appUrl = (state, id) => id === "distros" ? workspaceHref(state.circle.id, "distros") : workspaceHref(state.circle.id, "utility", id);
const dateOf = day => new Date(day + "T12:00:00Z");
const dateFormat = (date, options) => new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(dateOf(date));
const shortDate = date => dateFormat(date, { month: "short", day: "numeric" });
const fullDate = date => dateFormat(date, { weekday: "long", month: "long", day: "numeric" });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const amount = cents => usd.format(cents / 100);
export const timestamp = (time, zone, options = {}) => new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone, ...options
}).format(new Date(time));

function hour(time) {
  if (!time) return "";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(new Date("2000-01-01T" + time + ":00Z"));
}

function avatar(name, extra = "") {
  return `<span class="avatar ${extra}" aria-hidden="true">${esc(initials(name))}</span>`;
}

export function brand(circleId) {
  return `<a class="brand" href="${workspaceHref(circleId, "overview")}">
    <span class="brand-icon">${icon("sprout", 23)}</span>
    <span>Hestia<small>Mutual aid workspace</small></span>
  </a>`;
}

function navLink(href, title, glyph, active) {
  return `<a class="nav-link${active ? " is-active" : ""}" href="${href}" ${active ? 'aria-current="page"' : ""}>
    ${icon(glyph, 18)}<span>${esc(title)}</span>
  </a>`;
}

function settingsGear(active = false) {
  return `<a class="icon-button" href="${pageHref({ page: "user-settings" })}" aria-label="User settings" title="User settings" ${active ? 'aria-current="page"' : ""}>${icon("settings", 17)}</a>`;
}

function sidebar(state) {
  const { circle, account, route, circles } = state;
  const currentActivity = route.page === "activity" ? recordOf(state, route.id) : null;
  const utilityId = currentActivity?.plugin ?? (route.page === "distros" ? "distros" : route.page === "utility" ? route.id : "");
  return `<aside class="sidebar" id="sidebar" aria-label="Workspace navigation">
    <div class="sidebar-brand-row">${brand(circle.id)}<button class="icon-button drawer-close" data-action="menu-close" aria-label="Close navigation">${icon("close", 17)}</button></div>
    <details class="circle-picker">
      <summary aria-label="Switch circles" class="circle-summary">
        ${avatar(circle.name, "circle-avatar")}
        <span class="circle-label"><strong>${esc(circle.name)}</strong><small>${circle.members.length} ${circle.members.length === 1 ? "member" : "members"}</small></span>
        ${icon("chevron", 15)}
      </summary>
      <div class="popover">
        ${circles.map(item => `<button class="picker-option" data-action="switch-circle" data-id="${esc(item.id)}">${esc(item.name)}${item.id === circle.id ? icon("check", 16) : ""}</button>`).join("")}
        <button class="picker-option" data-action="create-circle">${icon("plus", 16)} Create a circle</button>
        ${demo ? "" : `<button class="picker-option" data-action="accept-invite">${icon("link", 16)} Join with an invite</button>`}
      </div>
    </details>
    <nav class="nav-main" aria-label="Workspace and utilities">
      <p class="nav-label">Workspace</p>
      ${navLink(workspaceHref(circle.id, "overview"), "Overview", "home", route.page === "overview")}
      ${navLink(workspaceHref(circle.id, "board"), "Aid board", "board", route.page === "board")}
      ${navLink(workspaceHref(circle.id, "calendar"), "Calendar", "calendar", route.page === "calendar")}
      ${demo ? "" : navLink(pageHref({ page: "public" }), "Public board", "board", false)}
      <p class="nav-label util-label">Utilities</p>
      ${circle.plugins.filter(plugin => plugin.enabled && (!demo || plugin.id !== "distros")).map(plugin => navLink(appUrl(state, plugin.id), plugin.name, plugin.icon, utilityId === plugin.id)).join("")}
      ${navLink(workspaceHref(circle.id, "directory"), "Utility directory", "grid", route.page === "directory")}
    </nav>
    <div class="sidebar-footer">
      ${navLink(workspaceHref(circle.id, "members"), "Circle settings", "users", route.page === "members")}
      <div class="profile">
        ${avatar(account.name)}
        <span class="profile-label"><strong>${esc(account.name)}</strong><small>${circle.role === "organizer" ? "Organizer" : "Member"}</small></span>
        ${settingsGear(route.page === "user-settings")}
        ${demo ? "" : `<button class="icon-button" data-action="logout" aria-label="Sign out" title="Sign out">${icon("logout", 17)}</button>`}
      </div>
    </div>
  </aside>`;
}

const pageNames = {
  overview: "Overview", board: "Aid board", calendar: "Calendar", directory: "Utility directory", "user-settings": "User Settings",
  members: "Circle settings", privacy: "Privacy", activity: "Activity", distros: "Distros"
};

function topbar(state) {
  const { circle, route } = state;
  const entry = route.page === "activity" ? recordOf(state, route.id) : null;
  const plugin = pluginOf(state, entry?.plugin ?? route.id);
  const name = plugin && ["activity", "utility"].includes(route.page) ? plugin.name : pageNames[route.page] ?? "Overview";
  return `<header class="topbar">
    <button class="icon-button menu-toggle" data-action="menu" aria-expanded="false" aria-controls="sidebar" aria-label="Open navigation">${icon("menu", 23)}</button>
    <div class="breadcrumbs"><a href="${workspaceHref(circle.id, "overview")}">${esc(circle.name)}</a><span aria-hidden="true">/</span>${entry && plugin ? `<a class="current-crumb" href="${appUrl(state, plugin.id)}">${esc(name)}</a>` : `<strong>${esc(name)}</strong>`}</div>
    <div class="top-actions">
      ${demo ? '<span class="demo-tag">Demo workspace</span>' : ""}
      ${circle.canManage ? `<button class="btn btn-outline invite-button" data-action="invite" aria-label="Invite">${icon("userPlus", 17)}<span>Invite</span></button>` : ""}
      ${route.page === "distros" ? "" : `<button class="btn btn-primary" data-action="new" aria-label="New activity">${icon("plus", 19)}<span class="new-label">New activity</span></button>`}
    </div>
  </header>`;
}

function category(plugin) {
  return `<span class="category tone-${esc(plugin.tone)}">
    <span class="category-icon">${icon(plugin.icon, 17)}</span><span>${esc(plugin.singular)}</span>
  </span>`;
}

function categoryIcon(plugin, size = 20) {
  return `<span class="utility-icon tone-${esc(plugin.tone)}">${icon(plugin.icon, size)}</span>`;
}

function progressText(record, plugin) {
  const progress = record.progress;
  if (plugin.workflow === "slots") return progress.count + " of " + progress.total + " meals covered";
  if (plugin.workflow === "pledge") return amount(progress.amount) + " of " + amount(progress.total) + " pledged";
  if (plugin.workflow === "signup") return progress.count + " of " + progress.total + " spots taken";
  if (plugin.workflow === "lending") return progress.loan ? "Checked out" : "Available to borrow";
  return "";
}

function progressBar(record, plugin) {
  const progress = record.progress;
  if (!progress.total || !["slots", "pledge", "signup"].includes(plugin.workflow)) return "";
  const value = plugin.workflow === "pledge" ? progress.amount : progress.count;
  return `<progress class="meter tone-${esc(plugin.tone)}" max="${progress.total}" value="${Math.min(value, progress.total)}" aria-label="${esc(progressText(record, plugin))}"></progress>`;
}

function concern(record, plugin) {
  const availability = record.availability;
  if (plugin.workflow === "lending") return record.progress.loan ? "Checked out" :
    availability.lenderActive ? "Available" : "Lender unavailable";
  if (plugin.workflow === "slots") {
    const remaining = availability.remaining;
    if (remaining) return remaining + (remaining === 1 ? " meal needed" : " meals needed");
    return record.progress.count === record.progress.total ? "Meals covered" : "No open dates";
  }
  if (plugin.workflow === "pledge") return availability.goalReached ? "Goal reached" : "Pledges open";
  if (plugin.workflow === "signup") {
    if (availability.closed) return "Signups closed";
    const remaining = availability.remaining;
    return remaining ? remaining + (remaining === 1 ? " spot open" : " spots open") : "Filled";
  }
  return "";
}

function card(state, record) {
  const plugin = pluginOf(state, record.plugin);
  const when = record.availability.openDates?.[0] || record.data.date;
  const status = concern(record, plugin);
  const blurb = record.description || record.data.menu || plugin.about;
  return `<article class="aid-card">
    <div class="card-top">
      ${category(plugin)}
      ${status ? `<span class="card-status">${esc(status)}</span>` : ""}
    </div>
    <h3><a href="${activityUrl(state, record.id)}">${esc(record.title)}</a></h3>
    <p class="card-blurb">${esc(blurb)}</p>
    <div class="card-footer">
      <span class="card-date">${when ? icon("calendar", 15) + esc(shortDate(when)) + (record.data.time ? " · " + esc(hour(record.data.time)) : "") : esc(plugin.workflow === "lending" ? status : progressText(record, plugin))}</span>
      ${record.progress.mine ? `<span class="card-joined">${icon("check", 15)}${plugin.workflow === "pledge" ? "Pledged" : plugin.workflow === "lending" ? "Borrowing" : "Signed up"}</span>` : ""}
      <a class="card-link" href="${activityUrl(state, record.id)}">${plugin.workflow === "slots" ? "View dates" : record.availability.needsHelp ? esc(actionLabel(plugin, record)) : "View details"}</a>
    </div>
  </article>`;
}

export function cardGrid(state, records, emptyText = "There are no matching activities.") {
  return records.length ? `<div class="card-grid">${records.map(record => card(state, record)).join("")}</div>` :
    empty("board", emptyText);
}

function empty(glyph, title, detail = "", action = "") {
  return `<div class="empty panel"><span class="empty-icon">${icon(glyph, 24)}</span><strong>${esc(title)}</strong>
    ${detail ? `<p>${esc(detail)}</p>` : ""}${action}</div>`;
}

function schedule(state) {
  return state.circle.records.flatMap(record => {
    const dates = record.progress.slots?.map(slot => slot.date) ?? (record.data.date ? [record.data.date] : []);
    return dates.map(date => ({ record, date, time: record.data.time || "" }));
  }).sort((first, second) => (first.date + first.time).localeCompare(second.date + second.time));
}

function scheduleRow(state, item) {
  const { date, record, time, feedEvent } = item;
  if (feedEvent) {
    const link = safeLink(feedEvent.videoLink);
    return `<li><div class="schedule-row">
      <time class="date-stamp" datetime="${esc(date)}"><span>${esc(dateFormat(date, { month: 'short' }))}</span><strong>${Number(date.slice(-2))}</strong></time>
      <span class="schedule-copy"><strong>${esc(feedEvent.title)}</strong>
        <small>${esc(feedEvent.allDay ? 'All day' : hour(time))} · ${esc(feedEvent.sourceName)} · ${feedEvent.visibility === 'public' ? 'Public' : 'Private'}</small>
        ${feedEvent.location ? `<small>${esc(feedEvent.location)}</small>` : ''}
        ${feedEvent.description ? `<span>${esc(feedEvent.description)}</span>` : ''}
        ${link && link.startsWith('https:') ? `<a class="text-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Join video call</a>` : ''}
      </span>
    </div></li>`;
  }
  const plugin = pluginOf(state, record.plugin);
  const metadata = time ? hour(time) + " · " + plugin.singular : plugin.singular;
  return `<li><a class="schedule-row" href="${activityUrl(state, record.id)}">
    <time class="date-stamp" datetime="${esc(date)}"><span>${esc(dateFormat(date, { month: "short" }))}</span><strong>${Number(date.slice(-2))}</strong></time>
    <span class="schedule-copy"><strong>${esc(record.title)}</strong><small>${esc(metadata)}</small></span>
  </a></li>`;
}

function overview(state) {
  const { circle } = state;
  const today = circleToday(state);
  const needs = circle.records.filter(record => record.availability.needsHelp).slice(0, 4);
  const seen = new Set();
  const coming = schedule(state).filter(item => {
    if (item.date < today || seen.has(item.record.id)) return false;
    seen.add(item.record.id);
    return true;
  }).slice(0, 3);
  const lead = needs[0];
  const remaining = needs.slice(1);
  const scheduleSection = `<section class="overview-schedule" aria-labelledby="coming-heading">
    <div class="section-heading"><h2 id="coming-heading">Coming up</h2></div>
    <div class="panel coming-panel">
      ${coming.length ? `<ol class="schedule-list">${coming.map(item => scheduleRow(state, item)).join("")}</ol>` : '<p class="quiet">No upcoming activities are scheduled.</p>'}
      <a class="panel-link" href="${workspaceHref(circle.id, "calendar")}">View calendar</a>
    </div>
  </section>`;
  const needsSection = `<section class="needs overview-lead" aria-labelledby="needs-heading">
    <div class="section-heading"><h2 id="needs-heading">Needs a hand</h2><a class="text-link" href="${workspaceHref(circle.id, "board")}">Aid board</a></div>
    ${lead ? cardGrid(state, [lead]) : empty("hand", "No open requests.", "Ask for support or offer help by starting an activity.", `<button class="btn btn-outline" data-action="new">${icon("plus", 17)} New activity</button>`)}
  </section>`;
  return `<header class="overview-heading"><h1>${esc(circle.name)}</h1><p>A place to ask, offer, and show up for one another.</p></header>
  <div class="overview-grid">
    ${!lead && coming.length ? scheduleSection + needsSection : needsSection + scheduleSection}
    ${remaining.length ? `<section class="needs overview-more" aria-labelledby="more-heading"><div class="section-heading"><h2 id="more-heading">More ways to help</h2></div>${cardGrid(state, remaining)}</section>` : ""}
  </div>`;
}

export function pageHeading(title, detail, action = "", graphic = "") {
  return `<div class="page-heading"><div class="heading-copy">${graphic}<div>
    <h1>${esc(title)}</h1>${detail ? `<p>${esc(detail)}</p>` : ""}</div></div>${action}</div>`;
}

export function matchingRecords(state) {
  const pluginId = state.route.page === "utility" ? state.route.id : state.filter;
  const query = state.query.trim().toLocaleLowerCase();
  return state.circle.records.filter(record => {
    if (pluginId !== "all" && record.plugin !== pluginId) return false;
    const plugin = pluginOf(state, record.plugin);
    if (state.route.page === "board" && state.mode === "open" && !record.availability.needsHelp) return false;
    if (state.route.page === "board" && state.mode === "mine" && !record.progress.mine) return false;
    const content = [record.title, record.description, plugin.name, ...Object.values(record.data)].join(" ");
    return !query || content.toLocaleLowerCase().includes(query);
  }).toReversed();
}

function filters(state, board = false) {
  return `<div class="filters">
    ${board ? `<div class="segmented" aria-label="Activity status">
      ${[["open", "Open needs"], ["all", "All activities"], ["mine", "My signups"]].map(([mode, label]) => `<button data-action="board-mode" data-id="${mode}" aria-pressed="${mode === state.mode}">${label}</button>`).join("")}
    </div>` : ""}
    <div class="filter-fields">
      <label class="search-field">${icon("search", 17)}<span class="sr-only">Search activities</span><input data-filter="query" type="search" value="${esc(state.query)}" placeholder="Search activities"></label>
      ${board ? `<label class="select-wrap"><span class="sr-only">Filter by utility</span><select data-filter="plugin">
        <option value="all">All utilities</option>
        ${state.circle.plugins.filter(plugin => plugin.enabled && plugin.workflow !== "distro").map(plugin => `<option value="${esc(plugin.id)}" ${state.filter === plugin.id ? "selected" : ""}>${esc(plugin.name)}</option>`).join("")}
      </select>${icon("chevron", 16)}</label>` : ""}
    </div>
  </div>`;
}

export function activityResults(state, records = matchingRecords(state)) {
  if (records.length) return cardGrid(state, records);
  const query = state.query.trim();
  let title;
  let detail = "";
  let action = "";
  if (state.route.page === "utility") {
    title = query ? "No activities match this search" : "No activities in this utility yet";
    if (query) action = `<button class="btn btn-outline" data-action="clear-search">Clear search</button>`;
    else if (state.circle.records.length) action = `<button class="btn btn-outline" data-action="see-all-activities">See all activities</button>`;
    else action = `<button class="btn btn-outline" data-action="new">New activity</button>`;
  } else {
    const hasFilters = Boolean(query) || state.filter !== "all";
    if (hasFilters) {
      title = "No activities match these filters";
      action = `<button class="btn btn-outline" data-action="clear-filters">Clear filters</button>`;
    } else if (!state.circle.records.length) {
      title = "No activities yet";
      detail = "Start an activity to ask for support or offer help to your circle";
      action = `<button class="btn btn-outline" data-action="new">New activity</button>`;
    } else if (state.mode === "mine") {
      title = "You have no signups yet";
      action = state.circle.records.some(record => record.availability.needsHelp) ?
        `<button class="btn btn-outline" data-action="browse-open">Browse open needs</button>` :
        `<button class="btn btn-outline" data-action="show-all">See all activities</button>`;
    } else {
      title = "No open needs right now";
      action = `<button class="btn btn-outline" data-action="show-all">See all activities</button>`;
    }
  }
  return empty("board", title, detail, action);
}

function activityResultsSection(state) {
  return `<p id="activity-count" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
    <div id="activity-results">${activityResults(state)}</div>`;
}

function board(state) {
  return pageHeading("Aid board", "See where help is needed and keep track of your signups.") + filters(state, true) + activityResultsSection(state);
}

function utility(state) {
  const plugin = pluginOf(state, state.route.id);
  if (!plugin?.enabled) return empty("grid", "This utility is unavailable.", "Check the utility directory to see what your circle uses.", `<a class="btn btn-outline" href="${workspaceHref(state.circle.id, "directory")}">Utility directory</a>`);
  return pageHeading(plugin.name, plugin.about, "", categoryIcon(plugin, 25)) +
    filters(state) + activityResultsSection(state);
}

function calendar(state) {
  const today = circleToday(state);
  const month = state.month || today.slice(0, 7);
  const selected = state.day || today;
  const first = month + "-01";
  const offset = (dateOf(first).getUTCDay() + 6) % 7;
  const nextMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 10);
  const lastDay = Number(addDays(nextMonth, -1).slice(-2));
  const cells = Math.ceil((offset + lastDay) / 7) * 7;
  const days = Array.from({ length: cells }, (_, index) => addDays(first, index - offset));
  const byDate = new Map();
  const items = schedule(state);
  for (const feedEvent of state.circle.calendarEvents ?? []) {
    const end = feedEvent.allDay || feedEvent.endTime === '00:00' ? addDays(feedEvent.endDate, -1) : feedEvent.endDate;
    for (const date of days) {
      if (date >= feedEvent.date && date <= (end < feedEvent.date ? feedEvent.date : end)) {
        items.push({ date, time: feedEvent.time, feedEvent });
      }
    }
  }
  items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  for (const item of items) {
    if (!byDate.has(item.date)) byDate.set(item.date, []);
    byDate.get(item.date).push(item);
  }
  const events = byDate.get(selected) ?? [];
  return pageHeading("Calendar", "Upcoming activities in " + state.circle.timeZone.replaceAll("_", " ") + ". Select a date to update its agenda.",
    state.circle.canManage && !demo ? '<button class="btn btn-primary" data-action="add-calendar">Add calendar</button>' : "") +
    `<div class="calendar-layout">
      <section class="panel calendar-panel" aria-label="Month calendar">
        <div class="calendar-head"><h2>${esc(dateFormat(first, { month: "long", year: "numeric" }))}</h2>
          <div class="calendar-buttons">
            <button class="btn btn-outline" data-action="calendar-today">Today</button>
            <button class="icon-button bordered" data-action="calendar-prev" aria-label="Previous month">${icon("left", 20)}</button>
            <button class="icon-button bordered" data-action="calendar-next" aria-label="Next month">${icon("right", 20)}</button>
          </div>
        </div>
        <p class="calendar-count-hint">Numbers below dates show activity totals</p>
        <div class="calendar-grid">
          ${[...Array(7)].map((_, i) => `<span class="weekday">${esc(dateFormat(days[i], { weekday: "short" }))}</span>`).join("")}
          ${days.map(date => {
            const items = byDate.get(date) ?? [];
            return `<button class="day${date.startsWith(month) ? "" : " outside"}${date === today ? " today" : ""}" data-action="select-day" data-id="${date}" aria-pressed="${date === selected}" aria-label="${esc(fullDate(date))}, ${items.length} ${items.length === 1 ? "activity" : "activities"}">
              <span class="day-number">${Number(date.slice(-2))}</span>
              ${items.slice(0, 2).map(item => `<span class="day-event tone-${item.feedEvent ? 'sage' : esc(pluginOf(state, item.record.plugin).tone)}">${esc(item.feedEvent?.title ?? item.record.title)}</span>`).join("")}
              ${items.length > 2 ? `<span class="more-events">+${items.length - 2} more</span>` : ""}
              ${items.length ? `<span class="calendar-count" aria-hidden="true">${items.length}</span>` : ""}
            </button>`;
          }).join("")}
        </div>
      </section>
      <section class="panel day-panel" aria-labelledby="selected-day-heading"><h2 id="selected-day-heading">${esc(fullDate(selected))}</h2>
        ${events.length ? `<ol class="schedule-list">${events.map(item => scheduleRow(state, item)).join("")}</ol>` : '<p class="quiet">Nothing scheduled.</p>'}
      </section>
    </div>${state.circle.canManage && !demo && state.circle.calendarFeeds?.length ? `<section class="panel detail-panel"><h2>Calendar sources</h2><ul class="slot-list">${state.circle.calendarFeeds.map(feed => `<li class="list-row"><span>${esc(feed.name)} · ${feed.visibility === 'public' ? 'Public' : 'Private'}<br><small>Last checked: ${(feed.lastAttemptAt ?? feed.lastSuccessAt) ? esc(new Date(feed.lastAttemptAt ?? feed.lastSuccessAt).toLocaleString()) : 'Not yet'} · ${feed.lastCheckStatus === 'failed' ? 'Check unsuccessful; previous events retained' : feed.lastCheckStatus === 'checking' ? 'Check started' : 'Up to date'}<br>Last successful check: ${feed.lastSuccessAt ? esc(new Date(feed.lastSuccessAt).toLocaleString()) : 'Not yet'}</small></span><button class="btn btn-outline" data-action="refresh-calendar" data-id="${esc(feed.id)}">Refresh now</button><button class="btn btn-outline" data-action="edit-calendar" data-id="${esc(feed.id)}">Edit calendar</button></li>`).join('')}</ul></section>` : ''}`;
}

function commitmentPanel(state, record, plugin) {
  const progress = record.progress;
  const availability = record.availability;
  if (plugin.workflow === "lending") {
    const loan = progress.loan;
    const { lenderActive, canBorrow, canReturn } = availability;
    return `<section class="panel detail-panel">
      <h2>Availability</h2>
      <p class="card-joined">${esc(loan ? "Checked out" : lenderActive ? "Available to borrow" : "Lender unavailable")}</p>
      <dl class="activity-fields"><div><dt>Lender</dt><dd>${esc(nameOf(state, record.author))}</dd></div>
        ${loan ? `<div><dt>Borrower</dt><dd>${esc(nameOf(state, loan.borrower))}</dd></div>
          <div><dt>Checked out</dt><dd>${esc(timestamp(loan.checkedOutAt, state.circle.timeZone))}</dd></div>` : ""}
      </dl>
      <p class="detail-note">This listing and its loan details stay within your circle. The lender or borrower can mark the item returned.</p>
      ${!lenderActive ? '<p class="detail-note">The lender is no longer in this circle. New borrowing is unavailable; the current borrower can still mark the item returned.</p>' : ""}
      <div class="button-row">
        ${canBorrow ? `<button class="btn btn-primary" data-action="borrow-item" data-id="${esc(record.id)}">${esc(actionLabel(plugin, record))}</button>` : ""}
        ${canReturn ? `<button class="btn btn-primary" data-action="return-item" data-id="${esc(record.id)}" data-loan-id="${esc(loan.id)}">Mark returned</button>` : ""}
        <button class="btn btn-outline" data-action="refresh-items">Refresh availability</button>
      </div>
    </section>`;
  }
  if (plugin.workflow === "slots") {
    return `<section class="panel detail-panel">
      <h2>Delivery dates</h2><p class="quiet">${esc(progressText(record, plugin))}</p>${progressBar(record, plugin)}
      <ul class="slot-list">${progress.slots.map(slot => `<li class="list-row">
        <div><strong>${esc(fullDate(slot.date))}</strong>${record.data.time ? `<small>${esc(hour(record.data.time))}</small>` : ""}</div>
        ${slot.mine ? `<button class="btn btn-outline" data-action="commit" data-id="${esc(record.id)}" data-slot="${slot.date}" data-active="false">Release my slot</button>` :
          slot.filled ? `<span class="card-joined">${icon("check", 16)} ${slot.assignee ? esc(nameOf(state, slot.assignee)) : "Covered"}</span>` :
          !availability.openDates.includes(slot.date) ? '<span class="quiet">Past date</span>' :
          `<button class="btn btn-sage" data-action="commit" data-id="${esc(record.id)}" data-slot="${slot.date}" data-active="true">Take this date</button>`}
      </li>`).join("")}</ul>
    </section>`;
  }
  if (plugin.workflow === "signup" || plugin.workflow === "pledge") {
    const pledge = plugin.workflow === "pledge";
    return `<section class="panel detail-panel">
      <h2>${pledge ? "Fundraising progress" : "Signups"}</h2>
      <p class="quiet">${esc(progressText(record, plugin))}</p>${progressBar(record, plugin)}
      ${pledge ? '<p class="detail-note">Pledges record promised contributions in USD. Arrange payment with the organizer.</p>' : ""}
      ${progress.mine ? `<p class="card-joined">${icon("check", 17)}${pledge ? "Your pledge is " + amount(progress.mine) : "You’re signed up"}</p>` : ""}
      ${progress.participants?.length ? `<ul class="participant-list" aria-label="Signed up members">${progress.participants.map(id => `<li>${esc(nameOf(state, id))}</li>`).join("")}</ul>` : ""}
      <div class="button-row">
        ${pledge ? `<button class="btn btn-primary" data-action="pledge" data-id="${esc(record.id)}">${progress.mine ? "Update pledge" : "Make a pledge"}</button>` :
          availability.canSignUp ? `<button class="btn btn-primary" data-action="commit" data-id="${esc(record.id)}" data-active="true">${esc(actionLabel(plugin, record))}</button>` : ""}
        ${progress.mine ? `<button class="btn btn-outline" data-action="commit" data-id="${esc(record.id)}" data-active="false">${pledge ? "Withdraw pledge" : "Cancel my signup"}</button>` : ""}
      </div>
    </section>`;
  }
  return "";
}

function detail(state) {
  const record = recordOf(state, state.route.id);
  if (!record) return empty("board", "This activity is unavailable.", "", `<a class="btn btn-outline" href="${workspaceHref(state.circle.id, "board")}">Return to the aid board</a>`);
  const plugin = pluginOf(state, record.plugin);
  const related = state.circle.records.filter(item => item.id === record.related || item.related === record.id);
  const fields = plugin.fields.filter(field => record.data[field.id] && !["capacity", "goal"].includes(field.id));
  const isTwoColumns = plugin.workflow !== "list";
  const publication = state.circle.publications?.find(item => item.recordId === record.id);
  return `<div class="detail-crumb"><a class="text-link" href="${appUrl(state, plugin.id)}">${esc(plugin.name)}</a><span>/</span><span>Activity details</span></div>
    <div class="detail-title">
      <div>${category(plugin)}<h1>${esc(record.title)}</h1><p class="quiet">Posted by ${esc(nameOf(state, record.author))}</p></div>
      ${record.canEdit ? `<div class="button-row"><button class="btn btn-outline" data-action="edit" data-id="${esc(record.id)}">Edit activity</button>
      <button class="icon-button bordered" data-action="remove-record" data-id="${esc(record.id)}" aria-label="Remove activity" ${!record.canRemove ? 'disabled title="Mark the item returned before removing its listing"' : ""}>${icon("trash", 18)}</button></div>` : ""}
    </div>
    ${!demo && record.canPublish ? `<section class="panel detail-panel">
      <h2>Public listing</h2>
      ${publication ? `<p><a class="text-link" href="${pageHref({ page: "public-listing", id: publication.id })}">View public listing</a></p>` : ""}
      <div class="button-row">
        <button class="btn btn-outline" data-action="publish" data-id="${esc(record.id)}">${publication ? "Edit public listing" : "Publish listing"}</button>
        ${publication ? `<button class="btn btn-outline" data-action="unpublish" data-id="${esc(record.id)}">Unpublish</button>` : ""}
      </div>
    </section>` : ""}
    <div class="detail-layout${isTwoColumns ? "" : " detail-single"}">
      <div>
        <section class="panel detail-panel">
          <h2>Details</h2>
          ${record.description ? `<p class="preserve">${esc(record.description)}</p>` : ""}
          ${fields.length ? `<dl class="activity-fields">${fields.map(field => {
            const value = record.data[field.id];
            const label = field.type === "date" ? fullDate(value) : field.type === "time" ? hour(value) : field.type === "money" ? amount(value) : value;
            const url = field.type === "url" ? safeLink(value) : "";
            return `<div><dt>${esc(field.label)}</dt><dd>${url ? `<a class="text-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon("link", 15)}${esc(new URL(url).host)}</a>` : esc(label)}</dd></div>`;
          }).join("")}</dl>` : ""}
          ${!record.description && !fields.length ? '<p class="quiet">No details were added.</p>' : ""}
        </section>
        ${related.length ? `<section class="panel detail-panel related"><h2>Related activities</h2>${related.map(item => `<a class="related-row" href="${activityUrl(state, item.id)}">${categoryIcon(pluginOf(state, item.plugin), 17)}${esc(item.title)}</a>`).join("")}</section>` : ""}
      </div>
      ${commitmentPanel(state, record, plugin)}
    </div>`;
}

function directory(state) {
  const { canManage } = state.circle;
  return pageHeading("Utility directory", "Browse tools for your circle. Organizers can change which tools everyone can use.") +
    `<div class="card-grid directory-grid">${state.circle.plugins.filter(plugin => !demo || plugin.id !== "distros").map(plugin => `<article class="panel utility-card">
      ${categoryIcon(plugin, 24)}<h2>${esc(plugin.name)}</h2><p>${esc(plugin.about)}</p>
      <div class="utility-footer">
        <span class="utility-status">${plugin.enabled ? "Enabled for this circle" : "Disabled for this circle"}</span>
        ${plugin.enabled ? `<a class="text-link utility-open" href="${appUrl(state, plugin.id)}">Open ${esc(plugin.name)}</a>` : ""}
        ${canManage ? `<button class="btn btn-outline utility-manage" type="button" aria-label="${plugin.enabled ? "Disable" : "Enable"} for this circle: ${esc(plugin.name)}" data-action="toggle-plugin" data-id="${esc(plugin.id)}">${plugin.enabled ? "Disable" : "Enable"} for this circle</button>` : ""}
      </div>
    </article>`).join("")}</div>`;
}

function members(state) {
  const { circle, account } = state;
  const { canManage } = circle;
  return pageHeading("Circle settings", "Manage access to " + circle.name + ".") +
    `<div class="settings-grid">
      <section class="panel detail-panel"><div class="section-heading"><h2>Members</h2>
        ${canManage ? `<button class="btn btn-outline" data-action="invite">${icon("userPlus", 17)} Invite</button>` : ""}
      </div>
      <ul class="member-list">${circle.members.map(member => `<li class="list-row">
        ${avatar(member.name)}<div class="member-info"><strong>${esc(member.name)}${member.id === account.id ? " (you)" : ""}</strong><small>${member.role === "organizer" ? "Organizer" : "Member"}</small></div>
        ${member.canRemove ? `<button class="btn btn-outline" data-action="remove-member" data-id="${esc(member.id)}">Remove</button>` : ""}
      </li>`).join("")}</ul></section>
      <div>
        <section class="panel detail-panel"><div class="section-heading"><h2>Circle details</h2>
          ${canManage ? '<button class="btn btn-outline" data-action="edit-circle">Edit</button>' : ""}
        </div><dl class="activity-fields"><div><dt>Name</dt><dd>${esc(circle.name)}</dd></div><div><dt>Time zone</dt><dd>${esc(circle.timeZone)}</dd></div></dl></section>
        ${canManage && !demo ? `<section class="panel detail-panel related"><h2>Unused invitations</h2>
          ${circle.invites.length ? `<ul class="member-list">${circle.invites.map(item => `<li class="list-row"><div>
            <strong>${item.role === "organizer" ? "Organizer" : "Member"}</strong><small>Expires ${esc(timestamp(item.expiresAt, circle.timeZone))}</small></div>
            <button class="btn btn-outline" data-action="revoke-invite" data-id="${esc(item.id)}">Revoke</button>
          </li>`).join("")}</ul>` : '<p class="quiet">There are no unused invitations.</p>'}
        </section>` : ""}
      </div>
    </div>`;
}

function privacy() {
  return pageHeading("Privacy", demo ? "This private demo uses sample data." : "Your circle is invitation-only.") +
    `<div class="privacy-stack">
      ${demo ? `<section class="panel detail-panel"><h2>Browser-only demo</h2><p>Demo changes are stored in this browser. Use sample details as you explore. A self-hosted instance enables real accounts and invitations.</p></section>` : ""}
      <section class="panel detail-panel"><h2>Access</h2><p>Organizers create single-use invitations. Members sign in with a username and password and choose the display name shown to the circle. Activities are visible to members of that circle.</p></section>
      <section class="panel detail-panel"><h2>Data on your server</h2><p>Hestia stores activity details, display names, and circle settings without end-to-end encryption. Circle membership controls app access, but the server operator and anyone with a database backup can read this content. Use HTTPS to protect data in transit. Passkeys and PRF-based encryption are deferred.</p><p>Hestia makes no analytics requests. Recipe links open only when a member clicks them.</p></section>
    </div>`;
}

const pages = { overview, board, calendar, utility, activity: detail, directory, members, privacy, distros: renderDistros };

export function renderSettingsContent(appearance, account) {
  const palettes = appearance.palettes;
  return `<div class="page-heading"><div>
    <h1 id="user-settings-heading" tabindex="-1">User Settings</h1>

  </div></div>
    <div class="settings-panels">
      <section class="panel detail-panel"><h2>Appearance</h2>
        <p class="quiet" id="appearance-scope">Saved only in this browser, including before sign-in. Documentation follows your device instead.</p>
        <div class="form-stack">
          <div class="setting-control"><label class="field"><span>Mode</span><span class="setting-select"><select data-setting="appearance" aria-describedby="appearance-scope appearance-status">
            ${[["light", "Light"], ["dark", "Dark"], ["system", "System — follow your device"]].map(([value, label]) =>
              `<option value="${value}"${value === appearance.preference ? " selected" : ""}>${label}</option>`).join("")}
          </select>${icon("chevron", 16)}</span></label>
          <p class="quiet setting-status" id="appearance-status" role="status"></p></div>
          <div class="setting-control"><label class="field"><span>Palette</span><span class="setting-select"><select data-setting="palette" aria-describedby="appearance-scope palette-status">
            ${palettes.map(value => `<option value="${esc(value)}"${value === appearance.palette ? " selected" : ""}>${esc(value[0].toUpperCase() + value.slice(1))}</option>`).join("")}
          </select>${icon("chevron", 16)}</span></label>
          <p class="quiet setting-status" id="palette-status" role="status"></p></div>
        </div>
      </section>
      ${account ? `<section class="panel detail-panel"><h2>Edit profile</h2>
        <form data-form="profile" class="form-stack">
          <label class="field"><span>Display name</span><input name="name" aria-describedby="profile-name-hint" value="${esc(account.name)}" maxlength="60" autocomplete="nickname" required></label><p class="quiet field-hint" id="profile-name-hint">Shown to fellow circle members</p>
          <dl class="username-display"><dt>Username</dt><dd>${esc(account.handle)} <span class="quiet">Read-only</span></dd></dl>
          <p class="form-error" role="alert" hidden></p>
          <div><button class="btn btn-primary" type="submit">Save profile</button></div>
        </form>
      </section>` : ""}
    </div>`;
}

export function renderWorkspace(state, appearance) {
  const view = state.route.page === "user-settings" ? () => renderSettingsContent(appearance, demo ? null : state.account) : Object.hasOwn(pages, state.route.page) ? pages[state.route.page] : overview;
  return `<div class="shell">${sidebar(state)}<div class="drawer-backdrop" data-action="menu"></div>
    <div class="workspace">${topbar(state)}<main id="main" class="content" tabindex="-1">${view(state)}</main></div>
  </div>`;
}

export function publicStatusMessage({ page, listings = [], loading, failure = "", next, addedCount }) {
  const detail = page === "public-listing";
  const calendar = page === "public-calendar";
  const title = detail ? "public listing" : calendar ? "public calendar" : "public board";
  if (loading) return next ? "Loading more public listings…" : `Loading ${title}…`;
  if (failure === "unavailable") return "This public listing is unavailable.";
  if (failure === "retryable") return next ? "Couldn’t load more public listings." : detail ? "Couldn’t load this public listing." : `Couldn’t load the ${title}.`;
  if (detail) return "Public listing loaded.";
  if (addedCount === 0) return next ? "No listings added on this page. More listings are available." : "No more public listings.";
  if (!listings.length) return calendar ? "No public events scheduled." : "No public listings.";
  const count = addedCount ?? listings.length;
  const noun = calendar ? "event" : "listing";
  return `${count}${addedCount === undefined ? "" : " more"} public ${noun}${count === 1 ? "" : "s"} loaded.${next ? " More listings are available." : ""}`;
}

export function renderPublic({ page, listings, next, loading, failure = "" }, signedIn) {
  const calendar = page === "public-calendar";
  const detail = page === "public-listing";
  const title = detail ? listings[0]?.title ?? (failure === "unavailable" ? "Listing unavailable" : "Public listing") : calendar ? "Public calendar" : "Public board";
  const statusCopy = publicStatusMessage({ page, listings, next, loading, failure }).replace(/\.$/, "");
  const entries = listings.map(listing => {
    const date = listing.startsAt && listing.timeZone && !listing.allDay
      ? new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "long", timeZone: listing.timeZone }).format(new Date(listing.startsAt))
      : listing.date ? fullDate(listing.date) + (listing.time ? " · " + hour(listing.time) + " local time" : "") : "";
    return `<article class="${detail ? "" : "panel detail-panel"}">
      ${detail ? "" : `<h2><a class="text-link" href="${pageHref({ page: "public-listing", id: listing.id })}">${esc(listing.title)}</a></h2>`}
      ${date ? `<p class="quiet">${esc(date)}</p>` : ""}
      ${listing.sourceName ? `<p class="quiet">${esc(listing.sourceName)} · Public</p>` : ""}
      ${listing.summary ? `<p class="preserve">${esc(listing.summary)}</p>` : ""}
      ${listing.location ? `<p>${esc(listing.location)}</p>` : ""}
      ${/^https:\/\//.test(listing.videoLink || '') ? `<p><a class="text-link" href="${esc(listing.videoLink)}" rel="noreferrer noopener">Join video call</a></p>` : ""}
    </article>`;
  }).join("");
  return `<div class="account-shell">${brand()}<main id="main" class="account-card public-card panel" tabindex="-1">
    <nav class="button-row public-nav" aria-label="Public pages">
      <a class="btn btn-link" href="${pageHref({ page: "public" })}" ${page === "public" ? 'aria-current="page"' : ""}>Public board</a>
      <a class="btn btn-link" href="${pageHref({ page: "public-calendar" })}" ${calendar ? 'aria-current="page"' : ""}>Public calendar</a>
      <a class="btn btn-link" href="${pageHref({ page: "overview" })}">${signedIn ? "Workspace" : "Sign in"}</a>
    </nav>
    <h1>${esc(title)}</h1>
    ${entries ? `<div class="privacy-stack">${entries}</div>` : ""}
    ${loading ? `<p id="public-loading" tabindex="-1">${esc(statusCopy)}</p>` : ""}
    ${failure === "unavailable" ? `<p>This link doesn’t lead to a current public listing</p>
      <a class="btn btn-outline public-recovery" href="${pageHref({ page: "public" })}">Back to public board</a>` : ""}
    ${failure === "retryable" ? `<p>${esc(statusCopy)}</p>
      <button class="btn btn-outline" data-action="more-public">Try again</button>` : ""}
    ${!listings.length && !failure && !loading ? `<p>${esc(statusCopy)}</p>` : ""}
    ${next && !loading && !failure ? '<button class="btn btn-outline public-more" data-action="more-public">Load more</button>' : ""}
  </main></div>`;
}

export function renderAccount(state, appearance) {
  if (state.account && state.route.page === "user-settings") return `<div class="account-shell">${brand()}<main class="account-card settings-account-card panel" id="main" tabindex="-1"><a class="text-link" href="${pageHref({ page: "overview" })}">Back to circles</a>${renderSettingsContent(appearance, state.account)}</main></div>`;
  if (state.account) return `<div class="account-shell">${brand()}<main class="account-card panel" id="main">
    <h1>Find your circle</h1><p>You can start a new circle or join one with an invitation.</p>
    <div class="button-row"><button class="btn btn-primary" data-action="create-circle">Create a circle</button>
    <button class="btn btn-outline" data-action="accept-invite">Join with an invite</button>
    <a class="btn btn-link" href="${pageHref({ page: "public" })}">Public board</a></div>
    <div class="button-row">${settingsGear()}<button class="btn btn-link" data-action="logout">Sign out</button></div></main></div>`;

  const mode = state.authMode || (state.needsSetup ? "setup" : state.inviteCode ? "register" : "login");
  const register = mode === "register";
  const setup = mode === "setup";
  const info = setup ? "Use the setup code from your server logs to create the first organizer and circle." :
    register ? "Choose a username and display name for your invitation." : "Sign in to your mutual aid circle.";
  return `<div class="account-shell">${brand()}<main class="account-card panel" id="main">
    <h1>${setup ? "Set up Hestia" : register ? "Join a circle" : "Welcome back"}</h1>
    <p>${info}</p>
    <form data-form="auth" data-mode="${mode}" class="form-stack">
      ${setup ? '<label class="field"><span>Setup code</span><input name="code" autocomplete="off" required value=""></label>' : ""}
      ${register ? `<label class="field"><span id="registration-invite-label">Invite link or code</span>
        <input name="code" aria-labelledby="registration-invite-label" aria-describedby="registration-invite-hint" autocomplete="off" required value="${esc(state.inviteCode)}">
        <small id="registration-invite-hint">Paste the full invitation link or enter its code.</small></label>` : ""}
      ${setup || register ? '<label class="field"><span>Display name</span><input name="name" required maxlength="60" autocomplete="nickname"></label>' : ""}
      <label class="field"><span>Username</span><input name="handle" required minlength="3" maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
      <label class="field"><span>Password</span><input name="password" type="password" required ${setup || register ? 'minlength="12"' : ""} maxlength="128" autocomplete="${setup || register ? "new-password" : "current-password"}"></label>
      ${setup ? `<label class="field"><span>Circle name</span><input name="circleName" maxlength="60" required></label>
        <label class="field"><span>Time zone</span><input name="timeZone" required value="${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}"></label>` : ""}
      <p class="form-error" role="alert" hidden></p>
      <button type="submit" class="btn btn-primary">${setup ? "Create circle" : register ? "Join circle" : "Sign in"}</button>
    </form>
    ${setup ? "" : `<button class="btn btn-link" data-action="auth-mode" data-id="${register ? "login" : "register"}">${register ? "Already have an account? Sign in" : "Join with an invite"}</button>`}
    ${demo ? "" : `<a class="btn btn-link" href="${pageHref({ page: "public" })}">Public board</a>`}
  </main></div>`;
}
