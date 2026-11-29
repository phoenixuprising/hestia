import builtins from "./builtins.json" with { type: "json" };

export { builtins };

const fieldTypes = ["text", "textarea", "date", "time", "number", "money", "url", "choice"];
const workflows = ["list", "signup", "slots", "pledge", "chat", "lending", "distro"];
const tones = ["peach", "mint", "gold", "sage", "lavender", "blue"];
const icons = ["meal", "calendar", "pot", "notebook", "heart", "car", "message", "box", "hand", "leaf"];
const reserved = { date: "date", endDate: "date", time: "time", capacity: "number", goal: "money", place: "text" };

export function validatePlugin(plugin) {
  if (!plugin || typeof plugin !== "object" || !/^[a-z][a-z0-9-]{1,39}$/.test(plugin.id ?? "")) {
    throw new Error("Plugin ID must be a lowercase slug of 2–40 characters.");
  }
  for (const [key, max] of [["name", 40], ["singular", 40], ["about", 240]]) {
    if (typeof plugin[key] !== "string" || !plugin[key].trim() || plugin[key].length > max) {
      throw new Error("Invalid plugin " + key + ".");
    }
  }
  if (!workflows.includes(plugin.workflow) || !tones.includes(plugin.tone) || !icons.includes(plugin.icon)) {
    throw new Error("Unknown plugin workflow, color, or icon.");
  }
  if (["signup", "slots", "pledge", "lending"].includes(plugin.workflow) &&
      (typeof plugin.action !== "string" || !plugin.action.trim() || plugin.action.length > 40)) {
    throw new Error("This workflow requires an action label.");
  }
  if (!Array.isArray(plugin.fields) || plugin.fields.length > 12 || (["chat", "distro"].includes(plugin.workflow) && plugin.fields.length)) {
    throw new Error("Invalid custom fields.");
  }
  const ids = new Set();
  for (const f of plugin.fields) {
    if (!f || !/^[a-z][A-Za-z0-9]{0,29}$/.test(f.id ?? "") ||
        ["constructor", "prototype"].includes(f.id) || ids.has(f.id) || !fieldTypes.includes(f.type) ||
        typeof f.label !== "string" || !f.label.trim() || f.label.length > 80 ||
        (f.required !== undefined && typeof f.required !== "boolean") ||
        (f.hint !== undefined && (typeof f.hint !== "string" || f.hint.length > 200))) {
      throw new Error("Invalid plugin field.");
    }
    if (Object.hasOwn(reserved, f.id) && reserved[f.id] !== f.type) {
      throw new Error("Invalid type for the " + f.id + " field.");
    }
    if (f.type === "choice" &&
        (!Array.isArray(f.options) || !f.options.length || f.options.length > 12 ||
         f.options.some(option => typeof option !== "string" || !option.trim() || option.length > 80) ||
         new Set(f.options).size !== f.options.length)) {
      throw new Error("A choice needs one to twelve distinct options.");
    }
    if (f.initial !== undefined && (f.type !== "number" || !Number.isInteger(f.initial) || f.initial < 1 || f.initial > 1000)) {
      throw new Error("Invalid field default.");
    }
    ids.add(f.id);
  }
  const requiredFields = { signup: ["capacity"], slots: ["date", "endDate"], pledge: ["goal"] };
  for (const id of requiredFields[plugin.workflow] ?? []) {
    if (!plugin.fields.some(f => f.id === id && f.required)) {
      throw new Error("The " + plugin.workflow + " workflow needs a required " + id + " field.");
    }
  }
  if (plugin.actionBy) {
    const { field: key, value, label } = plugin.actionBy;
    const choice = plugin.fields.find(f => f.id === key && f.type === "choice");
    if (!choice?.options.includes(value) || typeof label !== "string" || !label.trim() || label.length > 40) {
      throw new Error("Invalid conditional action label.");
    }
  }
  return plugin;
}

export function actionLabel(plugin, record) {
  const variant = plugin.actionBy;
  return variant && record.data[variant.field] === variant.value ? variant.label : plugin.action;
}
