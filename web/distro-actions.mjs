import { dateLabel } from "./common/distros.mjs";
import { canEditContribution, currentDistro, distroAction, distroLink, distroTime, fullDistroDate, loadDistroPage, slotLabel } from "./distro-views.mjs";
import { frame } from "./dialogs.mjs";
import { esc } from "./views.mjs";

const requiredMark = '<span class="distro-required" aria-hidden="true"> *</span>';
const field = (label, name, value = "", options = "") =>
  `<label class="field"><span>${label}</span><input name="${name}" value="${esc(value)}" ${options}></label>`;
const rules = { once: "One-off", weekly: "Weekly", monthly: "Monthly" };
const fieldType = (value = "food") =>
  `<label class="field"><span class="sr-only">Food or supplies</span><select name="type">
    <option value="food" ${value === "food" ? "selected" : ""}>Food</option>
    <option value="supplies" ${value === "supplies" ? "selected" : ""}>Supplies</option>
  </select></label>`;
const quantityField = (label, name, value, required = false) =>
  field(label + (required ? requiredMark : ""), name, value, 'type="number" min="1" max="10000" step="1"' + (required ? " required" : ""));
const mealWhen = meal => fullDistroDate(meal.date) + " · " + distroTime(meal.time) + " · " + meal.place;
const nullableAmount = value => value ? Number(value) : null;
const planSlot = (slot, index) => `<fieldset class="distro-form-group" data-slot="${esc(slot.id)}" data-rule="${esc(slot.rule)}">
  <legend>Schedule slot</legend>${field("Start date", "slot-date", slot.date, 'type="date" required min="2000-01-01" max="2199-12-31"' + (index === 0 ? " autofocus" : ""))}
  ${field("Time", "slot-time", slot.time, 'type="time" required')}
  ${field("Location", "slot-place", slot.place, 'maxlength="140" required')}
  ${distroAction("remove-slot", "Remove slot", "", "Remove schedule slot", "btn-link")}
</fieldset>`;

function dialogForm(title, operation, fields, submit, description = "", id = "") {
  return frame(title, `<form class="form-stack" data-form="distro-${operation}" data-id="${esc(id)}">
    ${fields}<p class="form-error" role="alert" hidden></p><div class="dialog-actions">
      <button class="btn btn-outline" type="button" data-action="close">Cancel</button>
      <button class="btn btn-primary" type="submit">${esc(submit)}</button>
    </div></form>`, description);
}

function slotValues(form, rule) {
  return [...form.querySelectorAll("[data-slot]:not([disabled])")].map(row => ({
    id: row.dataset.slot || undefined,
    rule: row.dataset.rule || rule,
    date: row.querySelector('[name="slot-date"]').value,
    time: row.querySelector('[name="slot-time"]').value,
    place: row.querySelector('[name="slot-place"]').value
  }));
}

function scheduleForm(state, entry) {
  const slots = entry?.plan.slots ?? [{ date: state.circle.availabilityDate, time: "15:00", place: "" }];
  const rule = slots[0].rule ?? "weekly";
  const publish = !entry && state.circle.canManage ?
    '<label class="distro-check"><input name="publish" type="checkbox" checked> Publish Public Link <small>Choose the public details next.</small></label>' : "";
  const picker = entry ? `<input name="rule" type="hidden" value="${esc(rule)}">` :
    `<label class="field"><span>Schedule</span><select name="rule" data-distro-input="rule">${Object.entries(rules).map(([id, label]) =>
      `<option value="${id}" ${id === rule ? "selected" : ""}>${label}</option>`).join("")}</select></label>`;
  const title = !entry ? "New distro" : rule === "once" ? "Edit distro" : "Edit recurring schedule";
  const description = entry && rule !== "once" ?
    "Future meals move with the schedule and keep their signups. Saved meals for a removed slot stay on the calendar. Choose Move on a meal to change just that occurrence." : "";
  return dialogForm(title, "save",
    field("Distro name", "title", entry?.plan.title, 'required maxlength="110" autofocus') + picker +
    `<p class="quiet" data-monthly-note ${rule === "monthly" ? "" : "hidden"}>Shorter months use their last day.</p>
    <div class="form-stack" data-distro-slots>${slots.map(planSlot).join("")}</div>
    <div data-add-slot ${rule === "weekly" ? "" : "hidden"}>${distroAction("add-slot", "Add another weekly slot")}</div>` + publish,
    entry ? "Save changes" : "Create distro", description, entry?.id);
}

function publicationForm(entry) {
  const published = entry.public;
  const active = new Set((published?.slots ?? entry.plan.slots).map(slot => slot.id));
  const available = new Map(entry.plan.slots.map(slot => [slot.id, slot]));
  for (const slot of published?.slots ?? []) available.set(slot.id, slot);
  const slots = [...available.values()].map(slot => {
    const included = active.has(slot.id);
    const location = published?.slots.some(item => item.id === slot.id) ? slot.place : "";
    return `<div data-public-slot>
      <label class="distro-check"><input type="checkbox" data-distro-input="include-public-slot" ${included ? "checked" : ""}>
        Publish ${esc(rules[slot.rule].toLowerCase())} slot starting ${esc(fullDistroDate(slot.date))}</label>
      <fieldset class="distro-form-group" data-slot="${esc(slot.id)}" data-rule="${esc(slot.rule)}" ${included ? "" : "hidden disabled"}>
        <legend>Public schedule slot</legend>
        ${field("Start date", "slot-date", slot.date, 'type="date" required min="2000-01-01" max="2199-12-31"')}
        ${field("Time", "slot-time", slot.time, 'type="time" required')}
        ${field("Public location", "slot-place", location, 'maxlength="140" required')}
      </fieldset></div>`;
  }).join("");
  return dialogForm(published ? "Edit public schedule" : "Publish schedule", "publish",
    field("Public distro name", "title", published?.title, 'required maxlength="110" autofocus') + slots,
    "Publish schedule", "Anyone can see the name, times, and locations entered here.", entry.id);
}

function moveForm(entry, meal, publicMove = false) {
  const title = publicMove ? "Move public meal" : entry.public ? "Move private meal" : "Move this meal";
  const operation = publicMove ? "move-public" : "move";
  return dialogForm(title, operation,
    field("New date", "date", meal.date, 'required type="date" min="2000-01-01" max="2199-12-31" autofocus') +
    field("New time", "time", meal.time, 'required type="time"') +
    field(publicMove ? "Public location" : "Location", "place", meal.place, 'required maxlength="140"'),
    "Move meal", publicMove ? "The new date, time, and location will appear on the public meal page." :
      "Existing signups stay attached to this meal.", entry.id);
}

function needsForm(entry, meal, publicCircle) {
  const slots = entry.plan.slots.filter(slot => slot.rule !== "once");
  const repeat = slots.length ? `<label class="field"><span>Repeat</span>
    <select name="repeat" data-distro-input="repeat"><option value="once">This meal only</option>
    <option value="selected">On selected schedules</option></select></label>
    <fieldset class="distro-form-group" data-select-schedules hidden disabled><legend>Schedules</legend>
      ${slots.map(slot => `<label class="distro-check"><input type="checkbox" name="repeat-slot" value="${esc(slot.id)}">
        ${esc(slotLabel(slot))} · ${esc(slot.place)}</label>`).join("")}
      ${field("End date", "ends", "", 'type="date" min="' + entry.today + '"')}</fieldset>` : "";
  return dialogForm("Add a need", "need", fieldType() + field("Item" + requiredMark, "name", "", 'required maxlength="120" autofocus') +
    quantityField("Amount needed", "amount", "") + field("Unit", "unit", "", 'maxlength="40"') + repeat +
    (entry.public && !publicCircle ? '<label class="distro-check"><input type="checkbox" name="publish"> Show this need on the public distro page.</label>' : ""),
    "Post need", mealWhen(meal));
}

function allergenPicker(details, allergens, publicPage) {
  return `<fieldset class="distro-form-group" data-allergens><legend>Allergens</legend><div class="distro-allergens">
    <details class="allergen-picker"><summary>Choose allergens</summary><div id="distro-allergen-options" class="distro-allergen-options">
      ${field('<span class="sr-only">Filter allergens</span>', "allergen-filter", "", 'type="search" placeholder="Search allergens" autocomplete="off" data-distro-input="allergens" aria-controls="distro-allergen-options"')}
      ${allergens.map(value => `<label class="distro-check" data-allergen-option="${esc(value.toLowerCase())}">
        <input type="checkbox" name="allergen" value="${esc(value)}" ${details.allergens?.includes(value) ? "checked" : ""}>${esc(value)}</label>`).join("")}
      <label class="distro-check" data-allergen-option="other"><input type="checkbox" name="has-other" data-distro-input="other" ${details.other ? "checked" : ""}>Other</label>
      <p class="quiet" role="status" data-no-allergens hidden>No matching allergens.</p>
    </div></details><p class="quiet" data-selected-allergens aria-live="polite">${esc(details.noAllergensReported === true ? "No known allergens reported." : [...(details.allergens ?? []), details.other ? "Other" : ""].filter(Boolean).join(", ") || "No allergens selected yet.")}</p>
    ${!publicPage ? `<label class="distro-check"><input type="checkbox" name="noAllergensReported" aria-describedby="distro-allergen-report-help" ${details.noAllergensReported === true ? "checked" : ""}>Report no known allergens</label><p class="quiet" id="distro-allergen-report-help">This report stays in the workspace. Leaving both blank means not provided.</p>` : ""}
  </div><div data-other-field ${details.other ? "" : "hidden"}>${field("Other allergen", "other", details.other, 'maxlength="120"')}</div>
  </fieldset>`;
}

function contributionForm(entry, meal, need, item, publicPage, guest) {
  const details = item?.details ?? {};
  const type = need?.type ?? item?.type ?? "food";
  const nameField = need ? "" : field("Item" + requiredMark, "name", details.name, 'required maxlength="120" autofocus');
  const amount = need?.amount ? need.remaining ?? null : null;
  const remaining = amount !== null && !item ? `<p><strong>${esc([amount, need.details.unit, "still needed"].filter(Boolean).join(" "))}</strong></p>` : "";
  const units = need?.details.unit ? `<p class="quiet">Unit · ${esc(need.details.unit)}</p>` :
    field("Unit", "unit", details.unit, 'maxlength="40"');
  const food = `<div class="form-stack" data-food-fields ${type === "food" ? "" : "hidden"}>
    <label class="field"><span>Ingredients</span><textarea name="ingredients" rows="3" maxlength="1200">${esc(details.ingredients)}</textarea></label>${allergenPicker(details, entry.allergens, publicPage)}</div>`;
  const publicChoice = !publicPage && entry.public ? `<label class="distro-check"><input type="checkbox" name="publish" ${item?.public ? "checked" : ""}>Show these item details on the public distro page.</label>` : "";
  const cancel = item ? distroAction("cancel-item", "Cancel signup", item.id, "Cancel signup for " + details.name, "btn-link") : "";
  const guestHelp = guest && !item ? '<p class="quiet">No account or email is required. Save the private link after signing up to edit or cancel your contribution.</p>' : "";
  return dialogForm(item ? "Edit " + details.name : need ? "Bring " + need.details.name : "Bring something", "contribution",
    `<input type="hidden" name="need" value="${esc(need?.id ?? item?.need)}">` +
    (need ? `<p class="quiet">${need.type === "food" ? "Food" : "Supplies"}</p>` : fieldType(type)) + nameField + remaining +
    quantityField("Quantity", "quantity", item?.quantity ?? (need?.amount ? 1 : ""), Boolean(need?.amount)) + units + food +
    publicChoice + guestHelp + cancel, item ? "Save changes" : "Sign up", mealWhen(meal), item?.id);
}

function collaboratorsForm(state, entry) {
  const available = state.circle.members.filter(member => member.id !== state.account.id);
  return dialogForm("Collaborators", "collaborators", available.length ?
    `<fieldset class="distro-form-group"><legend>Circle members</legend>${available.map(member => `<label class="distro-check">
      <input name="member" type="checkbox" value="${esc(member.id)}" ${entry.collaborators.includes(member.id) ? "checked" : ""}>
      ${esc(member.name)}</label>`).join("")}</fieldset>` : "<p>There are no other circle members to add.</p>",
    "Save collaborators", "Select members to add them. Clear a selection to remove it.", entry.id);
}

export function createDistroHandlers({ state, request, change, render, navigate, selectCircle, showModal, closeModal, note, run }) {
  const lookup = id => state.circle.distros?.find(entry => entry.id === id);
  const refresh = () => (state.distroPublic || state.route.entryId) ?
    loadDistroPage(state, request, render, { refresh: true }) : undefined;
  const done = message => { closeModal(); render(); note(message); };
  const routeToMeal = (entryId, target, publicCircle) => navigate({
    page: publicCircle ? "public-distro" : "distros", circleId: publicCircle || state.circle.id, entryId, target
  });
  function sharedFields(context, item) {
    return { id: context.entry.id, entry: item, meal: context.meal.id, slot: context.meal.slot, date: context.meal.date };
  }
  async function send(context, operation, fields, details, publish = false) {
    let result;
    const { noAllergensReported, ...publicDetails } = details ?? {};
    if (context.publicCircle) {
      const path = "/api/public-distros/" + encodeURIComponent(context.publicCircle) + "/" + encodeURIComponent(context.entry.id);
      result = await request(path, { operation, ...fields, public: details ? publicDetails : undefined });
    } else {
      result = await change(operation, { ...fields, details, public: publish && details ? publicDetails : undefined });
    }
    await refresh();
    return result;
  }
  function openContribution(id, edit = false) {
    const context = currentDistro(state);
    if (!context.meal) return;
    const { entry, meal, publicCircle } = context;
    const item = edit ? entry.contributions.find(row => row.id === id) : null;
    if (edit && (!item?.details || !canEditContribution(item, state.route.guestEdit))) return;
    const need = edit ? entry.needs.find(row => row.id === item.need) : entry.mealNeeds.find(row => row.id === id);
    if (!edit && (!entry.openForSignups || id && !need?.canClaim)) return;
    showModal(contributionForm(entry, meal, need, item, Boolean(publicCircle), !state.account));
  }
  const action = {
    "distro-new"() {
      if (state.route.page === "distros" && !state.route.entryId && state.circle?.canManage) showModal(scheduleForm(state));
    },
    "distro-edit"(button) {
      const entry = lookup(button.dataset.id);
      if (entry?.canManage) showModal(scheduleForm(state, entry));
    },
    "distro-publish"(button) {
      const entry = lookup(button.dataset.id);
      if (entry?.canPublishSchedule) showModal(publicationForm(entry));
    },
    "distro-unpublish"(button) {
      const entry = lookup(button.dataset.id);
      if (!entry?.canPublishSchedule || !entry.public) return;
      showModal(dialogForm("Unpublish this schedule?", "unpublish", "", "Unpublish",
        "The public schedule and guest signups will be unavailable.", entry.id));
    },
    "distro-add-slot"(button) {
      const rows = button.closest("form").querySelector("[data-distro-slots]");
      if (rows.children.length >= 14) return note("A distro can have up to fourteen schedule slots.", true);
      rows.insertAdjacentHTML("beforeend", planSlot({ date: "", time: "15:00", place: "" }, rows.children.length));
      rows.lastElementChild.querySelector("input").focus();
    },
    "distro-remove-slot"(button) {
      const row = button.closest("[data-slot]");
      const parent = row.parentElement;
      if (parent.children.length <= 1) return note("Keep at least one schedule slot.", true);
      row.remove();
      parent.querySelector("input").focus();
    },
    "distro-move"() {
      const { entry, meal, canManage } = currentDistro(state);
      if (!canManage || !meal) return;
      showModal(moveForm(entry, meal));
    },
    "distro-move-public"() {
      const { entry } = currentDistro(state);
      if (entry?.canPublishSchedule && entry.publicMeal) showModal(moveForm(entry, entry.publicMeal, true));
    },
    "distro-collaborators"() {
      const { entry, canManage } = currentDistro(state);
      if (canManage) showModal(collaboratorsForm(state, entry));
    },
    "distro-need"() {
      const { entry, meal, publicCircle } = currentDistro(state);
      if (entry?.canPostNeed && meal) showModal(needsForm(entry, meal, publicCircle));
    },
    "distro-stop-need"(button) {
      const { entry } = currentDistro(state);
      const need = entry?.mealNeeds.find(row => row.id === button.dataset.id);
      if (!need?.canStop) return;
      showModal(dialogForm("Stop repeating " + need.details.name + "?", "stop-need", "", "Stop repeating",
        "Existing contributions stay on their meals.", need.id));
    },
    "distro-bring"() { openContribution(); },
    "distro-claim"(button) { openContribution(button.dataset.id); },
    "distro-edit-item"(button) {
      const { entry, publicCircle, meal } = currentDistro(state);
      const item = entry?.contributions.find(row => row.id === button.dataset.id);
      if (!item?.editInWorkspace) return openContribution(button.dataset.id, true);
      if (!meal || !state.circles?.some(circle => circle.id === publicCircle)) return;
      return run(async () => {
        await selectCircle(publicCircle, false);
        const workspace = lookup(entry.id);
        const original = workspace?.contributions.find(row => row.id === item.id && row.mine);
        if (!original) throw new Error("This signup is no longer available.");
        await routeToMeal(workspace.id, original.meal);
        openContribution(item.id, true);
      }, button);
    },
    "distro-cancel-item"(button) {
      const { entry } = currentDistro(state);
      const item = entry?.contributions.find(row => row.id === button.dataset.id);
      if (!canEditContribution(item, state.route.guestEdit)) return;
      showModal(dialogForm("Cancel " + item.details.name + "?", "cancel-item", "", "Cancel signup",
        "The contribution will be removed from the meal.", item.id));
    },
    async "distro-copy-link"(button) {
      const body = button.closest(".dialog-body");
      const link = body.querySelector('input[name="link"]');
      const status = body.querySelector("[data-distro-copy-status]");
      const dialog = body.closest("dialog");
      const isCurrent = () => dialog?.open && button.isConnected && button.closest(".dialog-body") === body;
      try {
        await navigator.clipboard.writeText(link.value);
        if (isCurrent()) status.textContent = "Private edit link copied";
      } catch {
        if (!isCurrent()) return;
        link.focus();
        link.select();
        status.textContent = "Clipboard unavailable. Copy the selected link manually.";
      }
    }
  };

  const forms = {
    async "distro-save"(form, values) {
      const entry = form.dataset.id ? lookup(form.dataset.id) : null;
      const result = await change("distro.schedule", {
        id: entry?.id, revision: entry?.revision ?? 0, title: values.title, slots: slotValues(form, values.rule)
      });
      closeModal();
      if (entry) {
        await refresh();
        render();
      } else {
        await routeToMeal(result.id);
        const created = lookup(result.id);
        if (values.publish === "on" && created?.canPublishSchedule) showModal(publicationForm(created));
      }
      note(entry ? "Distro schedule updated." : "Distro created.");
    },
    async "distro-move"(_form, values) {
      const { entry, meal, canManage } = currentDistro(state);
      if (!canManage || !meal) return;
      const { date, time, place } = values;
      await change("distro.move", { id: entry.id, revision: entry.revision, meal: meal.id, date, time, place });
      closeModal();
      await routeToMeal(entry.id, meal.id);
      note("Meal moved. Existing signups are still attached.");
    },
    async "distro-move-public"(_form, values) {
      const { entry } = currentDistro(state);
      if (!entry?.canPublishSchedule || !entry.publicMeal) return;
      const { date, time, place } = values;
      await change("distro.move-public", { id: entry.id, revision: entry.revision,
        meal: entry.publicMeal.id, date, time, place });
      await refresh();
      done("Public meal moved.");
    },
    async "distro-publish"(form, values) {
      const entry = lookup(form.dataset.id);
      if (!entry?.canPublishSchedule) return;
      await change("distro.publish", { id: entry.id, revision: entry.revision, title: values.title, slots: slotValues(form) });
      await refresh();
      done("Public schedule saved.");
    },
    async "distro-unpublish"(form) {
      const entry = lookup(form.dataset.id);
      if (!entry?.canPublishSchedule) return;
      await change("distro.unpublish", { id: entry.id, revision: entry.revision });
      await refresh();
      done("Schedule unpublished.");
    },
    async "distro-collaborators"(form) {
      await change("distro.collaborators", { id: form.dataset.id, members: new FormData(form).getAll("member") });
      await refresh();
      done("Collaborators updated.");
    },
    async "distro-need"(form, values) {
      const context = currentDistro(state);
      const repeated = values.repeat === "selected";
      const slots = repeated ? new FormData(form).getAll("repeat-slot") : undefined;
      if (repeated && !slots.length) throw new Error("Select at least one schedule.");
      const fields = { ...sharedFields(context, crypto.randomUUID()), type: values.type, amount: nullableAmount(values.amount), slots, startToday: repeated };
      const details = { name: values.name, unit: values.unit, ends: repeated && values.ends ? values.ends : null };
      await send(context, "distro.need", fields, details, values.publish === "on");
      done(repeated ? "Repeating need posted." : "Need posted.");
    },
    async "distro-stop-need"(form) {
      const context = currentDistro(state);
      await send(context, "distro.stop-need", { id: context.entry.id, entry: form.dataset.id });
      done("Repeating need stopped.");
    },
    async "distro-contribution"(form, values) {
      const context = currentDistro(state);
      const { entry, meal, publicCircle } = context;
      const item = form.dataset.id ? entry.contributions.find(row => row.id === form.dataset.id) : null;
      const need = (item ? entry.needs : entry.mealNeeds).find(row => row.id === values.need);
      const id = item?.id || crypto.randomUUID();
      const type = need?.type || values.type;
      const quantity = nullableAmount(values.quantity);
      const details = { name: need?.details.name ?? values.name,
        unit: need?.details.unit || values.unit,
        ingredients: type === "food" ? values.ingredients : "",
        allergens: type === "food" ? new FormData(form).getAll("allergen") : [],
        other: type === "food" && values["has-other"] ? (values.other ?? "").trim() : "" };
      if (type === "food" && values["has-other"] && !details.other) throw new Error("Enter the other allergen, or clear Other.");
      if (type === "food" && !publicCircle && values.noAllergensReported === "on") details.noAllergensReported = true;
      const result = await send(context, "distro.contribution", { ...sharedFields(context, id), type, quantity,
        need: need?.id || item?.need || undefined, token: state.route.guestEdit?.token }, details, values.publish === "on");
      let message = item ? "Contribution updated." : "You’re signed up.";
      const current = currentDistro(state);
      const remaining = need && current.entry?.mealNeeds?.find(row => row.id === need.id)?.remaining;
      const remainingMessage = typeof remaining === "number" ?
        (remaining ? [remaining, need.details.unit, "still needed."].filter(Boolean).join(" ") : need.details.name + " is covered.") : "";
      if (remainingMessage) message += " " + remainingMessage;
      if (!result.editToken) return done(message);
      render();
      const url = new URL(distroLink(entry, { publicCircle: context.publicCircle, target: meal.id }), location.origin);
      url.hash = new URLSearchParams({ edit: id + "." + result.editToken });
      showModal(frame("You’re signed up", `<div class="form-stack">${remainingMessage ? `<p>${esc(remainingMessage)}</p>` : ""}
        ${field("Private edit link", "link", url, "readonly")}
        <div class="dialog-actions"><button class="btn btn-primary" data-action="distro-copy-link" autofocus>Copy private edit link</button><button class="btn btn-outline" data-action="close">Done</button></div>
        <p class="quiet" role="status" data-distro-copy-status></p>
        </div>`, "Anyone with this private link can edit or cancel this signup. Save it somewhere private."));
    },
    async "distro-cancel-item"(form) {
      const context = currentDistro(state);
      await send(context, "distro.cancel", { id: context.entry.id, entry: form.dataset.id, token: state.route.guestEdit?.token });
      if (state.route.guestEdit) await routeToMeal(context.entry.id, context.meal.id, context.publicCircle);
      done("Signup canceled.");
    }
  };
  return { action, forms };
}

export function updateDistroInputs(input) {
  const form = input.form;
  if (!form?.dataset.form?.startsWith("distro-")) return;
  if (input.name === "type") {
    const food = form.querySelector("[data-food-fields]");
    if (food) food.hidden = input.value !== "food";
  }
  if (input.dataset.distroInput === "include-public-slot") {
    const slot = input.closest("[data-public-slot]").querySelector("[data-slot]");
    slot.hidden = slot.disabled = !input.checked;
  }
  if (input.dataset.distroInput === "rule") {
    form.querySelector("[data-add-slot]").hidden = input.value !== "weekly";
    form.querySelector("[data-monthly-note]").hidden = input.value !== "monthly";
    if (input.value !== "weekly") {
      for (const extra of [...form.querySelectorAll("[data-slot]:not([disabled])")].slice(1)) extra.remove();
    }
  }
  if (input.dataset.distroInput === "repeat") {
    const group = form.querySelector("[data-select-schedules]");
    group.hidden = group.disabled = input.value !== "selected";
  }
  const picker = input.closest("[data-allergens]");
  if (!picker) return;
  if (input.name === "has-other") picker.querySelector("[data-other-field]").hidden = !input.checked;
  const noKnown = picker.querySelector('[name="noAllergensReported"]');
  const selectedInputs = [...picker.querySelectorAll('input[name="allergen"]')];
  const other = picker.querySelector('[name="has-other"]');
  if (input.name === "noAllergensReported" && input.checked) {
    selectedInputs.forEach(node => { node.checked = false; });
    other.checked = false;
    picker.querySelector("[data-other-field]").hidden = true;
  } else if ((input.name === "allergen" || input.name === "has-other") && input.checked && noKnown?.checked) {
    noKnown.checked = false;
  }
  const selected = selectedInputs.filter(node => node.checked).map(node => node.value);
  if (other.checked) selected.push("Other");
  picker.querySelector("[data-selected-allergens]").textContent = selected.join(", ") || (noKnown?.checked ? "No known allergens reported." : "No allergens selected yet.");
}
export function filterDistroAllergens(input) {
  if (input.dataset.distroInput !== "allergens") return;
  const picker = input.closest("[data-allergens]");
  const list = picker.querySelector("[id=distro-allergen-options]");
  const query = input.value.trim().toLowerCase();
  const options = [...list.querySelectorAll("[data-allergen-option]")];
  for (const option of options) option.hidden = !option.dataset.allergenOption.includes(query);
  list.querySelector("[data-no-allergens]").hidden = options.some(option => !option.hidden);
}
