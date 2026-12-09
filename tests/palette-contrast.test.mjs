import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { palettes } from "../.storybook/palette.js";

const css = (await readFile(new URL("../web/style.css", import.meta.url), "utf8")).replace('@import "./palettes.css";', "");
const previewCss = await readFile(new URL("../web/palettes.css", import.meta.url), "utf8");
const tones = ["peach", "mint", "gold", "sage", "lavender", "blue"];

function declarations(source, selector) {
  const tokens = {};
  for (const rule of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!rule[1].split(",").some(value => value.trim() === selector)) continue;
    for (const [, name, value] of rule[2].matchAll(/--([\w-]+):\s*([^;]+);/g)) tokens[name] = value.trim();
  }
  return tokens;
}

function token(tokens, name, scheme) {
  const value = tokens[name];
  assert.ok(value, `missing --${name}`);
  const pair = value.match(/^light-dark\((#[0-9a-f]{3,6}),\s*(#[0-9a-f]{3,6})\)$/i);
  const hex = pair ? pair[scheme === "light" ? 1 : 2] : value;
  assert.match(hex, /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i);
  return hex.length === 4 ? "#" + [...hex.slice(1)].map(char => char + char).join("") : hex;
}

function contrast(foreground, background) {
  const luminance = hex => {
    const channels = [0, 2, 4].map(index => parseInt(hex.slice(1 + index, 3 + index), 16) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

for (const palette of palettes) {
  for (const scheme of ["light", "dark"]) {
    test(`${palette} ${scheme} palette maintains readable text and controls`, () => {
      const selector = `:root[data-palette="${palette}"]`;
      const tokens = { ...declarations(css, ":root"), ...declarations(previewCss, selector) };
      const check = (foreground, background, minimum = 4.5, source = tokens) => {
        const ratio = contrast(token(source, foreground, scheme), token(source, background, scheme));
        assert.ok(ratio >= minimum, `${palette} ${scheme} ${foreground}/${background}: ${ratio.toFixed(2)} < ${minimum}`);
      };
      for (const background of ["canvas", "paper", "white", "surface-soft", "surface-hover", "surface-active"]) {
        check("ink", background);
        check("muted", background);
      }
      for (const background of ["canvas", "paper", "white"]) {
        check("focus", background, 3);
        check("control-line", background, 3);
        check("green", background);
      }
      check("green-dark", "surface-active");
      check("on-accent", "green");
      check("on-accent", "green-dark");
      check("avatar-ink", "avatar-bg");
      check("toast-ink", "toast-bg");
      const needs = { ...tokens, ...declarations(css, ".distro-needs"), ...declarations(previewCss, `${selector} .distro-needs`) };
      const needsBackground = palette === "muted" ? "green-soft" : "tone-bg";
      for (const foreground of ["ink", "muted", "green"]) check(foreground, needsBackground, 4.5, needs);
      check("focus", needsBackground, 3, needs);
      const date = { ...tokens, ...declarations(css, ".distro-date"), ...declarations(previewCss, `${selector} .distro-date`) };
      if (palette !== "muted") {
        check("tone-text", "tone-bg", 4.5, date);
        for (const heading of [".distro-contributions .distro-contribution-food", ".distro-contributions .distro-contribution-supplies", ".distro-upcoming .text-link"]) {
          const scoped = { ...tokens, ...declarations(css, heading), ...declarations(previewCss, `${selector} ${heading}`) };
          check("tone-text", "canvas", 4.5, scoped);
        }
        const defaultHeading = { ...tokens, ...declarations(css, ".distro-contributions h3") };
        check("ink", "canvas", 4.5, defaultHeading);
      }
      if (palette === "muted") {
        const greenHeading = { ...tokens, ...declarations(css, ".distro-contributions .distro-contribution-food"), ...declarations(previewCss, `${selector} .distro-contributions .distro-contribution-food`) };
        check("green", "canvas", 4.5, greenHeading);
        const greenLink = { ...tokens, ...declarations(css, ".distro-upcoming .text-link"), ...declarations(previewCss, `${selector} .distro-upcoming .text-link`) };
        check("green", "canvas", 4.5, greenLink);
        check("green", "paper", 4.5, date);
      }
      check("ink", "white");
      check("green", "surface-hover");
      check("focus", "canvas", 3);
      for (const tone of tones) {
        const scoped = { ...tokens, ...declarations(css, `.tone-${tone}`), ...declarations(previewCss, `${selector} .tone-${tone}`) };
        check("tone-text", "tone-bg", 4.5, scoped);
        check("tone-text", "white", 4.5, scoped);
      }
    });
  }
}

test("palette alternatives change utility colors as well as the primary accent", () => {
  for (const palette of palettes.filter(value => value !== "playful")) {
    const selector = `:root[data-palette="${palette}"]`;
    assert.ok(declarations(previewCss, selector).green, `${palette} primary accent`);
    for (const tone of tones) {
      const overrides = declarations(previewCss, `${selector} .tone-${tone}`);
      for (const name of ["tone-bg", "tone-text", "tone-fill"]) assert.ok(overrides[name], `${palette} ${tone} ${name}`);
      assert.notEqual(overrides["tone-bg"], declarations(css, `.tone-${tone}`)["tone-bg"], `${palette} ${tone} changes from Playful`);
    }
  }
});
