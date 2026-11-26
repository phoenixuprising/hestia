import { addDays, assert, changeWorkspace, circleInfo, newWorkspace, todayIn, workspaceView } from "./common/domain.mjs";
import { builtins } from "./common/plugins.mjs";

const storageKey = "common-ground-demo-v1";
const plugins = [
  ...builtins.map(plugin => ({ ...plugin, defaultEnabled: true })),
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

function seed() {
  const workspace = newWorkspace(plugins);
  const date = ahead => addDays(todayIn(timeZone), ahead);
  const members = [
    organizer, { id: "mara", name: "Mara", role: "member" },
    { id: "eli", name: "Eli", role: "member" }, { id: "sam", name: "Sam", role: "member" },
    { id: "nia", name: "Nia", role: "member" }, { id: "jules", name: "Jules", role: "member" }
  ];
  const plan = { id: "community-dinner-menu", plugin: "meal-plans", title: "Community dinner menu", author: "nia",
    description: "A warm, flexible menu for the weekend meal share. Use the cooking shift to coordinate prep.",
    data: { date: date(3), menu: "White bean and rosemary soup\nRoasted carrots\nBread and apple slices", servings: 24 } };
  const records = [
    { id: "rivera-meals", plugin: "meal-trains", title: "Dinner train for the Rivera household", author: "mara",
      description: "Six evenings of dinners for a household of three. A hearty vegetarian meal would be lovely. Label any major allergens and coordinate the drop-off with Mara in Messages.",
      data: { date: date(1), endDate: date(6), time: "17:30", place: "Near Maple Park", diet: "Vegetarian, serves 3" } },
    { id: "pantry-ride", plugin: "rides", title: "Ride to the community pantry", author: "eli",
      description: "One neighbor needs a ride to the pantry and back. There will be two grocery bags on the return trip.",
      data: { date: date(2), time: "10:00", place: "Maple Park entrance", destination: "Community pantry", direction: "Need a ride", capacity: 1 },
      related: "pantry-pickup" },
    { id: "soup-prep", plugin: "cooking", title: "Soup prep at the community kitchen", author: "sam",
      description: "Chop vegetables, cook a big pot of white bean soup, and pack portions for pickup. Bring an apron if you have one.",
      data: { date: date(3), time: "14:00", place: "Community kitchen", capacity: 6 },
      related: plan.id },
    { id: "winter-coats", plugin: "fundraising", title: "Winter coats for 20 neighbors", author: "nia",
      description: "Help cover the remaining cost of gently used winter coats for the next distribution. Coordinate payment with Nia in Messages.",
      data: { date: date(9), goal: 35000 } },
    { id: "pantry-pickup", plugin: "events", title: "Community pantry distribution", author: "mara",
      description: "Help arrange produce and pantry staples for neighbors to pick up. All supplies will be at the community center.",
      data: { date: date(4), time: "11:00", place: "Maple Community Center", capacity: 12 } },
    plan
  ];
  workspace.records = records.map(item => ({ related: "", createdAt: clock.now(), ...item }));
  workspace.commitments = [
    { record: "rivera-meals", slot: date(1), member: "sam", amount: 1 },
    { record: "rivera-meals", slot: date(3), member: "nia", amount: 1 },
    { record: "soup-prep", slot: "", member: "jules", amount: 1 },
    { record: "soup-prep", slot: "", member: "mara", amount: 1 },
    { record: "soup-prep", slot: "", member: "eli", amount: 1 },
    { record: "winter-coats", slot: "", member: "mara", amount: 10000 },
    { record: "winter-coats", slot: "", member: "sam", amount: 8500 },
    { record: "pantry-pickup", slot: "", member: "nia", amount: 1 }
  ];
  workspace.messages = [
    { id: "m1", plugin: "messages", author: "mara", body: "The pantry got an extra box of greens. I’ll bring it to the kitchen shift.", createdAt: new Date(Date.now() - 3600000).toISOString() },
    { id: "m2", plugin: "messages", author: "sam", body: "Thanks, Mara! I’ll bring the stock pot and some containers.", createdAt: new Date(Date.now() - 1200000).toISOString() },
    { id: "m3", plugin: "messages", author: "nia", body: "I added the soup and serving count to Meal planning. There are still a few prep spots open.", createdAt: new Date(Date.now() - 720000).toISOString() }
  ];
  return [{ id: "northside", name: "Northside Mutual Aid", timeZone, role: "organizer", workspace, members }];
}

let circles = seed();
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
  return { id, name, timeZone, role, invites: [], ...workspaceView(workspace, plugins, organizer, members) };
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
    const result = changeWorkspace(circle.workspace, plugins, organizer, input, clock);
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
