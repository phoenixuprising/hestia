import { frame } from "./dialogs.mjs";

export function calendarFeedDialog() {
  return frame("Add calendar", `<div class="form-stack" data-calendar-preview>
    <label class="field"><span>Calendar feed URL</span><input name="feed-url" type="text" inputmode="url" autocomplete="off" spellcheck="false" maxlength="4096" aria-describedby="feed-hint feed-status" autofocus></label>
    <p id="feed-hint">Use an HTTPS or webcal iCalendar feed link. Hestia will contact its publisher to check it.</p>
    <p id="feed-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <button class="btn btn-outline" type="button" data-feed-retry hidden>Retry</button>
    <label class="field"><span>Source name</span><input name="feed-name" required maxlength="200" autocomplete="off" aria-describedby="feed-name-hint"></label>
    <p id="feed-name-hint">Choose a name for this calendar. This preview does not save a subscription or publish anything.</p>
    <div class="dialog-actions"><button class="btn btn-outline" type="button" data-action="close">Close</button></div>
  </div>`, "Check a calendar feed before adding it.");
}

export function createCalendarPreview({ fetchPreview, update, delay = 350 }) {
  let generation = 0;
  let timer;
  let closed = false;
  let edited = false;
  let current = { url: "", name: "", status: "", checking: false, retry: false };
  const emit = patch => { current = { ...current, ...patch }; update(current); };
  async function check(version) {
    if (closed || version !== generation || !current.url) return;
    emit({ status: "Checking calendar feed…", checking: true, retry: false });
    try {
      const result = await fetchPreview(current.url);
      if (closed || version !== generation) return;
      emit({ name: edited ? current.name : result.name, checking: false,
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
      emit({ url, name: "", status: url ? "Checking calendar feed…" : "", checking: Boolean(url), retry: false });
      if (url) timer = setTimeout(() => check(version), delay);
    },
    name(value) { edited = true; current = { ...current, name: value }; },
    retry() { clearTimeout(timer); return check(++generation); },
    close() { closed = true; ++generation; clearTimeout(timer); }
  };
}

export function bindCalendarPreview(modal, fetchPreview) {
  const root = modal.querySelector("[data-calendar-preview]");
  const url = root.querySelector('[name="feed-url"]');
  const name = root.querySelector('[name="feed-name"]');
  const status = root.querySelector("#feed-status");
  const retry = root.querySelector("[data-feed-retry]");
  const preview = createCalendarPreview({ fetchPreview, update(value) {
    name.value = value.name;
    status.textContent = value.status;
    url.setAttribute("aria-busy", String(value.checking));
    retry.hidden = !value.retry;
  } });
  url.addEventListener("input", () => preview.input(url.value));
  name.addEventListener("input", () => preview.name(name.value));
  retry.addEventListener("click", () => preview.retry());
  return () => preview.close();
}
