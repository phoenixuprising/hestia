import { allergens, dateLabel, localClock, moveMeal, needsAt, occurrence, preserveBookedMeals, stillNeeded, validDistroPlan } from "./common/distros.mjs";
import { canEditContribution, currentDistro, distroAction, distroLink, distroTime, fullDistroDate, slotLabel } from "./distro-views.mjs";
import { frame } from "./dialogs.mjs";
import { esc } from "./views.mjs";
import { textValue } from "./common/domain.mjs";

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
const planSlot = (slot, index) => `<fieldset class="distro-form-group" data-slot="${esc(slot.id)}">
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

function slugFor(title, entries) {
  const base = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 85).replace(/-$/, "") || "community-meal";
  const used = new Set(entries.map(entry => entry.plan?.slug));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(base + "-" + suffix)) suffix++;
  return base + "-" + suffix;
}

function slotValues(form, rule) {
  return [...form.querySelectorAll("[data-slot]")].map(row => ({
    id: row.dataset.slot, rule, date: row.querySelector('[name="slot-date"]').value,
    time: row.querySelector('[name="slot-time"]').value,
    place: textValue(row.querySelector('[name="slot-place"]').value, 140, "Location", true)
  }));
}

function scheduleForm(state, entry) {
  const clock = localClock(entry?.plan.zone || state.circle.timeZone);
  const slots = entry?.plan.slots ?? [{ id: crypto.randomUUID(), date: clock.date, time: "15:00", place: "" }];
  const rule = slots[0].rule ?? "weekly";
  const publish = state.circle.role === "organizer" ?
    `<label class="distro-check"><input name="publish" type="checkbox" ${entry?.public ? "checked" : ""}>
    Publish the name, schedule, and locations and allow guests to sign up.</label>` : "";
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

function needsForm(entry, meal, publicCircle) {
  const slots = entry.plan.slots.filter(slot => slot.rule !== "once");
  const repeat = slots.length ? `<label class="field"><span>Repeat</span>
    <select name="repeat" data-distro-input="repeat"><option value="once">This meal only</option>
    <option value="selected">On selected schedules</option></select></label>
    <fieldset class="distro-form-group" data-select-schedules hidden disabled><legend>Schedules</legend>
      ${slots.map(slot => `<label class="distro-check"><input type="checkbox" name="repeat-slot" value="${esc(slot.id)}">
        ${esc(slotLabel(slot))} · ${esc(slot.place)}</label>`).join("")}
      ${field("End date", "ends", "", 'type="date" min="' + localClock(entry.plan.zone).date + '"')}</fieldset>` : "";
  return dialogForm("Add a need", "need", fieldType() + field("Item" + requiredMark, "name", "", 'required maxlength="120" autofocus') +
    quantityField("Amount needed", "amount", "") + field("Unit", "unit", "", 'maxlength="40"') + repeat +
    (entry.public && !publicCircle ? '<label class="distro-check"><input type="checkbox" name="publish"> Show this need on the public distro page.</label>' : ""),
    "Post need", mealWhen(meal));
}

function allergenPicker(details) {
  return `<fieldset class="distro-form-group" data-allergens><legend>Allergens</legend><div class="distro-allergens">
    ${field('<span class="sr-only">Filter allergens</span>', "allergen-filter", "", 'type="search" placeholder="Search allergens" autocomplete="off" data-distro-input="allergens" aria-controls="distro-allergen-options" aria-expanded="false"')}
    <div id="distro-allergen-options" class="distro-allergen-options" hidden>
      ${allergens.map(value => `<label class="distro-check" data-allergen-option="${esc(value.toLowerCase())}">
        <input type="checkbox" name="allergen" value="${esc(value)}" ${details.allergens?.includes(value) ? "checked" : ""}>${esc(value)}</label>`).join("")}
      <label class="distro-check" data-allergen-option="other"><input type="checkbox" name="has-other" data-distro-input="other" ${details.other ? "checked" : ""}>Other</label>
      <p class="quiet" role="status" data-no-allergens hidden>No matching allergens.</p>
    </div><p class="quiet" data-selected-allergens>${esc([...(details.allergens ?? []), details.other ? "Other" : ""].filter(Boolean).join(", "))}</p>
  </div><div data-other-field ${details.other ? "" : "hidden"}>${field("Other allergen", "other", details.other, 'maxlength="120"')}</div>
  </fieldset>`;
}

function contributionForm(entry, meal, need, item, publicPage, guest) {
  const details = item?.details ?? {};
  const type = need?.type ?? item?.type ?? "food";
  const nameField = need ? "" : field("Item" + requiredMark, "name", details.name, 'required maxlength="120" autofocus');
  const amount = need?.amount ? stillNeeded(entry, meal, need, item?.id) : null;
  const remaining = amount !== null && !item ? `<p><strong>${esc([amount, need.details.unit, "still needed"].filter(Boolean).join(" "))}</strong></p>` : "";
  const units = need?.details.unit ? `<p class="quiet">Unit · ${esc(need.details.unit)}</p>` :
    field("Unit", "unit", details.unit, 'maxlength="40"');
  const food = `<div class="form-stack" data-food-fields ${type === "food" ? "" : "hidden"}>
    <label class="field"><span>Ingredients</span><textarea name="ingredients" rows="3" maxlength="1200">${esc(details.ingredients)}</textarea></label>${allergenPicker(details)}</div>`;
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
  async function savePlan(entry, plan, publish, id = entry?.id || crypto.randomUUID()) {
    const slots = plan.slots.map(slot => slot.id);
    if (!validDistroPlan(plan, slots)) throw new Error("Check the distro name, dates, times and locations.");
    await change("distro.save", { id, revision: entry?.revision ?? 0, slots, plan, public: publish ? plan : null });
  }
  const done = message => { closeModal(); render(); note(message); };
  const routeTo = href => navigate(href.slice(2));
  function sharedFields(context, item) {
    return { id: context.entry.id, entry: item, meal: context.meal.id, slot: context.meal.slot, date: context.meal.date };
  }
  async function send(context, operation, fields, details, publish = false) {
    if (context.publicCircle) {
      const path = "/api/public-distros/" + encodeURIComponent(context.publicCircle) + "/" + encodeURIComponent(context.entry.id);
      const result = await request(path, { operation, ...fields, public: details });
      state.distroPublic.entry = result.distro;
      return result;
    }
    return change(operation, { ...fields, details, public: publish ? details : undefined });
  }
  function openContribution(id, edit = false) {
    const context = currentDistro(state);
    if (!context.meal) return;
    const { entry, meal, publicCircle } = context;
    const item = edit ? entry.contributions.find(row => row.id === id) : null;
    if (edit && (!item?.details || !canEditContribution(item, state.route.guestEdit))) return;
    const need = (item?.need || !edit && id) ? needsAt(entry, meal).find(row => row.id === (item?.need || id)) : null;
    if (!edit && id && (!need || stillNeeded(entry, meal, need) === 0)) return;
    showModal(contributionForm(entry, meal, need, item, Boolean(publicCircle), !state.account));
  }
  const action = {
    "distro-new"() {
      if (state.route.page === "distros" && !state.route.slug && state.circle?.role === "organizer") showModal(scheduleForm(state));
    },
    "distro-edit"(button) {
      const entry = lookup(button.dataset.id);
      if (entry?.creator === state.account.id) showModal(scheduleForm(state, entry));
    },
    "distro-add-slot"(button) {
      const rows = button.closest("form").querySelector("[data-distro-slots]");
      if (rows.children.length >= 14) return note("A distro can have up to fourteen schedule slots.", true);
      rows.insertAdjacentHTML("beforeend", planSlot({ id: crypto.randomUUID(), date: "", time: "15:00", place: "" }, rows.children.length));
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
      showModal(dialogForm("Move this meal", "move", field("New date", "date", meal.date, 'required type="date" min="2000-01-01" max="2199-12-31" autofocus') +
        field("New time", "time", meal.time, 'required type="time"') + field("Location", "place", meal.place, 'required maxlength="140"'),
        "Move meal", "Existing signups stay attached. The change will be shown on this meal’s page.", entry.id));
    },
    "distro-collaborators"() {
      const { entry, canManage } = currentDistro(state);
      if (canManage) showModal(collaboratorsForm(state, entry));
    },
    "distro-need"() {
      const { entry, meal, publicCircle } = currentDistro(state);
      if (state.account && meal) showModal(needsForm(entry, meal, publicCircle));
    },
    "distro-stop-need"(button) {
      const { entry, canManage } = currentDistro(state);
      const need = entry?.needs.find(row => row.id === button.dataset.id);
      if (!need || !(canManage || need.mine)) return;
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
        if (!original || !occurrence(workspace.plan, original.meal)) throw new Error("This signup is no longer available.");
        routeTo(distroLink(workspace, { target: original.meal }));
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
    "distro-copy-link"(button) {
      run(async () => {
        const link = button.closest(".dialog-body").querySelector("input");
        try {
          await navigator.clipboard.writeText(link.value);
          note("Private link copied.");
        } catch {
          link.focus();
          link.select();
          note("Copy the selected private link.");
        }
      }, button);
    }
  };

  const forms = {
    async "distro-save"(form, values) {
      const entry = form.dataset.id ? lookup(form.dataset.id) : null;
      const title = textValue(values.title, 110, "Distro name", true);
      const slots = slotValues(form, values.rule);
      const base = entry?.plan ?? { slug: slugFor(title, state.circle.distros ?? []),
        key: 10_000 + crypto.getRandomValues(new Uint32Array(1))[0] % 800_000_000, zone: state.circle.timeZone, moves: {} };
      const plan = { ...(entry ? preserveBookedMeals(entry, base, slots) : { ...base, slots }), title };
      const publish = state.circle.role === "organizer" ? values.publish === "on" : Boolean(entry?.public);
      const id = entry?.id || crypto.randomUUID();
      await savePlan(entry, plan, publish, id);
      closeModal();
      if (!entry) routeTo(distroLink({ id, plan }));
      else render();
      note(entry ? "Distro schedule updated." : "Distro created.");
    },
    async "distro-move"(_form, values) {
      const { entry, meal, canManage } = currentDistro(state);
      if (!canManage || !meal) return;
      const place = textValue(values.place, 140, "Location", true);
      const plan = moveMeal(entry.plan, meal, { date: values.date, time: values.time, place });
      await savePlan(entry, plan, Boolean(entry.public));
      closeModal();
      routeTo(distroLink(entry, { target: meal.id }));
      note("Meal moved. Existing signups are still attached.");
    },
    async "distro-collaborators"(form) {
      await change("distro.collaborators", { id: form.dataset.id, members: new FormData(form).getAll("member") });
      done("Collaborators updated.");
    },
    async "distro-need"(form, values) {
      const context = currentDistro(state);
      const repeated = values.repeat === "selected";
      const slots = repeated ? new FormData(form).getAll("repeat-slot") : undefined;
      if (repeated && !slots.length) throw new Error("Select at least one schedule.");
      const fields = { ...sharedFields(context, crypto.randomUUID()), type: values.type, amount: nullableAmount(values.amount), slots };
      const details = { name: textValue(values.name, 120, "Item", true), unit: textValue(values.unit, 40, "Unit"),
        starts: repeated ? localClock(context.entry.plan.zone).date : null, ends: repeated && values.ends ? values.ends : null };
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
      const { entry, meal } = context;
      const item = form.dataset.id ? entry.contributions.find(row => row.id === form.dataset.id) : null;
      const need = needsAt(entry, meal).find(row => row.id === values.need);
      const id = item?.id || crypto.randomUUID();
      const type = need?.type || values.type;
      const quantity = nullableAmount(values.quantity);
      const details = { name: need?.details.name ?? textValue(values.name, 120, "Item", true),
        unit: need?.details.unit || textValue(values.unit, 40, "Unit"),
        ingredients: type === "food" ? textValue(values.ingredients, 1200, "Ingredients") : "",
        allergens: type === "food" ? new FormData(form).getAll("allergen") : [],
        other: type === "food" && values["has-other"] ? textValue(values.other, 120, "Other allergen") : "" };
      const result = await send(context, "distro.contribution", { ...sharedFields(context, id), type, quantity,
        need: need?.id || item?.need || undefined, token: state.route.guestEdit?.token }, details, values.publish === "on");
      let message = item ? "Contribution updated." : "You’re signed up.";
      const current = currentDistro(state);
      const remaining = need && stillNeeded(current.entry, current.meal, need);
      if (need) message += remaining ? " " + [remaining, need.details.unit, "still needed."].filter(Boolean).join(" ") : " " + need.details.name + " is covered.";
      if (!result.editToken) return done(message);
      render();
      const url = location.origin + location.pathname + distroLink(entry, { publicCircle: context.publicCircle, target: meal.id }) +
        "?edit=" + encodeURIComponent(id + "." + result.editToken);
      showModal(frame("You’re signed up", `<div class="form-stack"><p>${esc(message)}</p>
        ${field("Private edit link", "link", url, "readonly autofocus")}
        <div class="dialog-actions">${distroAction("copy-link", "Copy link")}<button class="btn btn-primary" data-action="close">Done</button></div>
        </div>`, "Keep this link somewhere private to edit or cancel your contribution."));
    },
    async "distro-cancel-item"(form) {
      const context = currentDistro(state);
      await send(context, "distro.cancel", { id: context.entry.id, entry: form.dataset.id, token: state.route.guestEdit?.token });
      if (state.route.guestEdit) routeTo(distroLink(context.entry, { publicCircle: context.publicCircle, target: context.meal.id }));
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
  if (input.dataset.distroInput === "rule") {
    form.querySelector("[data-add-slot]").hidden = input.value !== "weekly";
    form.querySelector("[data-monthly-note]").hidden = input.value !== "monthly";
    if (input.value !== "weekly") {
      for (const extra of [...form.querySelectorAll("[data-slot]")].slice(1)) extra.remove();
    }
  }
  if (input.dataset.distroInput === "repeat") {
    const group = form.querySelector("[data-select-schedules]");
    group.hidden = group.disabled = input.value !== "selected";
  }
  const picker = input.closest("[data-allergens]");
  if (!picker) return;
  if (input.name === "has-other") picker.querySelector("[data-other-field]").hidden = !input.checked;
  const selected = [...picker.querySelectorAll('input[name="allergen"]:checked')].map(node => node.value);
  if (picker.querySelector('[name="has-other"]').checked) selected.push("Other");
  picker.querySelector("[data-selected-allergens]").textContent = selected.join(", ");
}
export function filterDistroAllergens(input, open = true) {
  if (input.dataset.distroInput !== "allergens") return;
  const picker = input.closest("[data-allergens]");
  const list = picker.querySelector("[id=distro-allergen-options]");
  list.hidden = !open;
  input.setAttribute("aria-expanded", String(open));
  if (!open) return;
  const query = input.value.trim().toLowerCase();
  const options = [...list.querySelectorAll("[data-allergen-option]")];
  for (const option of options) option.hidden = !option.dataset.allergenOption.includes(query);
  list.querySelector("[data-no-allergens]").hidden = options.some(option => !option.hidden);
}
