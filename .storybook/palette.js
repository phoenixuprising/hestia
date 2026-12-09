export const palettes = Object.freeze(["playful", "earthy", "coastal", "orchard", "muted"]);

export function applyPreviewGlobals(root, globals = {}) {
  root.dataset.theme = globals.theme === "dark" ? "dark" : "light";
  root.dataset.palette = palettes.includes(globals.palette) ? globals.palette : "playful";
}
