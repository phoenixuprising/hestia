import assert from "node:assert/strict";
import { test } from "node:test";
import * as stories from "../.storybook/stories/builtins.stories.js";
import distros, { Directory } from "../.storybook/stories/distros.stories.js";
import catalog from "../web/common/builtins.json" with { type: "json" };

test("every first-party utility has a Storybook story", () => {
  const names = Object.values(stories).filter(story => story.render).map(story => story.name);
  assert.equal(typeof Directory.render, "function");
  names.push(distros.title.split("/").at(-1));
  assert.deepEqual(names.sort(), catalog.map(plugin => plugin.name).sort());
});

test("the new utility stories render their activity and workflow content", t => {
  globalThis.document = {
    createElement(tagName) { return { tagName, innerHTML: "", addEventListener() {} }; }
  };
  t.after(() => { delete globalThis.document; });
  const expected = [
    [stories.MealTrains, "Meal train for the Rivera household", "Take this date"],
    [stories.Events, "Neighborhood seed swap", "RSVP"],
    [stories.Cooking, "Community kitchen · soup shift", "Join shift"],
    [stories.MealPlans, "Friday shared supper menu", "<dt>Menu</dt>"],
    [stories.Fundraising, "Replace the community pantry fridge", "Update pledge"],
    [stories.Rides, "Ride to the Saturday market", "Cancel my signup"],
    [stories.ItemSharing, "Borrowable folding tables", "Borrow item"]
  ];

  for (const [story, heading, workflowContent] of expected) {
    const element = story.render();
    assert.equal(element.tagName, "div");
    assert.ok(element.innerHTML.includes(`<h1>${heading}</h1>`), `${story.name}: missing heading`);
    assert.ok(element.innerHTML.includes(workflowContent), `${story.name}: missing ${workflowContent}`);
    assert.match(element.innerHTML, /<main\b/);
  }
});
