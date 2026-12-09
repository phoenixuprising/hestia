import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { palettes } from "../.storybook/palette.js";

const source = new URL("../web/public/appearance.js", import.meta.url);

async function browser({ stored, paletteStored, dark = false, storageBlocked = false, mediaAvailable = true } = {}) {
  const values = new Map(stored === undefined ? [] : [["hestia-appearance-v1", stored]]);
  if (paletteStored !== undefined) values.set("hestia-palette-v1", paletteStored);
  const listeners = new Set();
  const root = { dataset: {}, removeAttribute(name) { delete this.dataset[name.slice(5)]; } };
  const media = { matches: dark, addEventListener(_name, callback) { listeners.add(callback); } };
  const window = { matchMedia: mediaAvailable ? () => media : undefined };
  Object.defineProperty(window, "localStorage", { get() {
    if (storageBlocked) throw new Error("Storage blocked");
    return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  } });
  vm.runInNewContext(await readFile(source, "utf8"), { window, document: { documentElement: root, querySelector: () => null } });
  return { appearance: window.hestiaAppearance, root, values, changeOS(dark) {
    media.matches = dark;
    for (const listener of listeners) listener({ matches: dark });
  } };
}

test("browser bootstrap and Storybook expose the same palette choices", async () => {
  const page = await browser();
  assert.deepEqual(Array.from(page.appearance.palettes), palettes);
});

test("appearance defaults to System and follows live OS changes before the app renders", async () => {
  const page = await browser({ dark: true });
  assert.equal(page.appearance.preference, "system");
  assert.equal(page.root.dataset.theme, "dark");
  assert.equal(page.appearance.palette, "playful");
  assert.equal(page.root.dataset.palette, "playful");
  page.changeOS(false);
  assert.equal(page.root.dataset.theme, "light");
});

test("explicit appearance persists across reloads and ignores OS changes until System is selected", async () => {
  const page = await browser({ dark: true });
  assert.equal(page.appearance.set("light"), true);
  assert.equal(page.root.dataset.theme, "light");
  page.changeOS(false);
  page.changeOS(true);
  assert.equal(page.root.dataset.theme, "light");
  const restored = await browser({ stored: page.values.get("hestia-appearance-v1"), dark: true });
  assert.equal(restored.appearance.preference, "light");
  assert.equal(restored.root.dataset.theme, "light");
  page.appearance.set("dark");
  assert.equal(page.root.dataset.theme, "dark");
  page.appearance.set("system");
  page.changeOS(false);
  assert.equal(page.root.dataset.theme, "light");
});

test("invalid or unavailable storage safely defaults to System without blocking a session-only choice", async () => {
  const invalid = await browser({ stored: "not-an-appearance", dark: true });
  assert.equal(invalid.appearance.preference, "system");
  assert.equal(invalid.root.dataset.theme, "dark");
  const blocked = await browser({ storageBlocked: true, dark: true });
  assert.equal(blocked.appearance.preference, "system");
  assert.equal(blocked.appearance.set("light"), false);
  assert.equal(blocked.root.dataset.theme, "light");
  blocked.changeOS(true);
  assert.equal(blocked.root.dataset.theme, "light");
});

test("palette is browser-local, independently validated and independent from appearance", async () => {
  const page = await browser({ dark: true });
  assert.equal(page.appearance.setPalette("coastal"), true);
  assert.equal(page.root.dataset.palette, "coastal");
  assert.equal(page.root.dataset.theme, "dark");
  assert.equal(page.values.get("hestia-appearance-v1"), undefined);
  const restored = await browser({ paletteStored: page.values.get("hestia-palette-v1"), dark: false });
  assert.equal(restored.appearance.palette, "coastal");
  assert.equal(restored.root.dataset.palette, "coastal");
  assert.equal(restored.root.dataset.theme, "light");
  const malformed = await browser({ paletteStored: "bad" });
  assert.equal(malformed.appearance.palette, "playful");
  assert.equal(malformed.appearance.setPalette("bad"), true);
  assert.equal(malformed.root.dataset.palette, "playful");
  const blocked = await browser({ storageBlocked: true });
  assert.equal(blocked.appearance.setPalette("orchard"), false);
  assert.equal(blocked.appearance.palette, "orchard");
});

test("missing matchMedia leaves System to CSS and still supports explicit overrides", async () => {
  const page = await browser({ mediaAvailable: false });
  assert.equal(page.appearance.preference, "system");
  assert.equal(page.root.dataset.theme, undefined);
  page.appearance.set("dark");
  assert.equal(page.root.dataset.theme, "dark");
  page.appearance.set("system");
  assert.equal(page.root.dataset.theme, undefined);
});
