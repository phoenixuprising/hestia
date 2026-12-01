import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { applyPreviewGlobals, palettes } from "../.storybook/palette.js";

const preview = await readFile(new URL("../.storybook/preview.js", import.meta.url), "utf8");

test("Storybook exposes five palette choices alongside the existing appearance global", () => {
  assert.deepEqual(palettes, ["playful", "earthy", "coastal", "orchard", "muted"]);
  assert.match(preview, /initialGlobals = \{ theme: "light", palette: "playful" \}/);
  assert.match(preview, /name: "Palette"/);
  assert.match(preview, /name: "Appearance"/);
  assert.match(preview, /items: palettes\.map/);
  assert.match(preview, /theme: \{/);
});

test("preview globals set valid choices on every render and safely fall back", () => {
  const root = { dataset: { theme: "dark", palette: "orchard" } };
  applyPreviewGlobals(root, { theme: "light", palette: "coastal" });
  assert.deepEqual(root.dataset, { theme: "light", palette: "coastal" });
  applyPreviewGlobals(root, { theme: "unsupported", palette: "unsupported" });
  assert.deepEqual(root.dataset, { theme: "light", palette: "playful" });
  applyPreviewGlobals(root, {});
  assert.deepEqual(root.dataset, { theme: "light", palette: "playful" });
});
