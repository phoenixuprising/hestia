import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "web",
  base: "./",
  publicDir: false,
  resolve: mode === "demo" ? {
    alias: { "./config.mjs": new URL("./web/demo-config.mjs", import.meta.url).pathname }
  } : {},
  build: {
    outDir: mode === "demo" ? "../dist" : "../public",
    emptyOutDir: true,
    target: "esnext"
  }
}));
