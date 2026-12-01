import "../web/style.css";
import "./palettes.css";
import { applyPreviewGlobals, palettes } from "./palette.js";

export const initialGlobals = { theme: "light", palette: "playful" };

export const globalTypes = {
  theme: {
    name: "Appearance",
    description: "Preview light or dark appearance",
    toolbar: {
      title: "Appearance",
      icon: "circlehollow",
      items: [
        { value: "light", title: "Light" },
        { value: "dark", title: "Dark" }
      ],
      dynamicTitle: true
    }
  },
  palette: {
    name: "Palette",
    description: "Preview palette only; does not change app preferences",
    toolbar: {
      title: "Palette",
      icon: "paintbrush",
      items: palettes.map(value => ({ value, title: value[0].toUpperCase() + value.slice(1) })),
      dynamicTitle: true
    }
  }
};

export const decorators = [
  (story, context) => {
    applyPreviewGlobals(document.documentElement, context.globals);
    return story();
  }
];
