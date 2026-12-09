import { cardGrid, renderSettingsContent } from "../../web/views.mjs";
import { palettes } from "../palette.js";

export default { title: "Hestia/Interface" };

export const UserSettings = {
  render: () => {
    const main = document.createElement("main");
    main.className = "content";
    main.innerHTML = renderSettingsContent({ preference: "light", palette: "playful", palettes }, { name: "Rowan Fixture", handle: "rowan" });
    return main;
  }
};

export const AidBoardEmpty = {
  render: () => {
    const state = { circle: { records: [], members: [], plugins: [], timeZone: "UTC" } };
    const main = document.createElement("main");
    main.innerHTML = `<h1>Aid board</h1>${cardGrid(state, [], "No activities yet. Add an activity to coordinate help.")}`;
    return main;
  }
};
