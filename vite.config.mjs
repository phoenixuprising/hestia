import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { buildRevision, revisionTags } from "./build/revision.mjs";

function canonicalDocsDirectory(server) {
  const base = server.config.base === "./" ? "/" : server.config.base;
  const docsPath = base + "docs";
  server.middlewares.use((request, response, next) => {
    const url = request.url ?? "";
    if (!["GET", "HEAD"].includes(request.method) || (url !== docsPath && !url.startsWith(docsPath + "?"))) return next();
    response.writeHead(308, { Location: "docs/" + url.slice(docsPath.length), "Content-Length": "0", "Cache-Control": "no-cache" });
    response.end();
  });
}

export default defineConfig(({ mode }) => ({
  root: "web",
  appType: "mpa",
  input: ["index.html", "docs/index.html", "docs/participants.html", "docs/organizers.html", "docs/operators.html", "docs/ai.html"]
    .map(file => fileURLToPath(new URL("./web/" + file, import.meta.url))),
  plugins: [{
    name: "hestia-docs-directory",
    configureServer: canonicalDocsDirectory,
    configurePreviewServer: canonicalDocsDirectory
  }, {
    name: "hestia-build-revision",
    transformIndexHtml: () => revisionTags(buildRevision({ cwd: fileURLToPath(new URL(".", import.meta.url)) }))
  }, {
    name: "hestia-workspace-page-links",
    transformIndexHtml: (html, context) => mode !== "demo" && context.path === "/index.html" ?
      html.replaceAll('href="./docs/', 'href="/docs/') : html
  }],
  base: mode === "demo" ? "./" : "/",
  publicDir: "public",
  resolve: mode === "demo" ? {
    alias: {
      "./config.mjs": new URL("./web/demo-config.mjs", import.meta.url).pathname,
      "./request.mjs": new URL("./web/demo.mjs", import.meta.url).pathname
    }
  } : {},
  build: {
    outDir: mode === "demo" ? "../dist" : "../public",
    emptyOutDir: true,
    target: "esnext"
  }
}));
