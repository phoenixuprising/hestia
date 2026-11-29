import "../web/style.css";

export const initialGlobals = { theme: "light" };

export const globalTypes = {
  theme: {
    name: "Theme",
    description: "Preview palette only",
    toolbar: {
      icon: "paintbrush",
      items: [
        { value: "light", title: "Light" },
        { value: "dark", title: "Dark" }
      ],
      dynamicTitle: true
    }
  }
};

export const decorators = [
  (story, context) => {
    document.documentElement.dataset.theme = context.globals.theme;
    return story();
  }
];
