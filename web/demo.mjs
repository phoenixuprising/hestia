import { assert, changeWorkspace, circleInfo, newWorkspace, workspaceView } from "./common/domain.mjs";
import { todayIn } from "./common/display.mjs";
import { builtins } from "./common/plugins.mjs";
import { sampleCircle } from "./common/sample-circle.mjs";

const storageKey = "common-ground-demo-v1";
const plugins = [
  ...builtins.map(plugin => ({ ...plugin, defaultEnabled: plugin.defaultEnabled !== false })),
  {
    id: "tool-library", name: "Tool library", singular: "Tool listing", icon: "box", tone: "sage",
    about: "Share tools with your circle and reserve available items.", workflow: "signup", action: "Reserve a tool",
    fields: [
      { id: "equipment", type: "text", label: "Equipment and condition", required: true },
      { id: "date", type: "date", label: "Pickup date" },
      { id: "place", type: "text", label: "Pickup area" },
      { id: "capacity", type: "number", label: "Available items", required: true, initial: 1 }
    ]
  }
];
const account = { id: "rowan", handle: "rowan", name: "Rowan" };
const organizer = { ...account, role: "organizer" };
const timeZone = "America/Denver";
const clock = { id: () => crypto.randomUUID(), now: () => new Date().toISOString() };


let circles = [{
  id: "northside", name: "Northside Mutual Aid", timeZone, role: "organizer",
  ...sampleCircle(plugins, organizer, timeZone)
}];
try {
  const saved = localStorage.getItem(storageKey);
  if (saved) circles = JSON.parse(saved);
} catch {
  // The demo also runs with in-memory state when storage is unavailable.
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(circles));
  } catch {
    // Changes are still usable until the page is reloaded.
  }
}

function session() {
  return { account, needsSetup: false, circles: circles.map(({ id, name, timeZone, role }) => ({ id, name, timeZone, role })) };
}

function view(circle) {
  const { id, name, timeZone, role, workspace, members } = circle;
  const availabilityDate = todayIn(timeZone);
  return { id, name, timeZone, availabilityDate, role, canManage: role === "organizer", invites: [],
    ...workspaceView(workspace, plugins, organizer, members, availabilityDate) };
}

export async function demoRequest(path, input) {
  const [root, id, action] = path.slice(5).split("/");
  if (root === "session") return session();
  if (root === "circles" && !id && input) {
    const circle = { id: clock.id(), ...circleInfo(input), role: "organizer", workspace: newWorkspace(plugins), members: [organizer] };
    circles.push(circle);
    persist();
    return { ...session(), selectedCircle: circle.id };
  }
  const circle = circles.find(item => item.id === id);
  assert(circle, 404, "Circle not found.");
  if (!action) return view(circle);
  if (action === "change") {
    const result = changeWorkspace(circle.workspace, plugins, organizer, input, clock, circle.members, circle.timeZone);
    persist();
    return { ...result, circle: view(circle) };
  }
  if (action === "settings") {
    Object.assign(circle, circleInfo(input));
    persist();
    return { ...session(), circle: view(circle) };
  }
  assert(false, 404, "This action is available on a self-hosted instance.");
}

export { demoRequest as request };
