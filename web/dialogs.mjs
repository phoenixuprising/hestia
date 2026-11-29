import { demo } from "./config.mjs";
import { icon } from "./icons.mjs";
import { circleToday, esc } from "./views.mjs";

export function frame(title, body, description = "") {
  return `<div class="dialog-header"><div><h2 id="dialog-title">${esc(title)}</h2>
    ${description ? `<p>${esc(description)}</p>` : ""}</div>
    <button class="icon-button" data-action="close" aria-label="Close dialog">${icon("close", 22)}</button>
  </div><div class="dialog-body">${body}</div>`;
}

function finish(label, danger = false) {
  return `<p class="form-error" role="alert" hidden></p><div class="dialog-actions">
    <button class="btn btn-outline" type="button" data-action="close">Cancel</button>
    <button class="btn ${danger ? "btn-danger" : "btn-primary"}" type="submit">${esc(label)}</button>
  </div>`;
}

export function chooseUtility(state) {
  const plugins = state.circle.plugins.filter(plugin => plugin.enabled && !["chat", "distro"].includes(plugin.workflow));
  return frame("New activity", plugins.length ?
    `<div class="chooser">${plugins.map(plugin => `<button class="chooser-button" data-action="new-entry" data-id="${esc(plugin.id)}">
      <span class="utility-icon tone-${esc(plugin.tone)}">${icon(plugin.icon, 20)}</span>
      <span><strong>${esc(plugin.singular)}</strong><small>${esc(plugin.about)}</small></span>
    </button>`).join("")}</div>` :
    '<p class="quiet">Enable a utility to start an activity.</p><a class="btn btn-outline" href="#/directory">Utility directory</a>',
    "Choose what you want to coordinate.");
}

function fieldInput(field, stored) {
  const options = field.type === "choice" ? field.options : [];
  const value = field.type === "money" && stored ? stored / 100 : stored ?? field.initial ?? "";
  const inputType = field.type === "money" ? "number" : field.type;
  const attributes = `name="f-${esc(field.id)}" ${field.required ? "required" : ""} ${field.hint ? `aria-describedby="hint-${esc(field.id)}"` : ""}`;
  const bounds = field.type === "money" ? 'min="0.01" max="9999999.99" step="0.01"' :
    field.type === "number" ? 'min="1" max="1000" step="1"' :
    field.type === "text" ? 'maxlength="240"' : field.type === "url" ? 'maxlength="500"' : "";
  let input;
  if (field.type === "textarea") {
    input = `<textarea ${attributes} maxlength="3000" rows="3">${esc(value)}</textarea>`;
  } else if (field.type === "choice") {
    input = `<span class="select-wrap"><select ${attributes}><option value="">Choose an option</option>
      ${options.map(option => `<option ${value === option ? "selected" : ""}>${esc(option)}</option>`).join("")}</select>${icon("chevron", 16)}</span>`;
  } else {
    input = `<input ${attributes} type="${inputType}" ${bounds} value="${esc(value)}">`;
  }
  return `<label class="field"><span>${esc(field.label)}${field.required ? "" : ' <small>Optional</small>'}</span>
    ${input}${field.hint ? `<small id="hint-${esc(field.id)}">${esc(field.hint)}</small>` : ""}
  </label>`;
}

export function activityForm(state, plugin, record) {
  const related = state.circle.records.filter(item => item.id !== record?.id);
  const invalidRelated = record?.related && !related.some(item => item.id === record.related);
  const date = state.route.page === "calendar" ? state.day || circleToday(state) : "";
  return frame((record ? "Edit " : "New ") + plugin.singular.toLowerCase(),
    `<form data-form="activity" data-plugin="${esc(plugin.id)}" data-id="${esc(record?.id)}" class="form-stack">
      <label class="field"><span>${plugin.workflow === "lending" ? "Item name" : "Title"}</span><input name="title" required maxlength="110" value="${esc(record?.title)}" autofocus></label>
      <label class="field"><span>${plugin.workflow === "lending" ? "Description" : "Details"} <small>Optional</small></span><textarea name="description" rows="3" maxlength="4000" placeholder="What should your circle know?">${esc(record?.description)}</textarea></label>
      <div class="form-grid">${plugin.fields.map(field => fieldInput(field, record ? record.data[field.id] : field.id === "date" ? date : undefined)).join("")}</div>
      ${related.length || invalidRelated ? `<label class="field"><span>Related activity <small>Optional</small></span>
        <span class="select-wrap"><select name="related"><option value="">No linked activity</option>
          ${invalidRelated ? `<option value="${esc(record.related)}" selected>Activity from a disabled utility</option>` : ""}
          ${related.map(item => `<option value="${esc(item.id)}" ${item.id === record?.related ? "selected" : ""}>${esc(item.title)}</option>`).join("")}
        </select>${icon("chevron", 16)}</span>
      </label>` : ""}
      ${finish(record ? "Save changes" : plugin.workflow === "lending" ? "List item" : "Post activity")}
    </form>`, "Visible to members of " + state.circle.name + ".");
}

export function userSettings(preference) {
  return frame("User settings", `<div class="form-stack">
    <label class="field"><span>Appearance</span><select data-setting="appearance" aria-describedby="appearance-scope appearance-status">
      ${[["light", "Light"], ["dark", "Dark"], ["system", "System — follow your device"]].map(([value, label]) =>
        `<option value="${value}"${value === preference ? " selected" : ""}>${label}</option>`).join("")}
    </select></label>
    <p class="quiet" id="appearance-scope">Saved only in this browser, including before sign-in. This does not change your profile, circle, or anyone else’s view. Documentation follows your device instead.</p>
    <p class="quiet" id="appearance-status" role="status"></p>
    <div class="dialog-actions"><button class="btn btn-primary" data-action="close" type="button">Done</button></div>
  </div>`);
}

export function profileForm(account) {
  return frame("Edit profile", `<form data-form="profile" class="form-stack">
    <label class="field"><span>Display name</span><input name="name" value="${esc(account.name)}" maxlength="60" autocomplete="nickname" required autofocus></label>
    <label class="field"><span>Username</span><input value="${esc(account.handle)}" readonly></label>
    ${finish("Save profile")}
  </form>`, "Your display name is shared with your circle members.");
}

export function publicationForm(record, publication) {
  const publicLink = publication
    ? `<p><a class="text-link" href="#/public-listing/${encodeURIComponent(publication.id)}">Open public listing</a></p>`
    : "";
  return frame(publication ? "Edit public listing" : "Publish listing",
    `${publicLink}<form data-form="publication" data-id="${esc(record.id)}" class="form-stack">
      <label class="field"><span>Public title</span><input name="title" value="${esc(publication?.title ?? record.title)}" required maxlength="110" autofocus></label>
      <label class="field"><span>Public summary <small>Optional</small></span><textarea name="summary" maxlength="1000" rows="3">${esc(publication?.summary)}</textarea></label>
      <div class="form-grid">
        <label class="field"><span>Public date <small>Optional</small></span><input name="date" type="date" min="2000-01-01" max="2199-12-31" value="${esc(publication?.date)}"></label>
        <label class="field"><span>Public time <small>Optional</small></span><input name="time" type="time" value="${esc(publication?.time)}"></label>
      </div>
      ${finish(publication ? "Update public listing" : "Publish to the public board")}
    </form>`, "Anyone can read the information in this form. Private activity details stay in the circle.");
}

export function encryptionKeyForm(unlocked) {
  return frame("Encryption key", unlocked ?
    `<p>Keep a backup of this key so you can read encrypted messages and activities on another device. Store it privately. Anyone with a copy and access to your encrypted data can read it.</p>
      <div class="dialog-actions"><button class="btn btn-outline" data-action="close">Close</button>
      <button class="btn btn-primary" data-action="download-encryption-key">Download key</button></div>` :
    `<form data-form="import-encryption-key" class="form-stack">
      <label class="field"><span>Encryption key file</span><input name="key" type="file" accept=".json,application/json" required></label>
      ${finish("Unlock encryption")}
    </form>`, unlocked ? "" : "Use the key you downloaded on another device.");
}

export function circleForm(circle) {
  const initialZone = circle?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return frame(circle ? "Edit circle details" : "Create a circle",
    `<form data-form="${circle ? "edit-circle" : "create-circle"}" class="form-stack">
      <label class="field"><span>Circle name</span><input name="name" value="${esc(circle?.name)}" maxlength="60" required autofocus></label>
      <label class="field"><span>Time zone</span><input name="timeZone" value="${esc(initialZone)}" maxlength="80" required><small>Use a name such as America/Denver.</small></label>
      ${finish(circle ? "Save changes" : "Create a circle")}
    </form>`);
}

export function inviteForm() {
  if (demo) return frame("Invite to a circle",
    '<p class="quiet">The demo has sample members. A self-hosted circle can create single-use invite links for members and co-organizers.</p><div class="dialog-actions"><button class="btn btn-primary" data-action="close">Done</button></div>');
  return frame("Invite to a circle", `<form data-form="invite" class="form-stack">
    <label class="field"><span>Role</span><span class="select-wrap"><select name="role">
      <option value="member">Member</option><option value="organizer">Organizer</option>
    </select>${icon("chevron", 16)}</span></label>
    ${finish("Create invite link")}
  </form>`, "The link works once and expires in three days.");
}

export function inviteLink(code) {
  const url = location.origin + "/#invite=" + encodeURIComponent(code);
  return frame("Invitation ready", `<label class="field"><span>Invite link</span>
    <input id="invite-link" value="${esc(url)}" readonly></label>
    <div class="dialog-actions"><button class="btn btn-outline" data-action="close">Done</button>
    <button class="btn btn-primary" data-action="copy-invite">${icon("copy", 17)} Copy link</button></div>`,
    "Share the link privately with the person you’re inviting.");
}

export function acceptInvite(code) {
  return frame("Join a circle", `<form data-form="accept-invite" class="form-stack">
    <label class="field"><span>Invite link</span><input name="code" autocomplete="off" value="${esc(code)}" required autofocus></label>
    ${finish("Join circle")}
  </form>`);
}

export function pledgeForm(record) {
  return frame("Pledge to " + record.title, `<form data-form="pledge" data-id="${esc(record.id)}" class="form-stack">
    <label class="field"><span>Amount in USD</span><input name="amount" type="number" min="0.01" step="0.01" max="9999999.99" value="${record.progress.mine ? (record.progress.mine / 100).toFixed(2) : ""}" required autofocus></label>
    ${finish("Save pledge")}
  </form>`, "Your pledge is added to the circle’s total.");
}

export function confirmRemoval(kind, id, title, description, label) {
  return frame(title, `<form data-form="remove" data-kind="${kind}" data-id="${esc(id)}">${finish(label, true)}</form>`, description);
}
