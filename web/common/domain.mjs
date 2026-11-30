// Workspace rules for the standalone demo, which runs without Rails.
import { addDays, safeLink, todayIn } from "./display.mjs";

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function assert(condition, status, message) {
  if (!condition) throw new RequestError(status, message);
}

export function textValue(value, max, label, required = false) {
  assert(value === undefined || typeof value === "string", 400, "Invalid " + label + ".");
  const normalized = (value ?? "").trim();
  assert(!required || normalized, 400, label + " is required.");
  assert(normalized.length <= max, 400, label + " must be at most " + max + " characters.");
  return normalized;
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value &&
    value >= "2000-01-01" && value <= "2199-12-31";
}

export function dateSlots(start, end) {
  if (!validDate(start) || !validDate(end) || end < start || end > addDays(start, 44)) return [];
  const days = [];
  for (let date = start; date <= end; date = addDays(date, 1)) days.push(date);
  return days;
}

function moneyValue(value, label) {
  assert(/^\d{1,7}(\.\d{1,2})?$/.test(value), 400, label + " needs a USD amount with up to two decimal places.");
  const [dollars, fraction = ""] = value.split(".");
  const cents = Number(dollars) * 100 + Number(fraction.padEnd(2, "0"));
  assert(cents >= 1, 400, label + " must be greater than zero.");
  return cents;
}

const fieldReaders = {
  date(value, label) {
    assert(validDate(value), 400, label + " needs a valid date.");
    return value;
  },
  time(value, label) {
    assert(/^([01]\d|2[0-3]):[0-5]\d$/.test(value), 400, label + " needs a valid time.");
    return value;
  },
  number(value, label) {
    assert(/^\d{1,4}$/.test(value) && Number(value) >= 1 && Number(value) <= 1000,
      400, label + " must be between 1 and 1,000.");
    return Number(value);
  },
  money: moneyValue,
  url(value, label) {
    const url = safeLink(value);
    assert(url, 400, label + " must be an HTTP or HTTPS link without embedded credentials.");
    return url;
  },
  choice(value, label, field) {
    assert(field.options.includes(value), 400, "Choose a listed option for " + label + ".");
    return value;
  }
};

export function circleInfo(input) {
  const name = textValue(input.name, 60, "Circle name", true);
  const timeZone = textValue(input.timeZone, 80, "Time zone", true);
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format();
  } catch {
    throw new RequestError(400, "Choose a valid time zone such as America/Denver.");
  }
  return { name, timeZone };
}

export function newWorkspace(plugins) {
  return {
    enabled: plugins.filter(plugin => plugin.defaultEnabled).map(plugin => plugin.id),
    records: [], commitments: [], messages: [], loans: {}
  };
}

function activePlugin(workspace, plugins, id) {
  const plugin = plugins.find(candidate => candidate.id === id && workspace.enabled.includes(id));
  assert(plugin, 404, "This utility is unavailable.");
  return plugin;
}

function findRecord(workspace, plugins, id) {
  const record = workspace.records.find(candidate => candidate.id === id);
  assert(record, 404, "Activity not found.");
  return [record, activePlugin(workspace, plugins, record.plugin)];
}

function summary(record, plugin, commitments, member, workspace) {
  if (plugin.workflow === "lending") {
    const loan = workspace.loans?.[record.id] ?? null;
    return { count: loan ? 1 : 0, total: 1, mine: loan?.borrower === member.id ? 1 : 0, loan };
  }
  const own = commitments.filter(commitment => commitment.member === member.id);
  const canCoordinate = member.role === "organizer" || record.author === member.id;
  const count = commitments.length;
  if (plugin.workflow === "slots") {
    const days = dateSlots(record.data.date, record.data.endDate);
    const byDay = new Map(commitments.map(commitment => [commitment.slot, commitment]));
    return {
      count, total: days.length, mine: own.length,
      slots: days.map(date => {
        const assignee = byDay.get(date)?.member;
        return { date, filled: Boolean(assignee), mine: assignee === member.id, assignee: canCoordinate ? assignee : undefined };
      })
    };
  }
  if (plugin.workflow === "pledge") {
    return {
      count, total: record.data.goal, amount: commitments.reduce((sum, item) => sum + item.amount, 0),
      mine: own[0]?.amount ?? 0
    };
  }
  return {
    count, total: record.data.capacity ?? 0, mine: own.length,
    participants: canCoordinate && plugin.workflow === "signup" ? commitments.map(item => item.member) : undefined
  };
}

// The static demo supplies the same response fields as Rails using its local data.
function availability(record, plugin, progress, member, memberIds, today) {
  const upcoming = !record.data.date || record.data.date >= today;
  switch (plugin.workflow) {
    case "slots": {
      const openDates = progress.slots.filter(slot => !slot.filled && slot.date >= today).map(slot => slot.date);
      return { needsHelp: openDates.length > 0, remaining: openDates.length, openDates };
    }
    case "signup": {
      const remaining = progress.total - progress.count;
      const open = upcoming && remaining > 0;
      return { needsHelp: open, remaining, closed: !upcoming, canSignUp: open && !progress.mine };
    }
    case "pledge": {
      const goalReached = progress.amount >= progress.total;
      return { needsHelp: upcoming && !goalReached, goalReached };
    }
    case "lending": {
      const lenderActive = memberIds.has(record.author);
      const available = lenderActive && !progress.loan;
      const lender = record.author === member.id;
      return {
        needsHelp: available, lenderActive, canBorrow: available && !lender,
        canReturn: Boolean(progress.loan && (lender || progress.loan.borrower === member.id))
      };
    }
    default:
      return { needsHelp: false };
  }
}

export function workspaceView(workspace, plugins, member, members, today = todayIn("UTC")) {
  const memberIds = new Set(members.map(item => item.id));
  const organizer = member.role === "organizer";
  const enabled = new Map(plugins.filter(plugin => workspace.enabled.includes(plugin.id)).map(plugin => [plugin.id, plugin]));
  const byRecord = new Map();
  for (const commitment of workspace.commitments) {
    if (!byRecord.has(commitment.record)) byRecord.set(commitment.record, []);
    byRecord.get(commitment.record).push(commitment);
  }
  return {
    plugins: plugins.map(plugin => ({ ...plugin, enabled: enabled.has(plugin.id) })),
    records: workspace.records.filter(record => enabled.has(record.plugin)).map(record => {
      const plugin = enabled.get(record.plugin);
      const progress = summary(record, plugin, byRecord.get(record.id) ?? [], member, workspace);
      const lending = plugin.workflow === "lending";
      const canEdit = record.author === member.id || !lending && organizer;
      return {
        ...record, progress, availability: availability(record, plugin, progress, member, memberIds, today),
        canEdit, canRemove: canEdit && (!lending || !progress.loan), canPublish: organizer && !lending
      };
    }),
    messages: workspace.messages.filter(message => enabled.has(message.plugin)).map(message => ({
      ...message, canRemove: organizer || message.author === member.id
    })),
    members
  };
}

export function activityFields(fields, input) {
  return Object.fromEntries(fields.map(field => {
    const max = field.type === "textarea" ? 3000 : field.type === "url" ? 500 : 240;
    const value = textValue(input[field.id], max, field.label, field.required);
    const read = fieldReaders[field.type];
    return [field.id, value && read ? read(value, field.label, field) : value];
  }));
}

function saveRecord(workspace, plugins, member, input, clock) {
  const plugin = activePlugin(workspace, plugins, input.plugin);
  assert(plugin.workflow !== "chat", 400, "Use the conversation to send a message.");
  const existing = input.id ? findRecord(workspace, plugins, input.id)[0] : null;
  if (existing) {
    assert(existing.plugin === plugin.id, 400, "An activity belongs to its original utility.");
    assert(existing.author === member.id || plugin.workflow !== "lending" && member.role === "organizer", 403,
      plugin.workflow === "lending" ? "Only the lender can edit this listing." : "Only the author or an organizer can edit this activity.");
  } else {
    assert(workspace.records.length < 1500, 409, "The circle has reached its activity limit. Remove an older activity to make space.");
  }
  assert(input.data && typeof input.data === "object" && !Array.isArray(input.data), 400, "Activity fields are required.");
  const data = activityFields(plugin.fields, input.data);
  const claims = existing ? workspace.commitments.filter(item => item.record === existing.id) : [];
  if (plugin.workflow === "slots") {
    const days = dateSlots(data.date, data.endDate);
    assert(days.length, 400, "Choose a delivery period of 1 to 45 days.");
    assert(claims.every(item => days.includes(item.slot)), 409, "Keep the dates with existing signups in the meal train.");
  }
  if (plugin.workflow === "signup") {
    assert(data.capacity >= claims.length, 409, "Capacity cannot be lower than the number of signups.");
  }
  const related = textValue(input.related, 60, "Related activity");
  if (related && related !== existing?.related) {
    assert(related !== existing?.id, 400, "Choose a different activity to link.");
    findRecord(workspace, plugins, related);
  }
  const item = {
    id: existing?.id ?? clock.id(), plugin: plugin.id,
    title: textValue(input.title, 110, plugin.singular + " title", true),
    description: textValue(input.description, 4000, "Details"),
    data, related, author: existing?.author ?? member.id,
    createdAt: existing?.createdAt ?? clock.now()
  };
  if (existing) workspace.records[workspace.records.indexOf(existing)] = item;
  else workspace.records.push(item);
  return { id: item.id };
}

function removeRecord(workspace, plugins, member, input) {
  const [record, plugin] = findRecord(workspace, plugins, input.id);
  assert(record.author === member.id || plugin.workflow !== "lending" && member.role === "organizer", 403,
    plugin.workflow === "lending" ? "Only the lender can remove this listing." : "Only the author or an organizer can remove this activity.");
  assert(plugin.workflow !== "lending" || !workspace.loans?.[record.id], 409,
    "Mark the item returned before removing its listing.");
  workspace.records = workspace.records.filter(item => item.id !== record.id);
  workspace.commitments = workspace.commitments.filter(item => item.record !== record.id);
  for (const item of workspace.records) if (item.related === record.id) item.related = "";
}

function changeLoan(workspace, plugins, member, input, clock, members) {
  const [record, plugin] = findRecord(workspace, plugins, input.id);
  assert(plugin.workflow === "lending", 400, "Choose an item-sharing listing.");
  const current = workspace.loans?.[record.id];
  if (input.operation === "loan.checkout") {
    assert(Object.keys(input).sort().join(",") === "id,operation", 400, "Choose an item to borrow.");
    assert(record.author !== member.id, 400, "You cannot borrow your own item.");
    assert(members.some(candidate => candidate.id === record.author), 409,
      "The lender is no longer a member of this circle. This item cannot be borrowed.");
    assert(!current, 409, "This item is already checked out. Refresh to see its availability.");
    const loan = { id: clock.id(), borrower: member.id, checkedOutAt: clock.now() };
    (workspace.loans ??= {})[record.id] = loan;
    return { loanId: loan.id };
  }
  assert(Object.keys(input).sort().join(",") === "id,loanId,operation", 400, "Choose the current loan to return.");
  assert(current && current.id === input.loanId, 409,
    "This loan is no longer active. Refresh to see the current availability.");
  assert(record.author === member.id || current.borrower === member.id, 403,
    "Only the lender or borrower can mark this item returned.");
  delete workspace.loans[record.id];
}

function setCommitment(workspace, plugins, member, input, clock, _members, timeZone) {
  const [record, plugin] = findRecord(workspace, plugins, input.id);
  assert(["slots", "signup", "pledge"].includes(plugin.workflow), 400, "This activity does not take signups or pledges.");
  assert(typeof input.active === "boolean", 400, "Choose a signup action.");
  const slot = plugin.workflow === "slots" ? input.slot : "";
  if (plugin.workflow === "slots") {
    assert(dateSlots(record.data.date, record.data.endDate).includes(slot), 400, "Choose a delivery date.");
  }
  const matching = workspace.commitments.filter(item => item.record === record.id && item.slot === slot);
  const existing = matching.find(item => item.member === member.id);
  if (!input.active) {
    if (existing) workspace.commitments.splice(workspace.commitments.indexOf(existing), 1);
    return;
  }
  const now = clock.now();
  const today = todayIn(timeZone, Date.parse(now));
  if (plugin.workflow === "slots") {
    assert(existing || slot >= today, 409, "Signups for this date are closed.");
    assert(existing || !matching.length, 409, "Another member already took this meal slot.");
  }
  if (plugin.workflow === "signup") {
    assert(existing || !record.data.date || record.data.date >= today, 409, "Signups for this date are closed.");
    assert(existing || matching.length < record.data.capacity, 409, "All the spots have been claimed.");
  }
  const amount = plugin.workflow === "pledge" ? moneyValue(input.amount, "Pledge") : 1;
  if (existing) existing.amount = amount;
  else {
    assert(workspace.commitments.length < 20000, 409, "The circle has reached its signup limit.");
    workspace.commitments.push({ record: record.id, slot, member: member.id, amount, createdAt: now });
  }
}

function sendMessage(workspace, plugins, member, input, clock) {
  const plugin = activePlugin(workspace, plugins, input.plugin);
  assert(plugin.workflow === "chat", 400, "Choose a conversation.");
  assert(workspace.messages.length < 4000, 409, "The circle has reached its message limit. Remove older messages to make space.");
  const body = textValue(input.body, 2000, "Message", true);
  const message = { id: clock.id(), plugin: plugin.id, author: member.id, body, createdAt: clock.now() };
  workspace.messages.push(message);
  return { id: message.id };
}

function removeMessage(workspace, plugins, member, input) {
  const index = workspace.messages.findIndex(item => item.id === input.id);
  const message = workspace.messages[index];
  assert(message, 404, "Message not found.");
  activePlugin(workspace, plugins, message.plugin);
  assert(message.author === member.id || member.role === "organizer", 403, "Only the author or an organizer can remove a message.");
  workspace.messages.splice(index, 1);
}

function setPlugin(workspace, plugins, member, input) {
  assert(member.role === "organizer", 403, "Only organizers can change installed utilities.");
  assert(plugins.some(plugin => plugin.id === input.plugin) && typeof input.enabled === "boolean", 400, "Choose an installed utility.");
  const enabled = new Set(workspace.enabled);
  if (input.enabled) enabled.add(input.plugin);
  else enabled.delete(input.plugin);
  workspace.enabled = [...enabled];
}

const changes = new Map(Object.entries({
  "record.save": saveRecord, "record.remove": removeRecord, "commitment.set": setCommitment,
  "loan.checkout": changeLoan, "loan.return": changeLoan,
  "message.send": sendMessage, "message.remove": removeMessage, "plugin.set": setPlugin
}));

export function changeWorkspace(workspace, plugins, member, input, clock, members = [], timeZone = "UTC") {
  const change = changes.get(input.operation);
  assert(change, 400, "Unknown workspace action.");
  return change(workspace, plugins, member, input, clock, members, timeZone) ?? {};
}
