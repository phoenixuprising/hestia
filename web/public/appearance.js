(() => {
  const key = "hestia-appearance-v1";
  const choices = ["light", "dark", "system"];
  const palettes = Object.freeze(["playful", "earthy", "coastal", "orchard", "muted"]);
  const paletteKey = "hestia-palette-v1";
  let palette = "playful";
  let preference = "system";
  let media;
  try {
    const stored = window.localStorage.getItem(key);
    if (choices.includes(stored)) preference = stored;
  } catch {}
  try {
    const storedPalette = window.localStorage.getItem(paletteKey);
    if (palettes.includes(storedPalette)) palette = storedPalette;
  } catch {}
  try {
    media = window.matchMedia?.("(prefers-color-scheme: dark)");
  } catch {}

  const apply = () => {
    const theme = preference === "system" ? (media ? (media.matches ? "dark" : "light") : null) : preference;
    if (theme) document.documentElement.dataset.theme = theme;
    else document.documentElement.removeAttribute("data-theme");
    const color = document.querySelector('meta[name="theme-color"]');
    if (color) color.content = theme === "dark" ? "#151e19" : "#f7f8f3";
  };
  document.documentElement.dataset.palette = palette;
  apply();
  const changed = () => { if (preference === "system") apply(); };
  if (media?.addEventListener) media.addEventListener("change", changed);
  else media?.addListener?.(changed);

  window.hestiaAppearance = Object.freeze({
    get preference() { return preference; },
    get palette() { return palette; },
    palettes,
    setPalette(value) {
      palette = palettes.includes(value) ? value : "playful";
      document.documentElement.dataset.palette = palette;
      try {
        window.localStorage.setItem(paletteKey, palette);
        return true;
      } catch {
        return false;
      }
    },
    set(value) {
      preference = choices.includes(value) ? value : "system";
      apply();
      try {
        window.localStorage.setItem(key, preference);
        return true;
      } catch {
        return false;
      }
    }
  });
})();
