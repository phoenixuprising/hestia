const field = (id, type, label, extra = {}) => ({ id, type, label, ...extra });
const date = (label = "Date", required = true) => field("date", "date", label, { required });
const time = field("time", "time", "Time");
const place = (label = "Meeting place") => field("place", "text", label, {
  hint: "A public landmark or general area is usually enough."
});
const capacity = label => field("capacity", "number", label, { required: true, initial: 1 });

export const builtins = [
  {
    id: "meal-trains", name: "Meal trains", singular: "Meal train", icon: "meal", tone: "peach",
    about: "Coordinate meals for a household with one shared delivery schedule.",
    workflow: "slots", action: "Take a meal slot",
    fields: [
      date("First delivery date"), field("endDate", "date", "Last delivery date", { required: true }),
      time, place("Drop-off area"), field("diet", "text", "Dietary notes")
    ]
  },
  {
    id: "events", name: "Events", singular: "Event", icon: "calendar", tone: "mint",
    about: "Plan gatherings, share the details, and keep track of RSVPs.",
    workflow: "signup", action: "RSVP", fields: [date(), time, place(), capacity("Available places")]
  },
  {
    id: "cooking", name: "Cooking shifts", singular: "Cooking shift", icon: "pot", tone: "gold",
    about: "Organize group kitchen shifts and see how many helpers are coming.",
    workflow: "signup", action: "Join shift", fields: [date(), time, place("Kitchen"), capacity("Volunteer spots")]
  },
  {
    id: "meal-plans", name: "Meal planning", singular: "Meal plan", icon: "notebook", tone: "sage",
    about: "Keep menus, servings, and recipe links together for shared meals.",
    workflow: "list",
    fields: [
      date("Meal date", false), field("menu", "textarea", "Menu", { required: true }),
      field("servings", "number", "Servings"),
      field("recipe", "url", "Recipe link", { hint: "Link to Mealie or another recipe collection." })
    ]
  },
  {
    id: "fundraising", name: "Fundraising", singular: "Fundraiser", icon: "heart", tone: "lavender",
    about: "Share a funding goal and track what members have pledged in USD.",
    workflow: "pledge", action: "Pledge",
    fields: [field("goal", "money", "Goal in USD", { required: true }), date("Target date", false)]
  },
  {
    id: "rides", name: "Rides", singular: "Ride", icon: "car", tone: "blue",
    about: "Request a driver or offer seats to other circle members.",
    workflow: "signup", action: "Offer a ride",
    actionBy: { field: "direction", value: "Offering a ride", label: "Claim a seat" },
    fields: [
      field("direction", "choice", "Ride type", { required: true, options: ["Need a ride", "Offering a ride"] }),
      date(), time, place("Pickup area"), field("destination", "text", "Destination"),
      capacity("Driver or passenger spots")
    ]
  },
  {
    id: "messages", name: "Messages", singular: "Message", icon: "message", tone: "mint",
    about: "Talk with the members of your circle in a shared group conversation.",
    workflow: "chat", fields: []
  }
];

const fieldTypes = ["text", "textarea", "date", "time", "number", "money", "url", "choice"];
const workflows = ["list", "signup", "slots", "pledge", "chat"];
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
  if (["signup", "slots", "pledge"].includes(plugin.workflow) &&
      (typeof plugin.action !== "string" || !plugin.action.trim() || plugin.action.length > 40)) {
    throw new Error("This workflow requires an action label.");
  }
  if (!Array.isArray(plugin.fields) || plugin.fields.length > 12 || (plugin.workflow === "chat" && plugin.fields.length)) {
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
