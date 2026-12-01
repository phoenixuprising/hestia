(() => {
  const key = "hestia-appearance-v1";
  const choices = ["light", "dark", "system"];
  let preference = "system";
  let media;
  try {
    const stored = window.localStorage.getItem(key);
    if (choices.includes(stored)) preference = stored;
  } catch {}
  try {
    media = window.matchMedia?.("(prefers-color-scheme: dark)");
  } catch {}

  const apply = () => {
    const theme = preference === "system" ? (media ? (media.matches ? "dark" : "light") : null) : preference;
    if (theme) document.documentElement.dataset.theme = theme;
    else document.documentElement.removeAttribute("data-theme");
    const color = document.querySelector('meta[name="theme-color"]');
    if (color) color.content = theme === "dark" ? "#222522" : "#eae7df";
  };
  apply();
  const changed = () => { if (preference === "system") apply(); };
  if (media?.addEventListener) media.addEventListener("change", changed);
  else media?.addListener?.(changed);

  window.hestiaAppearance = Object.freeze({
    get preference() { return preference; },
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
