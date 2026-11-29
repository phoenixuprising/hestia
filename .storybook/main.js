import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const configDir = dirname(fileURLToPath(import.meta.url));

export default {
  stories: ["./stories/**/*.stories.js"],
  framework: {
    name: "@storybook/html-vite",
    options: { builder: { viteConfigPath: resolve(configDir, "vite.config.js") } }
  },
  core: { disableTelemetry: true }
};
