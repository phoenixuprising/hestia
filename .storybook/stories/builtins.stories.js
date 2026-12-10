import { renderWorkspace } from "../../web/views.mjs";
import { todayIn, addDays } from "../../web/common/display.mjs";
import { workspaceView } from "../../web/common/domain.mjs";
import catalog from "../../web/common/builtins.json" with { type: "json" };

export default { title: "Hestia/Utilities" };

const today = todayIn("UTC");
const plugins = catalog.filter(plugin => plugin.id !== "distros");
const examples = {
  "meal-trains": ["Meal train for the Rivera household", "Three dinners still needed this week.", { date: addDays(today, 1), endDate: addDays(today, 4), time: "18:00", place: "Cedar Community Center", diet: "Vegetarian options appreciated" }],
  events: ["Neighborhood seed swap", "Bring seeds to trade and label what you share.", { date: addDays(today, 5), time: "10:30", place: "Maple Park", capacity: 4 }],
  cooking: ["Community kitchen · soup shift", "Chop vegetables and prepare a big pot of lentil soup.", { date: addDays(today, 2), time: "16:00", place: "Cedar Community Kitchen", capacity: 3 }],
  "meal-plans": ["Friday shared supper menu", "Roasted squash, herbed rice, green salad, and apple crisp.", { date: addDays(today, 3), menu: "Roasted squash, herbed rice, green salad, and apple crisp", servings: 18, recipe: "https://example.org/recipes/supper" }],
  fundraising: ["Replace the community pantry fridge", "A reliable fridge will keep donated produce fresh.", { goal: 120000, date: addDays(today, 20) }],
  rides: ["Ride to the Saturday market", "Offering two seats from the north side.", { direction: "Offering a ride", date: addDays(today, 4), time: "09:00", place: "Northside Library", destination: "Saturday Market", capacity: 3 }],
  "item-sharing": ["Borrowable folding tables", "Four sturdy tables available for neighborhood gatherings.", { instructions: "Pickup at the Cedar Community Center; please return them clean." }]
};

function story(id) {
  const [title, description, data] = examples[id];
  const author = "fixture-morgan";
  const record = { id: `fixture-${id}`, plugin: id, title, description, data, author, createdAt: today };
  const members = [{ id: author, name: "Morgan Fixture", role: "organizer" }, { id: "fixture-jules", name: "Jules Fixture", role: "member" }];
  const workspace = {
    enabled: plugins.map(plugin => plugin.id),
    records: [record],
    commitments: id === "meal-trains"
      ? [{ record: record.id, slot: addDays(today, 1), member: "fixture-jules", amount: 1, createdAt: today }]
      : id === "fundraising"
        ? [{ record: record.id, slot: "", member: "fixture-jules", amount: 87500, createdAt: today }]
        : id === "rides"
          ? [{ record: record.id, slot: "", member: "fixture-jules", amount: 1, createdAt: today }]
          : [],
    loans: {}
  };
  const account = members[1];
  const view = workspaceView(workspace, plugins, account, members, today);
  const state = {
    account,
    circles: [{ id: "fixture-circle", name: "Cedar Neighbors" }],
    route: { page: "activity", id: record.id },
    circle: { id: "fixture-circle", name: "Cedar Neighbors", role: "member", canManage: false, timeZone: "UTC", availabilityDate: today, ...view }
  };
  const container = document.createElement("div");
  container.innerHTML = renderWorkspace(state);
  container.addEventListener("click", event => {
    if (event.target.closest("a")) event.preventDefault();
  });
  return container;
}

export const MealTrains = { name: "Meal trains", render: () => story("meal-trains") };
export const Events = { name: "Events", render: () => story("events") };
export const Cooking = { name: "Cooking shifts", render: () => story("cooking") };
export const MealPlans = { name: "Meal planning", render: () => story("meal-plans") };
export const Fundraising = { name: "Fundraising", render: () => story("fundraising") };
export const Rides = { name: "Rides", render: () => story("rides") };
export const ItemSharing = { name: "Item sharing", render: () => story("item-sharing") };
