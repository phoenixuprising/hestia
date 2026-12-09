import { palettes } from "../palette.js";
import { cardGrid } from "../../web/views.mjs";
import { profileForm, userSettings } from "../../web/dialogs.mjs";

import { dialogStory } from "./dialog-story.js";

export default { title: "Hestia/Interface" };

export const UserSettings = {
  render: dialogStory(userSettings("light", "playful", palettes))
};

export const Profile = {
  render: dialogStory(profileForm({ name: "Rowan Fixture" }))
};

export const AidBoardEmpty = {
  render: () => {
    const state = { circle: { records: [], members: [], plugins: [], timeZone: "UTC" } };
    const main = document.createElement("main");
    main.innerHTML = `<h1>Aid board</h1>${cardGrid(state, [], "No activities yet. Add an activity to coordinate help.")}`;
    return main;
  }
};
