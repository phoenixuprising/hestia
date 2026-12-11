import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { testDatabase } from "./support/database.mjs";
import { testServer } from "./support/server.mjs";
import { createDistroHandlers } from "../web/distro-actions.mjs";
import { renderDistros } from "../web/distro-views.mjs";

test("new distro can continue to explicit publication after saving its private schedule", async () => {
  const id = "fixture-distro";
  const circle = {id: "fixture-circle", canManage: true, availabilityDate: "2072-02-07", distros: []};
  const state = {circle, route: {page: "distros"}};
  const slot = {id: "fixture-slot", rule: "once", date: circle.availabilityDate, time: "15:00", place: "Private fixture location"};
  const row = {dataset: {}, querySelector(selector) {
    return {value: slot[selector.match(/slot-(date|time|place)/)[1]]};
  }};
  const form = {dataset: {}, querySelectorAll: () => [row]};
  const title = "Private fixture schedule";
  let markup;
  const handlers = createDistroHandlers({
    state,
    showModal(html) { markup = html; },
    closeModal() { markup = undefined; },
    async change(operation, fields) {
      assert.equal(operation, "distro.schedule");
      assert.deepEqual(fields, {id: undefined, revision: 0, title, slots: [{...slot, id: undefined}]});
      circle.distros = [{id, canPublishSchedule: true, plan: {title, slots: [slot]}}];
      return {id};
    },
    async navigate(route) {
      assert.deepEqual(route, {page: "distros", circleId: circle.id, entryId: id, target: undefined});
    },
    note() {}
  });
  handlers.action["distro-new"]();
  assert.match(markup, /name="publish" type="checkbox" checked/);
  await handlers.forms["distro-save"](form, {title, rule: "once", publish: "on"});
  assert.match(markup, /Public location/);
  assert.doesNotMatch(markup, /Private fixture/);
  await handlers.forms["distro-save"](form, {title, rule: "once"});
  assert.equal(markup, undefined);
});

test("distro separates private details from public copies and protects guest edit capability", { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "hestia-distro-smoke-"));
  const db = await testDatabase(t, dir);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const code = "distro-test-bootstrap-fixture";
  const server = testServer({ env: { ...db.env, PORT: String(port), BIND_HOST: "127.0.0.1",
    APP_ORIGIN: origin, BOOTSTRAP_TOKEN: code } });
  t.after(async () => { try { await server.stop(); } finally { await rm(dir, { recursive: true, force: true }); } });
  await server.start();

  async function api(route, { body, status = 200, cookie } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    const response = await fetch(origin + "/api/" + route, body ? {
      method: "POST", headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    } : { headers });
    const data = await response.json();
    assert.equal(response.status, status, `Expected HTTP ${status}, received ${response.status}`);
    return { data, cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }
  const {data: owner, cookie} = await api("setup", {body: {
    code, handle: "rowan", name: "Fixture Organizer", password: "fixture password for distro",
    circleName: "Fixture circle", timeZone: "UTC"
  }});
  assert.ok(cookie);
  const circleId = owner.selectedCircle;
  const circleRoute = "circles/" + circleId;
  const change = (body, status = 200) => api(circleRoute + "/change", {body, cookie, status});
  const date = offset => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const appointment = {rule: "once", date: date(7), time: "15:00", place: "Synthetic picnic shelter"};
  const payload = {operation: "distro.schedule", revision: 0, title: "Private meal fixture", slots: [appointment]};
  await change(payload, 404);
  await change({operation: "plugin.set", plugin: "distros", enabled: true});
  const {data: saved} = await change(payload);
  const id = saved.id;
  const stored = saved.circle.distros.find(entry => entry.id === id);
  const plan = stored.plan;
  const slot = plan.slots[0].id;
  assert.deepEqual(plan.slots, [{...appointment, id: slot}]);
  assert.equal(plan.title, payload.title);
  assert.equal(plan.zone, "UTC");
  assert.deepEqual(plan.moves, {});
  const publicRoute = "public-distros/" + circleId + "/" + id;
  await api(circleRoute, {status: 401});
  await api(publicRoute, {status: 404});
  await change({operation: "distro.save", id, revision: stored.revision, plan, slots: [slot]}, 400);
  const publicPlan = {...plan, title: "Published meal fixture", slug: "published-meal-fixture",
    slots: [{...plan.slots[0], place: "Public park"}]};
  await change({operation: "distro.publish", id, revision: stored.revision, title: publicPlan.title, slots: publicPlan.slots});
  const {data: published} = await api(publicRoute);
  assert.deepEqual(published.public, publicPlan);
  assert.equal(published.creator, undefined);
  assert.equal(published.plan, undefined);
  assert.ok(!JSON.stringify(published).includes(plan.title));
  assert.ok(!JSON.stringify(published).includes(plan.slots[0].place));
  const target = {meal: slot + "." + plan.key, slot, date: plan.slots[0].date};
  const publicDetail = publicRoute + "?page=1&target=" + encodeURIComponent(target.meal);
  const privateDetail = circleRoute + "/distros/" + id + "?target=" + encodeURIComponent(target.meal);
  await api(privateDetail, {status: 401});
  const calendar = (await api(publicRoute + "?page=1&calendar=1&target=" + target.date.slice(0, 7))).data;
  assert.deepEqual(calendar.meals.map(meal => meal.id), [target.meal]);
  assert.equal(calendar.meals[0].place, "Public park");
  assert.equal((await api(privateDetail, {cookie})).data.meal.place, "Synthetic picnic shelter");
  const food = {operation: "distro.contribution", id, entry: crypto.randomUUID(), type: "food", ...target,
    details: {name: "Private bread", ingredients: "Private recipe", allergens: ["Wheat"]},
    public: {name: "Published bread", allergens: ["Sesame"]}};
  await change({...food, date: date(8)}, 404);
  const {data: privateFood} = await change(food);
  const storedFood = privateFood.circle.distros[0].contributions.find(item => item.id === food.entry);
  assert.equal(storedFood.details.ingredients, "Private recipe");
  assert.deepEqual(storedFood.details.allergens, ["Wheat"]);
  const explicitNone = {...food, entry: crypto.randomUUID(), details: {name: "Private fruit", noAllergensReported: true},
    public: {name: "Published fruit", noAllergensReported: true}};
  const legacyFood = {...food, entry: crypto.randomUUID(), details: {name: "Private stew", allergens: [], other: ""}, public: undefined};
  await change(explicitNone);
  await change(legacyFood);
  const privateMeal = (await api(privateDetail, {cookie})).data;
  assert.equal(privateMeal.contributions.find(item => item.id === explicitNone.entry).details.noAllergensReported, true);
  assert.equal(Object.hasOwn(privateMeal.contributions.find(item => item.id === legacyFood.entry).details, "noAllergensReported"), false);
  const privateRoute = {circleId, entryId: id, target: target.meal};
  const privateView = renderDistros({circle: {id: circleId, plugins: [{id: "distros", enabled: true}]},
    route: privateRoute, distroPage: {route: privateRoute, entry: privateMeal}});
  assert.match(privateView, /Reported allergens: Wheat/);
  assert.match(privateView, /Reported allergens: None reported by contributor/);
  assert.match(privateView, /Reported allergens: Not provided/);
  assert.match(privateView, /<details><summary>Ingredients<\/summary>/);
  const publicMeal = (await api(publicDetail)).data;
  const publicFruit = publicMeal.contributions.find(item => item.id === explicitNone.entry);
  assert.equal(publicFruit.public.name, "Published fruit");
  assert.equal(Object.hasOwn(publicFruit.public, "noAllergensReported"), false);
  assert.equal(Object.hasOwn(publicFruit, "details"), false);
  const publicView = renderDistros({route: privateRoute, distroPublic: {entry: publicMeal}});
  assert.match(publicView, /<details><summary>Ingredients &amp; allergens<\/summary>\s*<p>Allergens: Sesame<\/p>/);
  assert.doesNotMatch(publicView, /Reported allergens|Private fruit|Private stew|Private recipe|Wheat/);
  await change({...explicitNone, entry: crypto.randomUUID(), details: {name: "Contradictory food", noAllergensReported: true, allergens: ["Wheat"]}}, 400);
  await change({...explicitNone, entry: crypto.randomUUID(), details: {name: "Invalid report", noAllergensReported: "yes"}}, 400);
  await change({operation: "distro.cancel", id, entry: explicitNone.entry});
  await change({operation: "distro.cancel", id, entry: legacyFood.entry});
  const publishedFood = (await api(publicRoute)).data.contributions.find(item => item.id === food.entry);
  assert.equal(publishedFood.public.name, "Published bread");
  assert.equal(publishedFood.public.ingredients, "");
  assert.equal(Object.hasOwn(publishedFood.public, "noAllergensReported"), false);
  assert.equal(publishedFood.details, undefined);
  assert.equal(publishedFood.editInWorkspace, undefined);
  const {data: publicOwnerView} = await api(publicDetail, {cookie});
  assert.equal(publicOwnerView.contributions.find(item => item.id === food.entry).editInWorkspace, true);
  const state = {account: owner.account, circles: owner.circles, circle: {id: "another-circle"},
    distroPublic: {entry: publicOwnerView}, route: {circleId, target: target.meal}};
  assert.match(renderDistros(state), /Edit Published bread in workspace/);
  assert.doesNotMatch(renderDistros({...state, circles: []}), /data-action="distro-edit-item"/);
  let modal;
  const handlers = createDistroHandlers({state, run: task => task(),
    async selectCircle(selected, reset) {
      assert.equal(selected, circleId);
      assert.equal(reset, false);
      state.circle = (await api(circleRoute, {cookie})).data;
    },
    async navigate(route) {
      assert.deepEqual(route, { page: "distros", circleId, entryId: id, target: target.meal });
      state.distroPublic = null;
      state.route = route;
      state.distroPage = { route, entry: (await api(privateDetail, {cookie})).data };
    },
    showModal(markup) { modal = markup; }
  });
  await handlers.action["distro-edit-item"]({dataset: {id: food.entry}});
  assert.match(modal, /Private recipe/);
  assert.match(modal, /Cancel signup/);
  await api(publicRoute, {body: {operation: "distro.cancel", entry: food.entry}, status: 404});
  await api(publicRoute, {body: {operation: "distro.cancel", entry: food.entry}, cookie, status: 403});
  await change({operation: "distro.cancel", id, entry: food.entry});

  const publicFood = {...food, entry: crypto.randomUUID()};
  const {data: publicReceipt} = await api(publicRoute, {body: publicFood, cookie});
  const publicItem = publicReceipt.distro.contributions.find(item => item.id === publicFood.entry);
  assert.equal(publicItem.mine, true);
  assert.equal(publicItem.editInWorkspace, undefined);
  assert.match(renderDistros({...state, distroPublic: {entry: (await api(publicDetail, {cookie})).data}, route: {circleId, target: target.meal}}),
    /aria-label="Edit Published bread"/);
  await api(publicRoute, {body: {...publicFood, public: {name: "Updated bread"}}, cookie});
  await api(publicRoute, {body: {operation: "distro.cancel", entry: publicFood.entry}, cookie});

  const needId = crypto.randomUUID();
  const need = {operation: "distro.need", entry: needId, type: "supplies", amount: 2, ...target,
    public: {name: "Fixture plates", unit: "packs"}};
  await api(publicRoute, {body: need, status: 401});
  await api(publicRoute, {body: need, cookie});
  const entry = crypto.randomUUID();
  const claim = {operation: "distro.contribution", entry, type: "supplies", need: needId, ...target,
    public: {name: "Fixture claim", unit: "packs", email: "fixture@example.invalid"}};
  const hiddenClaim = crypto.randomUUID();
  await change({...claim, id, entry: hiddenClaim, quantity: 1, public: undefined, details: {name: "Private contribution"}});
  const detail = (await api(publicDetail)).data;
  assert.equal(detail.mealNeeds[0].remaining, 1);
  assert.equal(detail.mealNeeds[0].canClaim, true);
  assert.equal(detail.claims, undefined);
  assert.ok(!JSON.stringify(detail).includes(hiddenClaim));
  assert.deepEqual(detail.contributions, []);
  await change({operation: "distro.cancel", id, entry: hiddenClaim});
  await api(publicRoute, {body: {...claim, date: date(8), quantity: 1}, status: 404});
  await api(publicRoute, {body: claim, status: 409});
  const {data: receipt} = await api(publicRoute, {body: {...claim, quantity: 1}});
  assert.ok(receipt.editToken);
  const freshPublicMeal = (await api(publicDetail)).data;
  assert.equal(Object.hasOwn(freshPublicMeal, "editToken"), false);
  assert.equal(JSON.stringify(freshPublicMeal).includes(receipt.editToken), false);
  await api(publicRoute, {body: {operation: "distro.cancel", entry}, status: 404});
  const item = receipt.distro.contributions.find(item => item.id === entry);
  assert.equal(item.quantity, 1);
  assert.equal(item.public.name, "Fixture plates");
  assert.equal(item.public.email, undefined);
  assert.equal(item.author, undefined);
  assert.equal(item.token, undefined);
  await api(publicRoute, {body: {...claim, entry: crypto.randomUUID(), quantity: 2}, status: 409});
  await api(publicRoute, {body: {...claim, quantity: 2}, status: 404});
  const latest = (await api(circleRoute, {cookie})).data.distros[0];
  const newDate = date(8);
  const move = {operation: "distro.move-public", id, meal: target.meal, time: "15:00", place: "Public park"};
  await change({...move, date: newDate, revision: latest.revision});
  assert.equal((await api(privateDetail, {cookie})).data.meal.date, target.date);
  await api(publicRoute, {body: {...claim, quantity: 2, token: receipt.editToken}, status: 404});
  await api(publicRoute, {body: {...claim, date: newDate, quantity: 2, token: receipt.editToken}});
  const beforePastMove = (await api(circleRoute, {cookie})).data.distros[0];
  const pastDate = date(-2);
  await change({...move, date: pastDate, revision: beforePastMove.revision});
  const past = (await api(publicDetail)).data;
  assert.equal(past.openForSignups, false);
  assert.equal(past.mealNeeds[0].canClaim, false);
  await api(publicRoute, {body: {...claim, date: pastDate, entry: crypto.randomUUID(), quantity: 1}, status: 409});
  await api(publicRoute, {body: {...claim, date: pastDate, quantity: 1, token: receipt.editToken}});
  await api(publicRoute, {body: {operation: "distro.cancel", entry, token: receipt.editToken}});
  assert.deepEqual((await api(publicRoute)).data.contributions, []);

});
