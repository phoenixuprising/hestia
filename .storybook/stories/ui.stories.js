import { cardGrid } from "../../web/views.mjs";
import { encryptionKeyForm, userSettings } from "../../web/dialogs.mjs";

import { dialogStory } from "./dialog-story.js";

export default { title: "Hestia/Interface" };

export const UserSettings = {
  render: dialogStory(userSettings("light"))
};

export const LockedEncryptionKey = {
  render: dialogStory(encryptionKeyForm(false))
};

export const AidBoardEmpty = {
  render: () => {
    const state = { circle: { records: [], members: [], plugins: [], timeZone: "UTC" } };
    const main = document.createElement("main");
    main.innerHTML = `<h1>Aid board</h1>${cardGrid(state, [], "No activities yet. Add an activity to coordinate help.")}`;
    return main;
  }
};
