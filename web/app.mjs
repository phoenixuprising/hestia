import { demo } from "./config.mjs";
import { cardGrid, chatLog, circleToday, matchingRecords, pluginOf, recordOf, renderAccount, renderWorkspace } from "./views.mjs";
import { acceptInvite, activityForm, chooseUtility, circleForm, confirmRemoval, inviteForm, inviteLink, pledgeForm } from "./dialogs.mjs";

const app = document.querySelector("#app");
const modal = document.querySelector("#modal");
const toast = document.querySelector("#toast");
const state = {
  account: null, circles: [], circle: null, needsSetup: false, authMode: "", inviteCode: "",
  route: { page: "overview", id: "" }, mode: "open", filter: "all", query: "",
  month: "", day: ""
};
let working = false;
let toastTimeout;

const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.has("invite")) {
  state.inviteCode = fragment.get("invite");
  history.replaceState(null, "", location.pathname + location.search);
}

const demoRequest = demo ? (await import("./demo.mjs")).demoRequest : null;
async function request(path, input) {
  if (demoRequest) return demoRequest(path, input);
  const options = input ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) } : {};
  const response = await fetch(path, { ...options, cache: "no-store", credentials: "same-origin" });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "The request could not be completed.");
    error.status = response.status;
    throw error;
  }
  return data;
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

function applySession(session) {
  state.account = session.account;
  state.circles = session.circles;
  state.needsSetup = session.needsSetup;
  if (!state.account) state.circle = null;
}

function pathFor(action = "") {
  return "/api/circles/" + encodeURIComponent(state.circle.id) + (action ? "/" + action : "");
}

function handleRoute() {
  const [page = "", id = ""] = location.hash.slice(2).split("/");
  const oldPage = state.route.page;
  const oldId = state.route.id;
  if (location.hash === "#main") return;
  const valid = ["overview", "board", "calendar", "utility", "activity", "directory", "members", "privacy", "user-settings"].includes(page);
  state.route = { page: valid && (!demo || page !== "user-settings") && (page !== "user-settings" || state.account) ? page : "overview", id };
  if (oldPage !== state.route.page || oldId !== id) {
    state.query = "";
    window.scrollTo(0, 0);
  }
  closeMenu();
  closeModal();
  render();
}

function navigate(path) {
  const hash = "#/" + path;
  if (location.hash === hash) render();
  else {
    history.pushState(null, "", hash);
    handleRoute();
  }
}

function render() {
  app.innerHTML = state.circle ? renderWorkspace(state) : renderAccount(state);
  scrollChat();
}

function scrollChat() {
  const log = document.querySelector("#chat-log");
  if (log) log.scrollTop = log.scrollHeight;
}

function results() {
  const grid = document.querySelector("#activity-results");
  if (grid) {
    const plugin = state.route.page === "utility" ? pluginOf(state, state.route.id) : null;
    const empty = plugin && !state.query ? "No " + plugin.name.toLowerCase() + " to show." : undefined;
    grid.innerHTML = cardGrid(state, matchingRecords(state), empty);
  }
}

function note(message, error = false) {
  clearTimeout(toastTimeout);
  toast.textContent = message;
  toast.classList.toggle("toast-error", error);
  toast.hidden = false;
  toastTimeout = setTimeout(() => { toast.hidden = true; }, 3800);
}

function closeMenu() {
  document.body.classList.remove("drawer-open");
  document.querySelector(".menu-toggle")?.setAttribute("aria-expanded", "false");
}

function toggleMenu() {
  const open = document.body.classList.toggle("drawer-open");
  const toggle = document.querySelector(".menu-toggle");
  toggle?.setAttribute("aria-expanded", String(open));
  toggle?.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
}

function showModal(markup) {
  modal.innerHTML = markup;
  if (!modal.open) modal.showModal();
  modal.querySelector("[autofocus]")?.focus();
}

function closeModal() {
  if (modal.open) modal.close();
}

async function selectCircle(id, reset = true) {
  state.circle = id ? await request("/api/circles/" + encodeURIComponent(id)) : null;
  rememberCircle(id);
  state.filter = "all";
  state.month = "";
  state.day = "";
  if (reset) navigate("overview");
}

async function fillFromSession(session, initial = false) {
  applySession(session);
  const fallback = state.circles.find(circle => circle.id === rememberedCircle()) ?? state.circles[0];
  await selectCircle(session.selectedCircle ?? fallback?.id, !initial);
  if (initial) handleRoute();
  if (state.account && state.inviteCode && !demo) showModal(acceptInvite(state.inviteCode));
}

async function change(operation, values) {
  const result = await request(pathFor("change"), { operation, ...values });
  state.circle = result.circle;
  return result;
}

async function circleSetting(action, input) {
  const result = await request(pathFor(action), input);
  state.circle = result.circle;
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
  document.querySelector('[data-action="calendar-' + (delta > 0 ? "next" : "prev") + '"]')?.focus();
}

function focusDay() {
  document.querySelector('[data-action="select-day"][aria-pressed="true"]')?.focus();
}

function inviteCode(value) {
  try {
    return new URLSearchParams(new URL(value.trim()).hash.slice(1)).get("invite") || value.trim();
  } catch {
    return value.trim();
  }
}

const actions = {
  menu: toggleMenu,
  close: closeModal,
  new() {
    const plugin = state.route.page === "utility" ? pluginOf(state, state.route.id) : null;
    if (plugin?.enabled && plugin.workflow !== "chat") showModal(activityForm(state, plugin));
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
  "board-mode"(button) {
    state.mode = button.dataset.id;
    render();
    document.querySelector('[data-action="board-mode"][aria-pressed="true"]')?.focus();
  },
  "calendar-prev": () => selectedDate(-1),
  "calendar-next": () => selectedDate(1),
  "calendar-today"() {
    state.day = circleToday(state);
    state.month = state.day.slice(0, 7);
    render();
    focusDay();
  },
  "select-day"(button) {
    state.day = button.dataset.id;
    state.month = state.day.slice(0, 7);
    render();
    focusDay();
  },
  "toggle-plugin"(button) {
    run(async () => {
      const plugin = pluginOf(state, button.dataset.id);
      await change("plugin.set", { plugin: plugin.id, enabled: !plugin.enabled });
      if (state.filter === plugin.id) state.filter = "all";
      render();
      document.querySelector('[data-action="toggle-plugin"][data-id="' + CSS.escape(plugin.id) + '"]')?.focus();
      note(plugin.name + (plugin.enabled ? " disabled." : " enabled."));
    }, button);
  },
  "remove-record"(button) {
    showModal(confirmRemoval("record", button.dataset.id, "Remove this activity?", "The activity and its signup or pledge history will be deleted from the circle.", "Remove activity"));
  },
  "remove-message"(button) {
    showModal(confirmRemoval("message", button.dataset.id, "Remove this message?", "The message will be deleted from the conversation.", "Remove message"));
  },
  "remove-member"(button) {
    const member = state.circle.members.find(item => item.id === button.dataset.id);
    if (member) showModal(confirmRemoval("member", member.id, "Remove " + member.name + "?", "This member will lose access and their signups and pledges will be released.", "Remove member"));
  },
  "revoke-invite"(button) {
    showModal(confirmRemoval("invite", button.dataset.id, "Revoke this invitation?", "The unused link will stop working.", "Revoke invitation"));
  },
  "switch-circle"(button) {
    run(async () => {
      await selectCircle(button.dataset.id);
      closeMenu();
    }, button);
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
      state.circle = null;
      state.authMode = "";
      rememberCircle("");
      navigate("overview");
    }, button);
  },
  "auth-mode"(button) {
    state.authMode = button.dataset.id;
    render();
  }
};

const forms = {
  async auth(form, values) {
    const mode = form.dataset.mode;
    const data = { ...values, code: inviteCode(values.code ?? "") };
    if (mode === "setup") {
      data.name = values.name;
      data.circleName = values.circleName;
    }
    const result = await request("/api/" + mode, data);
    if (mode === "register") state.inviteCode = "";
    state.authMode = "";
    await fillFromSession(result);
  },
  async profile(_form, values) {
    const session = await request("/api/profile", { name: values.name, email: values.email });
    const circleId = state.circle?.id;
    state.account = session.account;
    state.circles = session.circles;
    if (circleId) state.circle = await request("/api/circles/" + encodeURIComponent(circleId));
    render();
    note("Account settings updated.");
  },
  async activity(form, values) {
    const { plugin, id } = form.dataset;
    const data = Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith("f-")).map(([key, value]) => [key.slice(2), value]));
    const result = await change("record.save", { id, plugin, title: values.title, description: values.description, related: values.related, data });
    closeModal();
    navigate("activity/" + encodeURIComponent(result.id));
    note(id ? "Activity updated." : "Activity posted.");
  },
  async message(form, values) {
    await change("message.send", { plugin: form.dataset.id, body: values.body });
    render();
    document.querySelector("#message-body")?.focus();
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
    const { code } = await circleSetting("invite", values);
    render();
    showModal(inviteLink(code));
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
    if (kind === "record" || kind === "message") await change(kind + ".remove", { id });
    else await circleSetting((kind === "member" ? "remove-member/" : "revoke-invite/") + encodeURIComponent(id), {});
    closeModal();
    if (kind === "record") navigate("board");
    else render();
    note(kind === "invite" ? "Invitation revoked." : "Removed from the circle.");
  }
};

document.addEventListener("click", event => {
  const button = event.target.closest("[data-action]");
  if (button && Object.hasOwn(actions, button.dataset.action)) {
    actions[button.dataset.action](button);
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
  if (event.target.dataset.filter === "query") {
    state.query = event.target.value;
    results();
  }
});

document.addEventListener("change", event => {
  if (event.target.dataset.filter === "plugin") {
    state.filter = event.target.value;
    results();
  }
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeMenu();
});
modal.addEventListener("click", event => {
  if (event.target === modal) closeModal();
});
window.addEventListener("hashchange", handleRoute);

async function refreshChat() {
  if (demo || working || !state.circle || document.hidden || state.route.page !== "utility" ||
      pluginOf(state, state.route.id)?.workflow !== "chat" || modal.open) return;
  const before = state.circle;
  try {
    const updated = await request(pathFor());
    if (state.circle !== before || working || modal.open) return;
    const log = document.querySelector("#chat-log");
    if (!log) return;
    state.circle = updated;
    const plugin = pluginOf(state, state.route.id);
    if (!plugin?.enabled) return render();
    if (JSON.stringify(updated.messages) !== JSON.stringify(before.messages)) {
      const nearBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 60;
      log.innerHTML = chatLog(state, plugin);
      if (nearBottom) scrollChat();
    }
  } catch (error) {
    if (error.status === 401 || error.status === 404) {
      const session = await request("/api/session").catch(() => null);
      if (session && state.circle === before) await fillFromSession(session);
    }
  }
}

try {
  await fillFromSession(await request("/api/session"), true);
  if (!demo) setInterval(refreshChat, 12000);
} catch {
  app.innerHTML = '<main id="main" class="boot"><p>Hestia could not open. Reload to try again.</p></main>';
}
