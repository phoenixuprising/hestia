import { demo } from "./config.mjs";
import { brand, cardGrid, chatLog, circleToday, matchingRecords, pluginOf, recordOf, renderAccount, renderPublic, renderWorkspace } from "./views.mjs";
import { acceptInvite, activityForm, chooseUtility, circleForm, confirmRemoval, encryptionKeyForm, inviteForm, inviteLink, pledgeForm, profileForm, publicationForm, userSettings } from "./dialogs.mjs";
import { dateSlots, textValue } from "./common/domain.mjs";
import { createMessageIdentity, decryptAccountProfile, decryptMessage, encryptAccountProfile, encryptMessage, importMessageIdentity } from "./message-encryption.mjs";
import { acceptInvitation, decryptActivity, decryptCircleSettings, decryptDistroContent, decryptMemberProfile, encryptActivity, encryptDistroContent, encryptCircleSettings, encryptMemberProfile, makeInvitation, newActivityKey, unwrapActivityKey, wrapActivityKey } from "./activity-encryption.mjs";

import { createDistroHandlers, filterDistroAllergens, updateDistroInputs } from "./distro-actions.mjs";
import { renderDistros } from "./distro-views.mjs";
import { validDistroPlan } from "./common/distros.mjs";

const app = document.querySelector("#app");
const modal = document.querySelector("#modal");
const toast = document.querySelector("#toast");
const state = {
  account: null, circles: [], circle: null, needsSetup: false, authMode: "", inviteCode: "",
  route: { page: "overview", id: "" }, mode: "open", filter: "all", query: "",
  month: "", day: "", publicPage: null, distroPublic: null, messagesUnlocked: false
};
let working = false;
let toastTimeout;
let messageKey;
const messageCache = new Map();
const activityKeyCache = new Map();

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
  if (data.circle) await openCircle(data.circle);
  else if (data.messages) await openCircle(data);
  if (data.circles) await openCircleNames(data.circles);
  if (data.account) await openAccountProfile(data.account);
  return data;
}

function keyStorage(id) {
  return "hestia-encryption-key-v1:" + id;
}

function pendingKeyStorage(handle) {
  return "hestia-pending-encryption-key-v1:" + handle.trim().toLowerCase();
}

function lockMessages() {
  messageKey = undefined;
  state.messagesUnlocked = false;
  messageCache.clear();
  activityKeyCache.clear();
}

async function activityKeys(circle) {
  if (!messageKey) return {};
  const entries = await Promise.all(Object.entries(circle.activityKeys).map(async ([epoch, wrapped]) => {
    const fingerprint = JSON.stringify([circle.id, epoch, wrapped]);
    if (!activityKeyCache.has(fingerprint)) {
      activityKeyCache.set(fingerprint, unwrapActivityKey(circle.id, epoch, wrapped, messageKey)
        .catch(() => undefined));
    }
    return [epoch, await activityKeyCache.get(fingerprint)];
  }));
  return Object.fromEntries(entries);
}

async function openCircle(circle) {
  const keys = await activityKeys(circle);
  await Promise.all([
    openMessages(circle),
    openCircleSettings(circle, keys),
    openDistroContents(circle, keys),
    ...circle.members.map(async member => {
      const profile = member.encryptedProfile;
      if (!profile) {
        if (member.id === state.account?.id) member.name = state.account.name;
        return;
      }
      const key = keys[profile.epoch];
      if (!key) return;
      try {
        member.name = await decryptMemberProfile(circle.id, profile, circle.recipientKeys[member.id], key);
      } catch {
        // An unreadable profile keeps the server's generic label.
      }
    }),
    ...circle.records.map(async record => {
      if (!record.content) return;
      const key = keys[record.content.epoch];
      try {
        const plugin = circle.plugins.find(candidate => candidate.id === record.plugin);
        const data = key && await decryptActivity(circle.id, record, key, plugin);
        if (!data) throw new Error("Activity key unavailable.");
        record.title = data.title;
        record.description = data.description;
        record.data = { ...data.data, ...record.data };
        if (Object.hasOwn(record.data, "goal")) record.progress.total = record.data.goal;
        if (record.data.slots) {
          const days = dateSlots(record.data.date, record.data.endDate);
          if (days.length !== record.progress.slots.length ||
              days.some((day, index) => data.slotMap?.[day] !== record.progress.slots[index].date)) {
            throw new Error("Invalid delivery slots.");
          }
          record.slotMap = data.slotMap;
          record.progress.slots = record.progress.slots.map((slot, index) => ({ ...slot, date: days[index] }));
        }
      } catch {
        record.title = "Encrypted activity";
        record.description = "Unlock encryption on this device to read this activity.";
        record.locked = true;
      }
    })
  ]);
}

async function openDistroContents(circle, keys) {
  await Promise.all((circle.distros ?? []).map(async entry => {
    async function decrypt(scope, packet) {
      const key = keys[packet?.epoch];
      if (!key) return undefined;
      try {
        return await decryptDistroContent(circle.id, entry.id, scope, packet, key);
      } catch {
        return undefined;
      }
    }
    const plan = await decrypt("plan", entry.content);
    if (validDistroPlan(plan, entry.slots)) entry.plan = plan;
    await Promise.all([...entry.needs, ...entry.contributions].map(async item => {
      const detail = item.content ? await decrypt(item.id, item.content) : item.public;
      if (detail && typeof detail.name === "string" && detail.name &&
          (detail.allergens === undefined || Array.isArray(detail.allergens))) item.details = detail;
    }));
  }));
}

async function encryptDistro(id, scope, content) {
  const circle = state.circle;
  const key = (await activityKeys(circle))[circle.activityEpoch];
  if (!key) throw new Error("Unlock encryption before editing this distro.");
  return encryptDistroContent(circle, id, scope, content, key);
}

async function openCircleSettings(circle, keys) {
  const settings = circle.encryptedSettings;
  const key = settings && keys[settings.epoch];
  if (!key) return;
  try {
    Object.assign(circle, await decryptCircleSettings(circle.id, settings, key));
  } catch {
    // An unreadable encrypted name keeps the server's generic label.
  }
}

async function openCircleNames(circles) {
  await Promise.all(circles.map(async circle => {
    if (circle.encryptedSettings) await openCircleSettings(circle, await activityKeys(circle));
  }));
  circles.sort((a, b) => a.name.localeCompare(b.name));
}

async function openAccountProfile(account) {
  if (!account.profile || !messageKey) return;
  try {
    account.name = await decryptAccountProfile(account.handle, account.profile, messageKey);
  } catch {
    // An unreadable profile keeps the server's generic label.
  }
}

async function newCirclePayload(input, publicKey, displayName) {
  if (!publicKey) throw new Error("Set up encryption before creating a circle.");
  const id = crypto.randomUUID();
  const key = await newActivityKey();
  return {
    id, key: await wrapActivityKey(id, 1, key, publicKey),
    settings: await encryptCircleSettings(id, 1, input, key),
    memberProfile: await encryptMemberProfile(id, 1, publicKey, displayName, key)
  };
}

async function openMessages(circle) {
  const key = messageKey;
  await Promise.all(circle.messages.map(async message => {
    if (!message.envelope) return;
    if (!key || !message.envelope.key) {
      message.body = message.envelope.key ? "Unlock encryption on this device to read this message." :
        "This message was sent before your account had access.";
      return;
    }
    const fingerprint = JSON.stringify([circle.id, message.id, message.plugin, message.author, message.envelope]);
    if (!messageCache.has(fingerprint)) {
      if (messageCache.size >= 4000) messageCache.delete(messageCache.keys().next().value);
      messageCache.set(fingerprint, decryptMessage(circle.id, message, key).catch(() => "This message could not be decrypted."));
    }
    const body = await messageCache.get(fingerprint);
    message.body = messageKey === key ? body : "";
  }));
}

async function setUpMessageKey() {
  if (demo || !state.account || messageKey) return;
  const account = state.account;
  const pending = pendingKeyStorage(account.handle);
  const stored = localStorage.getItem(keyStorage(account.id)) || localStorage.getItem(pending);
  const identity = stored ? JSON.parse(stored) : account.publicKey ? null : await createMessageIdentity();
  if (!identity) return;

  if (!account.publicKey) {
    localStorage.setItem(keyStorage(account.id), JSON.stringify(identity));
    const session = await request("/api/account-encryption-key", { publicKey: identity.publicKey });
    applySession(session);
  }
  messageKey = await importMessageIdentity(identity.privateKey, state.account.publicKey);
  localStorage.setItem(keyStorage(account.id), JSON.stringify(identity));
  localStorage.removeItem(pending);
  state.messagesUnlocked = true;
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
  if (state.account?.id !== session.account?.id) lockMessages();
  state.account = session.account;
  state.circles = session.circles;
  state.needsSetup = session.needsSetup;
  if (!state.account) state.circle = null;
}

function pathFor(action = "") {
  return "/api/circles/" + encodeURIComponent(state.circle.id) + (action ? "/" + action : "");
}

function handleRoute() {
  const [fragment, query] = location.hash.slice(2).split("?");
  const parts = fragment.split("/");
  const [page = "", id = ""] = parts;
  const oldPage = state.route.page;
  const oldId = state.route.id;
  if (location.hash === "#main") return;
  const publicDistro = !demo && ["public-distro", "public-distro-calendar"].includes(page);
  const privateDistro = !demo && (["distros", "distro-calendar"].includes(page) || page === "utility" && id === "distros");
  state.distroPublic = publicDistro ? { loading: true } : null;
  const publicRoute = !demo && ["public", "public-calendar", "public-listing"].includes(page);
  state.publicPage = publicRoute ? { page, id, listings: [], next: null, loading: false, error: "" } : null;
  const valid = ["overview", "board", "calendar", "utility", "activity", "directory", "members", "privacy"].includes(page);
  if (publicDistro) {
    const [editId, token] = (new URLSearchParams(query).get("edit") || "").split(".");
    state.route = { page, id, circleId: id, entryId: parts[2], slug: parts[3], target: parts[4] ?? "",
      calendar: page === "public-distro-calendar",
      guestEdit: /^[a-f0-9-]{36}$/.test(editId) && /^[A-Za-z0-9_-]{43}$/.test(token) ? { id: editId, token } : null };
  } else {
    state.route = privateDistro ? { page: "distros", id, slug: page === "utility" ? "" : id,
      target: parts[2] ?? "", calendar: page === "distro-calendar" } : { page: valid ? page : "overview", id };
  }
  if (oldPage !== state.route.page || oldId !== id) {
    state.query = "";
    window.scrollTo(0, 0);
  }
  closeMenu();
  closeModal();
  if (publicDistro) loadPublicDistro();
  else if (publicRoute) loadPublicPage();
  else render();
  if (publicDistro || privateDistro) document.querySelector("#main")?.focus();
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
  app.innerHTML = state.distroPublic ? `<div class="distro-public-shell">${brand()}<main id="main" tabindex="-1">${renderDistros(state)}</main></div>` : state.publicPage ? renderPublic(state.publicPage, Boolean(state.account)) :
    state.circle ? renderWorkspace(state) : renderAccount(state);
  scrollChat();
}

async function loadPublicDistro() {
  const page = state.distroPublic;
  try {
    const { circleId, entryId } = state.route;
    if (!entryId) throw new Error("Distro not found.");
    render();
    page.entry = await request("/api/public-distros/" + encodeURIComponent(circleId) + "/" + encodeURIComponent(entryId));
  } catch (error) {
    page.error = error.message;
  } finally {
    page.loading = false;
    if (state.distroPublic === page) {
      render();
      document.querySelector("#main")?.focus();
    }
  }
}

async function loadPublicPage() {
  const page = state.publicPage;
  if (!page || page.loading) return;
  page.loading = true;
  page.error = "";
  render();
  try {
    const query = new URLSearchParams();
    if (page.next) query.set("after", page.next);
    if (page.page === "public-calendar") query.set("calendar", "1");
    if (page.page === "public-listing") {
      const listing = await request("/api/public-listings/" + encodeURIComponent(page.id));
      page.listings = [listing];
    } else {
      const { listings, next } = await request("/api/public-listings?" + query);
      page.listings.push(...listings);
      page.next = next;
    }
  } catch (error) {
    page.error = error.message;
  } finally {
    page.loading = false;
    if (state.publicPage === page) render();
  }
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
  if (!demo && state.circle?.role === "organizer" && !state.circle.activityEpoch && messageKey &&
      Object.keys(state.circle.recipientKeys).length === 1) {
    const key = await newActivityKey();
    const wrapped = await wrapActivityKey(id, 1, key, state.account.publicKey);
    try {
      state.circle = (await request(pathFor("activity-key"), { key: wrapped })).circle;
    } catch (error) {
      if (error.status !== 409) throw error;
      state.circle = await request("/api/circles/" + encodeURIComponent(id));
    }
  }
  rememberCircle(id);
  state.filter = "all";
  state.month = "";
  state.day = "";
  if (reset) navigate("overview");
}

async function fillFromSession(session, initial = false) {
  applySession(session);
  await setUpMessageKey().catch(() => {
    lockMessages();
    note("Chat encryption could not be unlocked on this device.", true);
  });
  if (!demo) {
    await openCircleNames(state.circles);
    if (state.account) await openAccountProfile(state.account);
  }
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

async function invitationGrants(invitation, publicKey, privateKey, name) {
  const [code, secret] = invitation.split(".");
  if (!code || !secret) throw new Error("Enter the full invitation link with its encryption key.");
  const packet = await request("/api/invite-keys", { code });
  try {
    const keys = await acceptInvitation(packet, secret, publicKey);
    const epoch = packet.epochs.at(-1);
    const key = await unwrapActivityKey(packet.circleId, epoch, keys[epoch], privateKey);
    const memberProfile = await encryptMemberProfile(packet.circleId, epoch, publicKey, name, key);
    return { code, activityKeys: keys, memberProfile };
  } catch {
    throw new Error("The invitation’s encryption key could not be opened. Ask for a new link.");
  }
}

const distroHandlers = createDistroHandlers({
  state, request, change, encrypt: encryptDistro, render, navigate, showModal, closeModal, note, run
});

const actions = {
  ...distroHandlers.action,
  menu: toggleMenu,
  close: closeModal,
  "user-settings": () => showModal(userSettings(window.hestiaAppearance.preference)),
  "edit-profile": () => { if (!demo && state.account) showModal(profileForm(state.account)); },
  "encryption-key": () => showModal(encryptionKeyForm(state.messagesUnlocked)),
  "download-encryption-key"() {
    run(() => {
      const value = localStorage.getItem(keyStorage(state.account.id));
      if (!value || !state.messagesUnlocked) throw new Error("Unlock encryption before downloading a key.");
      const url = URL.createObjectURL(new Blob([value], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "hestia-encryption-key.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  },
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
      const record = recordOf(state, id);
      await change("commitment.set", { id, active: active === "true", slot: record?.slotMap?.[slot] ?? slot });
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
          state.circle = await request(pathFor());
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
          state.circle = await request(pathFor());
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
      state.circle = await request(pathFor());
      render();
      note("Availability refreshed.");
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
      lockMessages();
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
  ...distroHandlers.forms,
  async auth(form, values) {
    const mode = form.dataset.mode;
    const data = { ...values, code: inviteCode(values.code ?? "") };
    if (mode === "register" || mode === "setup") {
      const identity = await createMessageIdentity();
      data.publicKey = identity.publicKey;
      const name = textValue(data.name, 60, "Display name", true);
      data.profile = await encryptAccountProfile(data.handle, name, identity.publicKey);
      delete data.name;
      if (mode === "register") {
        const key = await importMessageIdentity(identity.privateKey, identity.publicKey);
        Object.assign(data, await invitationGrants(data.code, identity.publicKey, key, name));
      } else {
        data.circle = await newCirclePayload({ name: data.circleName, timeZone: data.timeZone }, identity.publicKey, name);
        delete data.circleName;
        delete data.timeZone;
      }
      localStorage.setItem(pendingKeyStorage(data.handle), JSON.stringify(identity));
    }
    const result = await request("/api/" + mode, data);
    if (mode === "register") state.inviteCode = "";
    state.authMode = "";
    await fillFromSession(result);
  },
  async profile(_form, values) {
    if (!messageKey) throw new Error("Unlock encryption on this device to edit your profile.");
    const name = textValue(values.name, 60, "Display name", true);
    const current = await request("/api/session");
    const { handle, publicKey } = current.account;
    const circles = Object.fromEntries(await Promise.all(current.circles.filter(circle => circle.activityEpoch).map(async circle => {
      const key = (await activityKeys(circle))[circle.activityEpoch];
      if (!key) throw new Error("A circle’s encryption key is unavailable. Reload and try again.");
      return [circle.id, await encryptMemberProfile(circle.id, circle.activityEpoch, publicKey, name, key)];
    })));
    const session = await request("/api/profile", { circles, profile: await encryptAccountProfile(handle, name, publicKey) });
    const circleId = state.circle?.id;
    state.account = session.account;
    state.circles = session.circles;
    if (circleId) state.circle = await request("/api/circles/" + encodeURIComponent(circleId));
    closeModal();
    render();
    note("Profile updated.");
  },
  async activity(form, values) {
    const { plugin, id } = form.dataset;
    const data = Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith("f-")).map(([key, value]) => [key.slice(2), value]));
    const input = { id, plugin, title: values.title, description: values.description, related: values.related, data };
    let result;
    if (demo) {
      result = await change("record.save", input);
    } else {
      const circle = await request(pathFor());
      const keys = await activityKeys(circle);
      const key = keys[circle.activityEpoch];
      if (!key) throw new Error("Unlock encryption on this device to save an activity.");
      const payload = await encryptActivity(circle, pluginOf(state, plugin), input, key);
      result = await request(pathFor("save-activity"), payload);
      state.circle = result.circle;
    }
    closeModal();
    navigate("activity/" + encodeURIComponent(result.id));
    note(id ? "Activity updated." : "Activity posted.");
  },
  async message(form, values) {
    if (demo) {
      await change("message.send", { plugin: form.dataset.id, body: values.body });
    } else {
      if (!state.messagesUnlocked) throw new Error("Unlock encryption on this device to send messages.");
      const circle = await request(pathFor());
      const message = {
        id: crypto.randomUUID(), plugin: form.dataset.id, author: state.account.id,
        body: textValue(values.body, 2000, "Message", true)
      };
      const envelope = await encryptMessage(circle.id, message, circle.recipientKeys);
      const result = await request(pathFor("send-message"), { id: message.id, plugin: message.plugin, envelope });
      state.circle = result.circle;
    }
    render();
    document.querySelector("#message-body")?.focus();
  },
  async "import-encryption-key"(_form, values) {
    const file = values.key;
    if (!file.size || file.size > 8192) throw new Error("Choose a Hestia encryption key file.");
    let identity;
    let key;
    try {
      identity = JSON.parse(await file.text());
      key = await importMessageIdentity(identity.privateKey, state.account.publicKey);
    } catch {
      throw new Error("That file does not contain the encryption key for this account.");
    }
    localStorage.setItem(keyStorage(state.account.id), JSON.stringify({ publicKey: state.account.publicKey, privateKey: identity.privateKey }));
    messageKey = key;
    state.messagesUnlocked = true;
    messageCache.clear();
    activityKeyCache.clear();
    applySession(await request("/api/session"));
    if (state.circle) await selectCircle(state.circle.id, false);
    closeModal();
    render();
    note("Chat encryption unlocked on this device.");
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
    if (!demo && !messageKey) throw new Error("Unlock encryption on this device to create a circle.");
    const input = demo ? values : await newCirclePayload(values, state.account.publicKey, state.account.name);
    const result = await request("/api/circles", input);
    closeModal();
    await fillFromSession(result);
    note("Circle created.");
  },
  async "edit-circle"(_form, values) {
    let input = values;
    if (!demo) {
      const circle = await request(pathFor());
      const keys = await activityKeys(circle);
      const key = keys[circle.activityEpoch];
      if (!key) throw new Error("Unlock encryption on this device to edit circle details.");
      input = { settings: await encryptCircleSettings(circle.id, circle.activityEpoch, values, key) };
    }
    const result = await circleSetting("settings", input);
    applySession(result);
    closeModal();
    render();
    note("Circle updated.");
  },
  async invite(_form, values) {
    const circle = await request(pathFor());
    const keys = await activityKeys(circle);
    if (!keys[circle.activityEpoch] || Object.values(keys).some(key => !key)) {
      throw new Error("Unlock encryption on this device to invite a member.");
    }
    const { secret, ...invitation } = await makeInvitation(circle.id, keys);
    const { code } = await circleSetting("invite", { ...values, ...invitation });
    render();
    showModal(inviteLink(code + "." + secret));
  },
  async "accept-invite"(_form, values) {
    if (!messageKey) throw new Error("Unlock encryption on this device to join the circle.");
    const input = await invitationGrants(inviteCode(values.code), state.account.publicKey, messageKey, state.account.name);
    const result = await request("/api/accept-invite", input);
    state.inviteCode = "";
    closeModal();
    await fillFromSession(result);
    note("You joined the circle.");
  },
  async remove(form) {
    const { kind, id } = form.dataset;
    if (kind === "record" || kind === "message") await change(kind + ".remove", { id });
    else {
      const action = { member: "remove-member", invite: "revoke-invite", publication: "unpublish" }[kind];
      let input = {};
      if (kind === "member") {
        const circle = await request(pathFor());
        if (circle.activityEpoch) {
          if (!messageKey) throw new Error("Unlock encryption on this device to remove a member.");
          const epoch = circle.activityEpoch + 1;
          const key = await newActivityKey();
          const recipients = Object.entries(circle.recipientKeys).filter(([memberId]) => memberId !== id);
          const shares = Object.fromEntries(await Promise.all(recipients.map(async ([memberId, publicKey]) =>
            [memberId, await wrapActivityKey(circle.id, epoch, key, publicKey)])));
          input = { rotation: { previousEpoch: circle.activityEpoch, shares } };
        }
      }
      await circleSetting(action + "/" + encodeURIComponent(id), input);
    }
    closeModal();
    if (kind === "record") navigate("board");
    else render();
    note({ invite: "Invitation revoked.", publication: "Listing unpublished." }[kind] ?? "Removed from the circle.");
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
  filterDistroAllergens(event.target);
  if (event.target.dataset.filter === "query") {
    state.query = event.target.value;
    results();
  }
});

document.addEventListener("change", event => {
  updateDistroInputs(event.target);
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

document.addEventListener("focusin", event => filterDistroAllergens(event.target));
document.addEventListener("focusout", event => {
  const picker = event.target.closest("[data-allergens]");
  if (picker && !picker.contains(event.relatedTarget)) filterDistroAllergens(picker.querySelector('[name="allergen-filter"]'), false);
});
document.addEventListener("keydown", event => {
  const picker = event.target.closest("[data-allergens]");
  if (picker) {
    const search = picker.querySelector('[name="allergen-filter"]');
    if (event.key === "Escape" && search.getAttribute("aria-expanded") === "true") {
      event.preventDefault();
      search.focus();
      filterDistroAllergens(search, false);
      return;
    }
    if (event.target === search && ["Enter", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      filterDistroAllergens(search);
      picker.querySelector('[data-allergen-option]:not([hidden]) input')?.focus();
      return;
    }
  }
  if (event.key === "Escape") closeMenu();
});
modal.addEventListener("click", event => {
  if (event.target === modal) closeModal();
});
window.addEventListener("hashchange", handleRoute);

async function refreshChat() {
  if (demo || working || state.publicPage || !state.circle || document.hidden || state.route.page !== "utility" ||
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
