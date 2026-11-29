import { localClock, moveMeal, nextMeals } from "../../web/common/distros.mjs";
import { createDistroHandlers, filterDistroAllergens, updateDistroInputs } from "../../web/distro-actions.mjs";
import { renderDistros } from "../../web/distro-views.mjs";
import { dialogStory } from "./dialog-story.js";

export default { title: "Hestia/Distros" };

const organizer = { id: "fixture-organizer", name: "Morgan Fixture" };
const member = { id: "fixture-member", name: "Jules Fixture" };

function dateIn(days) {
  const date = new Date(localClock("UTC").date + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function fixture({ directory = false, calendar = false, guest = false, moved = false, empty = false } = {}) {
  const park = { id: "fixture-park", rule: "weekly", date: dateIn(2), time: "15:00", place: "Maple Park · East picnic shelter" };
  const center = { id: "fixture-center", rule: "weekly", date: dateIn(5), time: "18:00", place: "Cedar Community Center" };
  const plan = {
    title: "Maple Park Food Not Bombs", slug: "maple-park-food-not-bombs",
    key: 123456, zone: "UTC", slots: [park, center], moves: {}
  };
  const [meal] = nextMeals(plan, 1);
  const target = { meal: meal.id, slot: meal.slot };
  const water = {
    id: "fixture-water", type: "supplies", amount: 4, slots: [park.id, center.id],
    details: { name: "Drinking water", unit: "cases" }
  };
  const plates = {
    id: "fixture-plates", type: "supplies", amount: 60, ...target,
    details: { name: "Compostable plates", unit: "plates" }
  };
  const stew = {
    id: "fixture-stew", type: "food", quantity: 24, ...target, mine: true,
    details: { name: "Lentil & vegetable stew", unit: "servings", ingredients: "Lentils, celery, and carrots", other: "Celery" }
  };
  const waterOffer = {
    id: "fixture-water-offer", type: "supplies", quantity: 2, need: water.id, ...target, details: water.details
  };
  const schedule = moved ? moveMeal(plan, meal, { date: dateIn(3), time: "16:30", place: "Maple Park · North entrance" }) : plan;
  const entry = {
    id: "fixture-maple-park", creator: organizer.id, collaborators: [member.id], plan: schedule, public: schedule,
    needs: empty ? [] : [plates, water], contributions: [stew, waterOffer]
  };
  const monthly = {
    ...entry, id: "fixture-riverside", public: null, needs: [], contributions: [],
    plan: {
      ...plan, title: "Riverside Community Meal", slug: "riverside-community-meal",
      slots: [{ id: "fixture-riverside-slot", rule: "monthly", date: dateIn(7), time: "12:00", place: "Riverside Community Center" }]
    }
  };
  return {
    account: guest ? null : organizer, messagesUnlocked: !guest,
    route: { page: "distros", slug: directory ? "" : plan.slug, target: directory ? "" : calendar ? meal.date.slice(0, 7) : meal.id,
      calendar, circleId: "fixture-circle" },
    circle: {
      id: "fixture-circle", role: "organizer", timeZone: plan.zone,
      members: [organizer, member], plugins: [{ id: "distros", enabled: true }], distros: [entry, monthly]
    },
    distroPublic: guest ? {
      entry: {
        id: entry.id, public: schedule,
        needs: entry.needs.map(({ details, ...row }) => ({ ...row, public: details })),
        contributions: entry.contributions.map(({ details, mine, ...row }) => ({ ...row, public: details }))
      }
    } : null
  };
}

function page(options) {
  return () => {
    const main = document.createElement("main");
    main.className = options.guest ? "distro-public-shell" : "content";
    main.innerHTML = renderDistros(fixture(options));
    return main;
  };
}

function form(action, options, id) {
  return () => {
    let markup;
    const handlers = createDistroHandlers({
      state: fixture(options),
      showModal: html => { markup = html; },
      note: message => {
        const feedback = document.querySelector("dialog[open] .form-error");
        if (feedback) {
          feedback.hidden = false;
          feedback.textContent = message;
        }
      }
    });
    handlers.action[action]({ dataset: { id } });
    return dialogStory(markup, wrapper => {
      wrapper.addEventListener("change", event => updateDistroInputs(event.target));
      for (const name of ["focusin", "input"]) {
        wrapper.addEventListener(name, event => filterDistroAllergens(event.target));
      }
      wrapper.addEventListener("focusout", event => {
        const picker = event.target.closest("[data-allergens]");
        if (picker && !picker.contains(event.relatedTarget)) {
          filterDistroAllergens(picker.querySelector('[name="allergen-filter"]'), false);
        }
      });
      wrapper.addEventListener("click", event => {
        const button = event.target.closest('[data-action="distro-add-slot"], [data-action="distro-remove-slot"]');
        if (button) handlers.action[button.dataset.action](button);
      });
    })();
  };
}

export const Directory = { render: page({ directory: true }) };
export const Meal = { render: page({}) };
export const MovedMeal = { render: page({ moved: true }) };
export const MealWithoutNeeds = { render: page({ empty: true }) };
export const GuestMeal = { render: page({ guest: true }) };
export const Calendar = { render: page({ calendar: true }) };
export const NewDistro = { render: form("distro-new", { directory: true }) };
export const PostNeed = { render: form("distro-need", {}) };
export const GuestContribution = { render: form("distro-bring", { guest: true }) };
export const ClaimNeed = { render: form("distro-claim", { guest: true }, "fixture-water") };
