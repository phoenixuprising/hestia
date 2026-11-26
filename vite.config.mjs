import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { buildRevision, revisionTags } from "./build/revision.mjs";

export default defineConfig(({ mode }) => ({
  root: "web",
  plugins: [{
    name: "hestia-build-revision",
    transformIndexHtml: () => revisionTags(buildRevision({ cwd: fileURLToPath(new URL(".", import.meta.url)) }))
  }],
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
