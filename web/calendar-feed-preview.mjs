import { frame } from "./dialogs.mjs";
import { esc } from "./views.mjs";

export function calendarFeedDialog(feed = null) {
  return frame(feed ? "Edit calendar" : "Add calendar", `<div class="form-stack" data-calendar-preview>
    ${feed ? `<p>Calendar feed URL</p><p class="quiet" data-feed-private-url></p>` : ""}
    <div ${feed ? "hidden" : ""}>
    <label class="field"><span>Calendar feed URL</span><input name="feed-url" type="text" inputmode="url" autocomplete="off" spellcheck="false" maxlength="4096" aria-describedby="feed-hint feed-status" autofocus></label>
    <p id="feed-hint">Use an HTTPS or webcal iCalendar feed link. Hestia will contact its publisher to check it.</p>
    </div>
    <span data-feed-spinner role="img" aria-label="Working" hidden><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="42 15"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="1s" repeatCount="indefinite"/></circle></svg></span>
    <p id="feed-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <button class="btn btn-outline" type="button" data-feed-retry hidden>Retry</button>
    <label class="field"><span>Source name</span><input name="feed-name" required maxlength="200" autocomplete="off" aria-describedby="feed-name-hint" value="${esc(feed?.name || '')}"></label>
    <p id="feed-name-hint">Choose a source name. Hestia keeps ongoing events and the next 366 days, and accesses the publisher hourly even when no browser is open.</p>
    <label class="field"><span>Visibility</span><select name="feed-visibility"><option value="private" ${feed?.visibility !== 'public' ? 'selected' : ''}>Private</option><option value="public" ${feed?.visibility === 'public' ? 'selected' : ''}>Public</option></select></label>
    <p>Private keeps events within this circle. Choosing Public publishes the source name, event title, date and time, summary, location and video link to anyone on the public calendar and direct links, never the public board. Private, confidential and unknown-class events stay private; cancellations and recurrence exceptions are respected. The feed URL, attendees and event identifiers are never published. Public sources also publish future updates, including future video links, without another review. Review the source before publishing. Returning to Private or removing the source revokes current copies, not copies others have saved.</p>
    <div class="dialog-actions">${feed ? '<button class="btn btn-outline" type="button" data-feed-remove>Remove calendar</button>' : ''}<button class="btn btn-outline" type="button" data-action="close">Close</button><button class="btn btn-primary" type="button" data-feed-save disabled>Save calendar</button></div>
  </div>`, "Calendar subscription");
}

export function createCalendarPreview({ fetchPreview, update, delay = 350 }) {
  let generation = 0;
  let timer;
  let closed = false;
  let edited = false;
  let current = { url: "", name: "", status: "", checking: false, retry: false, successful: false };
  const emit = patch => {
    current = { ...current, ...patch };
    current.canSave = current.successful && validFeedName(current.name, current.url) && !current.checking;
    update(current);
  };
  async function check(version) {
    if (closed || version !== generation || !current.url) return;
    emit({ status: "Checking calendar feed…", checking: true, retry: false, successful: false });
    try {
      const result = await fetchPreview(current.url);
      if (closed || version !== generation) return;
      emit({ name: edited ? current.name : result.name, checking: false, successful: true,
        status: "Calendar feed checked. Review the source name. Nothing has been saved." });
    } catch (error) {
      if (closed || version !== generation) return;
      const retry = error.status === 503 || error.status === 429 || !error.status;
      emit({ checking: false, retry, status: retry ? "Calendar feed is temporarily unavailable. Try again." :
        error.status === 401 ? "Sign in again to check this feed." :
        error.status === 403 || error.status === 404 ? "Organizer access to this circle is required." :
        error.status === 413 ? "Calendar feed is too large." :
        error.status === 422 ? error.message : "The calendar feed could not be checked." });
    }
  }
  return {
    input(url) {
      if (closed || url === current.url) return;
      clearTimeout(timer);
      const version = ++generation;
      edited = false;
      emit({ url, name: "", status: url ? "Checking calendar feed…" : "", checking: Boolean(url), retry: false, successful: false });
      if (url) timer = setTimeout(() => check(version), delay);
    },
    name(value) { edited = true; emit({ name: value }); },
    retry() { clearTimeout(timer); return check(++generation); },
    close() { closed = true; ++generation; clearTimeout(timer); }
  };
}

export function validFeedName(name, url = "") {
  return Boolean(name.trim()) && name.trim().length <= 200 && !/(?:https?|webcal):\/\//i.test(name) && (!url || !name.includes(url));
}

export function bindCalendarPreview(modal, fetchPreview, { save, remove, feed } = {}) {
  const root = modal.querySelector("[data-calendar-preview]");
  const url = root.querySelector('[name="feed-url"]');
  const name = root.querySelector('[name="feed-name"]');
  const visibility = root.querySelector('[name="feed-visibility"]');
  visibility.value = feed?.visibility || 'private';
  const status = root.querySelector("#feed-status");
  const retry = root.querySelector("[data-feed-retry]");
  const saveButton = root.querySelector('[data-feed-save]');
  const removeButton = root.querySelector('[data-feed-remove]');
  const spinner = root.querySelector('[data-feed-spinner]');
  let closed = false;
  let saving = false;
  let canSave = false;
  if (feed) root.querySelector('[data-feed-private-url]').textContent = feed.url;
  const preview = createCalendarPreview({ fetchPreview, update(value) {
    name.value = value.name;
    status.textContent = value.status;
    url.setAttribute("aria-busy", String(value.checking));
    retry.hidden = !value.retry;
    spinner.hidden = !value.checking;
    canSave = value.canSave;
    saveButton.disabled = saving || !canSave;
  } });
  function editName() {
    canSave = validFeedName(name.value, feed.url);
    saveButton.disabled = saving || !canSave;
  }
  if (feed) editName();
  url.addEventListener("input", () => preview.input(url.value));
  name.addEventListener("input", () => feed ? editName() : preview.name(name.value));
  retry.addEventListener("click", () => preview.retry());
  async function submit(removing = false) {
    if (saving || closed || (!removing && !canSave)) return;
    saving = true;
    spinner.hidden = false;
    status.textContent = removing ? 'Removing calendar…' : 'Saving calendar…';
    root.setAttribute('aria-busy', 'true');
    for (const control of [url, name, visibility, saveButton, removeButton, retry]) if (control) control.disabled = true;
    try {
      await (removing ? remove() : save({ url: url.value, name: name.value, visibility: visibility.value }));
    } catch (error) {
      if (!closed) status.textContent = error.message || 'Calendar could not be saved. Try again.';
    } finally {
      saving = false;
      if (!closed) {
        spinner.hidden = true;
        root.setAttribute('aria-busy', 'false');
        for (const control of [url, name, visibility, removeButton, retry]) if (control) control.disabled = false;
        saveButton.disabled = !canSave;
      }
    }
  }
  saveButton.addEventListener('click', () => submit());
  removeButton?.addEventListener('click', () => submit(true));
  return () => {
    closed = true;
    preview.close();
    url.value = '';
    name.value = '';
    root.querySelector('[data-feed-private-url]')?.replaceChildren();
    root.remove();
  };
}
