import { request } from "./request.mjs";
import { bindCalendarPreview, calendarFeedDialog } from "./calendar-feed-preview.mjs";
import { pageHref } from "./routes.mjs";
import { todayIn } from "./common/display.mjs";
import { demo } from "./config.mjs";
import { activityResults, brand, circleToday, matchingRecords, pluginOf, publicStatusMessage, recordOf, renderAccount, renderPublic, renderWorkspace } from "./views.mjs"
import { acceptInvite, activityForm, chooseUtility, circleForm, confirmRemoval, inviteForm, inviteLink, pledgeForm, publicationForm } from "./dialogs.mjs";
import { createDistroHandlers, filterDistroAllergens, updateDistroInputs } from "./distro-actions.mjs";
import { loadDistroPage, renderDistros } from "./distro-views.mjs";

const app = document.querySelector("#app");
const initialRoute = app.dataset.route ? JSON.parse(app.dataset.route) : { page: "overview" };
const modal = document.querySelector("#modal");
const publicAnnouncement = document.querySelector("#public-announcement");
const toast = document.querySelector("#toast");
const calendarStatus = document.querySelector("#calendar-status");
const state = {
  account: null, circles: [], circle: null, needsSetup: false, authMode: "", inviteCode: "",
  route: { page: "overview", id: "" }, mode: "open", filter: "all", query: "",
  month: "", day: "", publicPage: null, distroPublic: null
};
let working = false;
let toastTimeout;
let availabilityRefreshAt = Infinity;
let refreshingCircle = false;
let announcementTimer;
let disposeCalendarPreview;
let calendarDialogGeneration = 0;

const sidebarDestinationKey = "hestia-sidebar-destination";
const drawerBreakpoint = window.matchMedia("(max-width: 830px)");
let demoDrawerDestination;

function consumeDrawerDestination() {
  try {
    const destination = sessionStorage.getItem(sidebarDestinationKey);
    sessionStorage.removeItem(sidebarDestinationKey);
    return destination === location.href;
  } catch {
    return false;
  }
}

const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.has("invite")) {
  state.inviteCode = fragment.get("invite");
  history.replaceState(null, "", location.pathname + location.search);
}

const selectedKey = "common-ground-circle";
function rememberCircle(id) {
  try {
    if (id) sessionStorage.setItem(selectedKey, id);
    else sessionStorage.removeItem(selectedKey);
  } catch {
    // The current circle remains selected in this tab.
  }
}

function rememberedCircle() {
  try {
    return sessionStorage.getItem(selectedKey);
  } catch {
    return "";
  }
}

function updateCircle(circle) {
  state.circle = circle;
  availabilityRefreshAt = performance.now() + (circle?.availabilityRefreshIn ?? Infinity);
}

function applySession(session) {
  state.account = session.account;
  state.circles = session.circles;
  state.needsSetup = session.needsSetup;
  if (!state.account) updateCircle(null);
}

function pathFor(action = "") {
  return "/api/circles/" + encodeURIComponent(state.circle.id) + (action ? "/" + action : "");
}

function currentRoute() {
  if (!demo) return history.state?.route ?? initialRoute;
  const [page, id] = location.hash.slice(2).split("/");
  const valid = ["overview", "board", "calendar", "utility", "activity", "directory", "members", "privacy", "user-settings"].includes(page);
  return { page: valid ? page : "overview", id };
}

async function handleRoute(route = currentRoute(), focusDestination = false) {
  const previous = state.route;
  const { page, id } = route;
  const publicDistro = page === "public-distro";
  state.distroPublic = publicDistro ? { loading: true } : null;
  const publicRoute = ["public", "public-calendar", "public-listing"].includes(page);
  state.publicPage = publicRoute ? { page, id, listings: [], next: null, loading: false, failure: "" } : null;
  if (!publicRoute && publicAnnouncement.textContent) publicAnnouncement.textContent = "";
  const [editId, token] = publicDistro ? (new URLSearchParams(location.hash.slice(1)).get("edit") ?? "").split(".") : [];
  const guestEdit = /^[a-f0-9-]{36}$/.test(editId) && /^[A-Za-z0-9_-]{43}$/.test(token) ? { id: editId, token } : null;
  state.route = { ...route, guestEdit };
  if (["page", "id", "circleId", "entryId", "target", "calendar"].some(key => previous[key] !== route[key])) {
    state.query = "";
    window.scrollTo(0, 0);
  }
  closeMenu();
  closeModal();
  const destination = state.route;
  const circleId = route.circleId ?? preferredCircleId();
  if (publicDistro) await loadPublicDistro();
  else if (publicRoute) await loadPublicPage();
  else if (state.account && circleId && state.circle?.id !== circleId) await loadWorkspace(destination, circleId);
  else await renderPrivateRoute();
  if (focusDestination && state.route === destination && !drawerOpen() && !modal.open) {
    const target = document.querySelector("#user-settings-heading") ?? document.querySelector("#main");
    if (target && !target.hasAttribute("tabindex")) target.tabIndex = -1;
    target?.focus();
  }
}

function navigate(route, focusDestination = false) {
  const href = pageHref(route);
  const current = demo ? location.hash : location.pathname + location.search + location.hash;
  if (current !== href) history.pushState({ route }, "", href);
  return handleRoute(route, focusDestination);
}

function renderPrivateRoute() {
  const { page, entryId } = state.route;
  const result = page === "distros" && entryId && state.circle ? loadDistroPage(state, request, render) : render();
  if (page === "user-settings") document.querySelector("#user-settings-heading")?.focus();
  else if (page === "distros") document.querySelector("#main")?.focus();
  return result;
}

function render() {
  clearTimeout(announcementTimer);
  calendarStatus.textContent = "";
  app.innerHTML = state.distroPublic ? `<div class="distro-public-shell">${brand()}<main id="main" tabindex="-1">${renderDistros(state)}</main></div>` : state.publicPage ? renderPublic(state.publicPage, Boolean(state.account)) :
    state.circle ? renderWorkspace(state, window.hestiaAppearance) : renderAccount(state, window.hestiaAppearance);
  const sidebar = document.querySelector("#sidebar");
  if (drawerOpen() && drawerBreakpoint.matches && sidebar) openMenu();
  else {
    closeMenu();
    if (sidebar) sidebar.inert = drawerBreakpoint.matches;
  }
}

async function loadPublicDistro() {
  const route = state.route;
  await loadDistroPage(state, request, render);
  if (state.route === route) document.querySelector("#main")?.focus();
}

async function loadPublicPage() {
  const page = state.publicPage;
  if (!page || page.loading) return;
  const cursor = page.next;
  page.loading = true;
  page.failure = "";
  const hadFocus = document.activeElement?.matches('[data-action="more-public"]');
  render();
  const status = document.querySelector("#public-loading");
  if (hadFocus) status?.focus();
  publicAnnouncement.textContent = publicStatusMessage(page);
  try {
    const query = new URLSearchParams();
    if (cursor) query.set("after", cursor);
    if (page.page === "public-calendar") query.set("calendar", "1");
    if (page.page === "public-listing") {
      const listing = await request("/api/public-listings/" + encodeURIComponent(page.id));
      page.listings = [listing];
    } else {
      const { listings, next } = await request("/api/public-listings?" + query);
      page.listings.push(...listings);
      page.next = next;
      page.addedCount = cursor ? listings.length : undefined;
    }
  } catch (error) {
    page.failure = page.page === "public-listing" && error?.status === 404 ? "unavailable" : "retryable";
  } finally {
    page.loading = false;
    if (state.publicPage === page) {
      const restoreFocus = hadFocus && document.activeElement === status;
      render();
      if (restoreFocus) {
        (document.querySelector('[data-action="more-public"], .public-recovery') ?? document.querySelector("#main"))?.focus({ preventScroll: true });
      }
      publicAnnouncement.textContent = publicStatusMessage(page);
    }
  }
}

function results() {
  clearTimeout(announcementTimer);
  const grid = document.querySelector("#activity-results");
  if (!grid) return;
  const records = matchingRecords(state);
  grid.innerHTML = activityResults(state, records);
  const status = document.querySelector("#activity-count");
  if (status) announcementTimer = setTimeout(() => {
    const message = records.length + (records.length === 1 ? " activity" : " activities");
    if (status.isConnected && message !== status.textContent) status.textContent = message;
  }, 400);
}

function note(message, error = false) {
  clearTimeout(toastTimeout);
  toast.textContent = message;
  toast.classList.toggle("toast-error", error);
  toast.hidden = false;
  toastTimeout = setTimeout(() => { toast.hidden = true; }, 3800);
}

function drawerOpen() {
  return document.body.classList.contains("drawer-open");
}

function setDrawerOpen(open) {
  document.body.classList.toggle("drawer-open", open);
  const toggle = document.querySelector(".menu-toggle");
  toggle?.setAttribute("aria-expanded", String(open));
  toggle?.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
  const sidebar = document.querySelector("#sidebar");
  if (sidebar) sidebar.inert = !open && drawerBreakpoint.matches;
  if (open) {
    sidebar?.setAttribute("role", "dialog");
    sidebar?.setAttribute("aria-modal", "true");
  } else {
    sidebar?.removeAttribute("role");
    sidebar?.removeAttribute("aria-modal");
  }
  for (const element of document.querySelectorAll(".workspace, .skip, .public-help")) element.inert = open;
}

function closeMenu(restore = false) {
  if (!drawerOpen()) return;
  setDrawerOpen(false);
  if (restore) document.querySelector(".menu-toggle")?.focus();
}

function openMenu() {
  setDrawerOpen(true);
  if (!modal.open) document.querySelector(".drawer-close")?.focus();
}

function toggleMenu() {
  if (drawerOpen()) closeMenu(true);
  else if (drawerBreakpoint.matches) openMenu();
}

function drawerTab(event) {
  const sidebar = document.querySelector("#sidebar");
  const items = [...sidebar.querySelectorAll("a[href], button:enabled, summary")].filter(item =>
    !item.matches("details:not([open]) > :not(summary), details:not([open]) > :not(summary) *") &&
    item.getClientRects().length && getComputedStyle(item).visibility === "visible"
  );
  const first = items[0];
  const last = items.at(-1);
  const active = document.activeElement;
  if (!sidebar.contains(active) || active === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

function showModal(markup) {
  ++calendarDialogGeneration;
  disposeCalendarPreview?.();
  disposeCalendarPreview = undefined;
  modal.innerHTML = markup;
  if (!modal.open) modal.showModal();
  modal.querySelector("[autofocus]")?.focus();
}

function closeModal() {
  ++calendarDialogGeneration;
  disposeCalendarPreview?.();
  disposeCalendarPreview = undefined;
  if (modal.open) modal.close();
}

function openCalendarFeed(feed = null) {
  const circleId = state.circle.id;
  const base = pathFor('calendar-feeds');
  showModal(calendarFeedDialog(feed));
  const root = modal.querySelector('[data-calendar-preview]');
  const target = feed ? base + '/' + encodeURIComponent(feed.id) : base;
  async function changeFeed(path, input) {
    const result = await request(path, input);
    if (state.circle?.id !== circleId) return;
    updateCircle(result.circle);
    if (modal.querySelector('[data-calendar-preview]') === root) closeModal();
    render();
  }
  disposeCalendarPreview = bindCalendarPreview(modal, url => request(base + '/preview', { url }), {
    feed,
    save: values => changeFeed(feed ? target + '/edit' : target, feed ? { name: values.name, visibility: values.visibility } : values),
    remove: () => changeFeed(target + '/remove', {})
  });
}

async function selectCircle(id, reset = true, expectedRoute, focusDestination = false) {
  const circle = id ? await request("/api/circles/" + encodeURIComponent(id)) : null;
  if (expectedRoute && state.route !== expectedRoute) return;
  updateCircle(circle);
  rememberCircle(id);
  state.filter = "all";
  state.month = "";
  state.day = "";
  if (reset) return navigate({ page: "overview", circleId: id }, focusDestination);
}

function preferredCircleId() {
  return (state.circles.find(circle => circle.id === rememberedCircle()) ?? state.circles[0])?.id;
}

async function loadWorkspace(route, circleId) {
  app.innerHTML = '<main id="main" class="boot"><p role="status">Loading workspace…</p></main>';
  try {
    await selectCircle(circleId, false, route);
  } catch (error) {
    if (state.route === route) {
      app.innerHTML = error.status === 404 ? '<main id="main" class="boot"><p>This circle is unavailable.</p><a href="/">Open Hestia</a></main>' :
        '<main id="main" class="boot"><p>Hestia could not open. Reload to try again.</p></main>';
    }
    return;
  }
  if (state.route === route) return renderPrivateRoute();
}

async function fillFromSession(session, initial = false) {
  applySession(session);
  if (initial) await handleRoute(currentRoute(), !demo && consumeDrawerDestination());
  else await selectCircle(session.selectedCircle ?? preferredCircleId());
  if (state.account && state.inviteCode && !demo) showModal(acceptInvite(state.inviteCode));
}

async function change(operation, values) {
  const result = await request(pathFor("change"), { operation, ...values });
  updateCircle(result.circle);
  return result;
}

async function circleSetting(action, input) {
  const result = await request(pathFor(action), input);
  updateCircle(result.circle);
  return result;
}

function formError(form, error) {
  const field = form.querySelector(".form-error");
  if (field) {
    field.textContent = error.message;
    field.hidden = false;
  } else {
    note(error.message, true);
  }
}

async function run(task, control, form) {
  if (working) return;
  working = true;
  if (control) control.disabled = true;
  try {
    await task();
  } catch (error) {
    if (error.status === 401 && state.account && !demo) {
      const session = await request("/api/session").catch(() => null);
      if (session && !session.account) {
        applySession(session);
        closeModal();
        render();
        note("Your session expired. Sign in again.", true);
        return;
      }
    }
    if (form) formError(form, error);
    else note(error.message, true);
  } finally {
    if (control) control.disabled = false;
    working = false;
  }
}

function selectedDate(delta) {
  const month = state.month || circleToday(state).slice(0, 7);
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + delta, 1));
  const next = date.toISOString().slice(0, 10);
  state.month = next.slice(0, 7);
  state.day = next;
  render();
  calendarAnnouncement();
  document.querySelector('[data-action="calendar-' + (delta > 0 ? "next" : "prev") + '"]')?.focus();
}

function focusDay() {
  document.querySelector('[data-action="select-day"][aria-pressed="true"]')?.focus();
}

function calendarAnnouncement() {
  const label = document.querySelector('[data-action="select-day"][aria-pressed="true"]')?.getAttribute("aria-label");
  calendarStatus.textContent = label ? "Agenda: " + label : "";
}

function inviteCode(value) {
  try {
    return new URLSearchParams(new URL(value.trim()).hash.slice(1)).get("invite") || value.trim();
  } catch {
    return value.trim();
  }
}

const distroHandlers = createDistroHandlers({ state, request, change, render, navigate, selectCircle, showModal, closeModal, note, run });
function updateBoardMode(mode) {
  state.mode = mode;
  document.querySelectorAll('[data-action="board-mode"]').forEach(control => control.setAttribute("aria-pressed", String(control.dataset.id === mode)));
  results();
  document.querySelector('[data-action="board-mode"][data-id="' + mode + '"]')?.focus();
}

function resetActivitySearch(clearFilter) {
  state.query = "";
  if (clearFilter) state.filter = "all";
  const search = document.querySelector('[data-filter="query"]');
  const utility = document.querySelector('[data-filter="plugin"]');
  if (search) search.value = "";
  if (clearFilter && utility) utility.value = "all";
  results();
  search?.focus();
}

const actions = {
  "menu-close": () => closeMenu(true),
  ...distroHandlers.action,
  menu: toggleMenu,
  close: closeModal,
  new() {
    const plugin = state.route.page === "utility" ? pluginOf(state, state.route.id) : null;
    if (plugin?.enabled) showModal(activityForm(state, plugin));
    else showModal(chooseUtility(state));
  },
  "new-entry"(button) {
    const plugin = pluginOf(state, button.dataset.id);
    if (plugin?.enabled) showModal(activityForm(state, plugin));
  },
  edit(button) {
    const record = recordOf(state, button.dataset.id);
    if (record) showModal(activityForm(state, pluginOf(state, record.plugin), record));
  },
  pledge(button) {
    const record = recordOf(state, button.dataset.id);
    if (record) showModal(pledgeForm(record));
  },
  commit(button) {
    run(async () => {
      const { id, active, slot } = button.dataset;
      await change("commitment.set", { id, active: active === "true", slot });
      render();
      note(active === "true" ? "Signup saved." : "Commitment removed.");
    }, button);
  },
  "borrow-item"(button) {
    run(async () => {
      try {
        await change("loan.checkout", { id: button.dataset.id });
      } catch (error) {
        if (error.status === 409) {
          updateCircle(await request(pathFor()));
          render();
        }
        throw error;
      }
      render();
      note("Item checked out to you.");
    }, button);
  },
  "return-item"(button) {
    run(async () => {
      try {
        await change("loan.return", { id: button.dataset.id, loanId: button.dataset.loanId });
      } catch (error) {
        if (error.status === 409) {
          updateCircle(await request(pathFor()));
          render();
        }
        throw error;
      }
      render();
      note("Item marked returned and available again.");
    }, button);
  },
  "refresh-items"(button) {
    run(async () => {
      updateCircle(await request(pathFor()));
      render();
      note("Availability refreshed.");
    }, button);
  },
  "board-mode"(button) {
    updateBoardMode(button.dataset.id);
  },
  "clear-filters"() {
    resetActivitySearch(true);
  },
  "clear-search"() {
    resetActivitySearch(false);
  },
  "show-all"() {
    updateBoardMode("all");
  },
  "browse-open"() {
    updateBoardMode("open");
  },
  "see-all-activities"() {
    state.query = "";
    state.filter = "all";
    state.mode = "all";
    navigate({ page: "board", circleId: state.circle.id });
    document.querySelector('[data-action="board-mode"][data-id="all"]')?.focus();
  },
  "add-calendar"() {
    if (demo || !state.circle?.canManage) return;
    openCalendarFeed();
  },
  "refresh-calendar"(button) {
    if (demo || !state.circle?.canManage) return;
    const circleId = state.circle.id;
    const route = state.route;
    const path = pathFor('calendar-feeds/' + encodeURIComponent(button.dataset.id) + '/refresh');
    run(async () => {
      const result = await request(path, {});
      if (state.circle?.id !== circleId || state.route !== route) return;
      updateCircle(result.circle);
      render();
    }, button);
  },
  "edit-calendar"(button) {
    if (demo || !state.circle?.canManage) return;
    const circleId = state.circle.id;
    const route = state.route;
    const path = pathFor('calendar-feeds/' + encodeURIComponent(button.dataset.id));
    const generation = ++calendarDialogGeneration;
    run(async () => {
      const feed = await request(path);
      if (state.circle?.id !== circleId || state.route !== route || generation !== calendarDialogGeneration) return;
      openCalendarFeed(feed);
    }, button);
  },
  "calendar-prev": () => selectedDate(-1),
  "calendar-next": () => selectedDate(1),
  "calendar-today"() {
    state.day = circleToday(state);
    state.month = state.day.slice(0, 7);
    render();
    focusDay();
    calendarAnnouncement();
  },
  "select-day"(button) {
    const changed = (state.day || circleToday(state)) !== button.dataset.id;
    state.day = button.dataset.id;
    state.month = state.day.slice(0, 7);
    render();
    focusDay();
    if (changed) calendarAnnouncement();
  },
  "toggle-plugin"(button) {
    run(async () => {
      const plugin = pluginOf(state, button.dataset.id);
      const circleId = state.circle.id;
      const route = state.route;
      button.setAttribute("aria-disabled", "true");
      try {
        const { circle } = await request(pathFor("change"), { operation: "plugin.set", plugin: plugin.id, enabled: !plugin.enabled });
        if (state.circle?.id !== circleId) return;
        updateCircle(circle);
        if (state.filter === plugin.id) state.filter = "all";
        if (state.route !== route) return;
        const restoreFocus = document.activeElement === button;
        render();
        if (restoreFocus) document.querySelector('[data-action="toggle-plugin"][data-id="' + CSS.escape(plugin.id) + '"]')?.focus();
        note(plugin.name + (plugin.enabled ? " disabled for this circle." : " enabled for this circle."));
      } finally {
        button.removeAttribute("aria-disabled");
      }
    });
  },
  "remove-record"(button) {
    const record = recordOf(state, button.dataset.id);
    const lending = record && pluginOf(state, record.plugin).workflow === "lending";
    showModal(confirmRemoval("record", button.dataset.id, lending ? "Remove this listing?" : "Remove this activity?",
      lending ? "The item listing will be deleted from the circle. Checked-out items must be marked returned first." : "The activity and its signup or pledge history will be deleted from the circle.",
      lending ? "Remove listing" : "Remove activity"));
  },
  publish(button) {
    const record = recordOf(state, button.dataset.id);
    if (record) showModal(publicationForm(record, state.circle.publications.find(item => item.recordId === record.id)));
  },
  unpublish(button) {
    showModal(confirmRemoval("publication", button.dataset.id, "Unpublish this listing?",
      "It will be removed from Hestia’s public pages. The activity stays in your circle.", "Unpublish listing"));
  },
  "more-public": loadPublicPage,
  "remove-member"(button) {
    const member = state.circle.members.find(item => item.id === button.dataset.id);
    if (member) showModal(confirmRemoval("member", member.id, "Remove " + member.name + "?", "This member will lose access and their signups and pledges will be released.", "Remove member"));
  },
  "revoke-invite"(button) {
    showModal(confirmRemoval("invite", button.dataset.id, "Revoke this invitation?", "The unused link will stop working.", "Revoke invitation"));
  },
  "switch-circle"(button) {
    closeModal();
    run(() => selectCircle(button.dataset.id, true, undefined, drawerOpen()), button);
  },
  "create-circle": () => showModal(circleForm()),
  "edit-circle": () => showModal(circleForm(state.circle)),
  "accept-invite": () => showModal(acceptInvite(state.inviteCode)),
  invite: () => showModal(inviteForm()),
  "copy-invite"() {
    run(async () => {
      const field = document.querySelector("#invite-link");
      try {
        await navigator.clipboard.writeText(field.value);
        note("Invite link copied.");
      } catch {
        field.focus();
        field.select();
        note("Copy the selected invitation link.");
      }
    });
  },
  async logout(button) {
    await run(async () => {
      await request("/api/logout", {});
      state.account = null;
      state.circles = [];
      updateCircle(null);
      state.authMode = "";
      rememberCircle("");
      navigate({ page: "overview" });
    }, button);
  },
  "auth-mode"(button) {
    state.authMode = button.dataset.id;
    render();
  }
};

const forms = {
  ...distroHandlers.forms,
  async auth(form, values) {
    const mode = form.dataset.mode;
    const data = { handle: values.handle, password: values.password };
    if (mode === "register" || mode === "setup") {
      Object.assign(data, { name: values.name, code: inviteCode(values.code ?? "") });
      if (mode === "setup") Object.assign(data, { circleName: values.circleName, timeZone: values.timeZone });
    }
    const result = await request("/api/" + mode, data);
    if (mode === "register") state.inviteCode = "";
    state.authMode = "";
    await fillFromSession(result, mode === "login" && (Boolean(state.route.circleId) || state.route.page === "user-settings"));
  },
  async profile(_form, values) {
    const session = await request("/api/profile", { name: values.name });
    const circleId = state.circle?.id;
    state.account = session.account;
    state.circles = session.circles;
    if (circleId) updateCircle(await request("/api/circles/" + encodeURIComponent(circleId)));
    renderPrivateRoute();
    note("Profile updated.");
  },
  async activity(form, values) {
    const { plugin, id } = form.dataset;
    const data = Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith("f-")).map(([key, value]) => [key.slice(2), value]));
    const input = { plugin, title: values.title, description: values.description, related: values.related, data };
    if (id) input.id = id;
    const result = await change("record.save", input);
    closeModal();
    navigate({ page: "activity", circleId: state.circle.id, id: result.id });
    note(id ? "Activity updated." : "Activity posted.");
  },
  async publication(form, values) {
    await circleSetting("publish/" + encodeURIComponent(form.dataset.id), values);
    closeModal();
    render();
    note("Public listing saved.");
  },
  async pledge(form, values) {
    await change("commitment.set", { id: form.dataset.id, active: true, amount: values.amount });
    closeModal();
    render();
    note("Pledge saved.");
  },
  async "create-circle"(_form, values) {
    const result = await request("/api/circles", values);
    closeModal();
    await fillFromSession(result);
    note("Circle created.");
  },
  async "edit-circle"(_form, values) {
    const result = await circleSetting("settings", values);
    applySession(result);
    closeModal();
    render();
    note("Circle updated.");
  },
  async invite(_form, values) {
    const result = await circleSetting("invite", { role: values.role });
    render();
    showModal(inviteLink(result.code, { role: values.role, expiresAt: result.expiresAt, timeZone: state.circle.timeZone }));
  },
  async "accept-invite"(_form, values) {
    const result = await request("/api/accept-invite", { code: inviteCode(values.code) });
    state.inviteCode = "";
    closeModal();
    await fillFromSession(result);
    note("You joined the circle.");
  },
  async remove(form) {
    const { kind, id } = form.dataset;
    if (kind === "record") await change(kind + ".remove", { id });
    else {
      const action = { member: "remove-member", invite: "revoke-invite", publication: "unpublish" }[kind];
      await circleSetting(action + "/" + encodeURIComponent(id), {});
    }
    closeModal();
    if (kind === "record") navigate({ page: "board", circleId: state.circle.id });
    else render();
    note({ invite: "Invitation revoked.", publication: "Listing unpublished." }[kind] ?? "Removed from the circle.");
  }
};

document.addEventListener("click", event => {
  const button = event.target.closest("[data-action]");
  if (button && Object.hasOwn(actions, button.dataset.action)) {
    actions[button.dataset.action](button);
  }
  const sidebarLink = event.target.closest("#sidebar a[href]");
  if (sidebarLink && drawerOpen() && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
    if (demo) {
      if (sidebarLink.href === location.href) {
        event.preventDefault();
        return handleRoute(currentRoute(), true);
      }
      demoDrawerDestination = sidebarLink.href;
    } else {
      try { sessionStorage.setItem(sidebarDestinationKey, sidebarLink.href); } catch {}
      closeMenu();
    }
  }
  if (!event.target.closest(".circle-picker")) document.querySelector(".circle-picker[open]")?.removeAttribute("open");
  if (event.target.closest('a[href^="#/"]')) {
    closeMenu();
    closeModal();
  }
});

document.addEventListener("submit", event => {
  const form = event.target;
  const name = form.dataset.form;
  if (!Object.hasOwn(forms, name)) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  run(() => forms[name](form, values), event.submitter, form);
});

document.addEventListener("input", event => {
  filterDistroAllergens(event.target);
  if (event.target.dataset.filter === "query") {
    state.query = event.target.value;
    results();
  }
});

document.addEventListener("change", event => {
  updateDistroInputs(event.target);
  if (event.target.dataset.setting === "palette") {
    const saved = window.hestiaAppearance.setPalette(event.target.value);
    document.querySelector("#palette-status").textContent = saved ? "Palette saved on this browser." :
      "Browser storage is unavailable. This choice applies until this page closes.";
  }
  if (event.target.dataset.setting === "appearance") {
    const saved = window.hestiaAppearance.set(event.target.value);
    document.querySelector("#appearance-status").textContent = saved ? "Appearance saved on this browser." :
      "Browser storage is unavailable. This choice applies until this page closes.";
  }
  if (event.target.dataset.filter === "plugin") {
    state.filter = event.target.value;
    results();
  }
});

document.addEventListener("keydown", event => {
  if (event.target.matches('[name="allergen-filter"]') && event.key === "Enter") event.preventDefault();
  if (drawerOpen() && !modal.open) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab") drawerTab(event);
  }
});
modal.addEventListener("cancel", closeModal);
modal.addEventListener("close", () => {
  if (!modal.open) {
    disposeCalendarPreview?.();
    disposeCalendarPreview = undefined;
  }
});
modal.addEventListener("click", event => {
  if (event.target === modal) closeModal();
});
drawerBreakpoint.addEventListener("change", event => {
  const sidebar = document.querySelector("#sidebar");
  if (!sidebar) return;
  if (event.matches) {
    const hadFocus = sidebar.contains(document.activeElement);
    sidebar.inert = true;
    if (hadFocus) document.querySelector(".menu-toggle")?.focus();
  } else {
    const wasOpen = drawerOpen();
    closeMenu();
    sidebar.inert = false;
    const active = document.activeElement;
    if (wasOpen && !modal.open && (!sidebar.contains(active) || active.matches(".drawer-close"))) {
      (sidebar.querySelector('[aria-current="page"]') ?? sidebar.querySelector(".brand"))?.focus();
    }
  }
});
if (demo) window.addEventListener("hashchange", () => {
  const focusDestination = demoDrawerDestination === location.href;
  demoDrawerDestination = undefined;
  if (location.hash !== "#main") handleRoute(currentRoute(), focusDestination);
});
else window.addEventListener("popstate", () => {
  if (location.hash !== "#main") handleRoute();
});

async function refreshCircle() {
  if (refreshingCircle || working || state.publicPage || state.distroPublic || !state.circle || document.hidden || modal.open) return;
  const before = state.circle;
  const route = state.route;
  if (route.circleId && route.circleId !== before.id) return;
  const refreshAvailability = demo ? before.availabilityDate !== todayIn(before.timeZone) :
    performance.now() >= availabilityRefreshAt;
  if (!refreshAvailability) return;
  refreshingCircle = true;
  try {
    const updated = await request(pathFor());
    if (state.route !== route || state.circle !== before || working || modal.open) return;
    updateCircle(updated);
    if (updated.availabilityDate !== before.availabilityDate && state.route.page !== "user-settings") return render();
  } catch (error) {
    if (error.status === 401 || error.status === 404) {
      const session = await request("/api/session").catch(() => null);
      if (session && state.route === route && state.circle === before) await fillFromSession(session);
    }
  } finally {
    refreshingCircle = false;
  }
}

try {
  await fillFromSession(await request("/api/session"), true);
  setInterval(refreshCircle, 12000);
} catch {
  app.innerHTML = '<main id="main" class="boot"><p>Hestia could not open. Reload to try again.</p></main>';
}
