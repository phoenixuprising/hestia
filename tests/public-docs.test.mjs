import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { preview } from "vite";
import { testDatabase } from "./support/database.mjs";
import { testServer, testFetch as get } from "./support/server.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const pages = ["index", "participants", "organizers", "operators", "ai"];

async function port() {
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  return port;
}

function checkVersion(html) {
  assert.equal((html.match(/class="build-version"/g) ?? []).length, 1);
  const revision = html.match(/name="hestia-build-revision" content="([^"]+)"/)?.[1];
  const repository = html.match(/name="hestia-build-repository" content="([^"]+)"/)?.[1];
  if (revision && repository) {
    assert.match(revision, /^[a-f0-9]{40}$/);
    assert.ok(html.includes(`href="${repository}/commit/${revision}"`));
    assert.ok(html.includes(`Version ${revision.slice(0, 7)}`));
  } else {
    assert.match(html, />Version unknown<\/footer>/);
    assert.equal(revision, undefined);
    assert.equal(repository, undefined);
  }
  return { revision, repository };
}

async function checkLinks(output) {
  const home = await readFile(path.join(root, output, "index.html"), "utf8");
  const docsRoot = output === "dist" ? "./docs/" : "/docs/";
  assert.ok(home.includes(`href="${docsRoot}index.html">Documentation</a>`));
  assert.ok(home.includes(`href="${docsRoot}ai.html">AI usage</a>`));
  checkVersion(home);
  for (const name of pages) {
    const html = await readFile(path.join(root, output, "docs", name + ".html"), "utf8");
    const metadata = checkVersion(html);
    assert.match(html, /<html lang="en">/);
    assert.match(html, /name="viewport" content="width=device-width, initial-scale=1"/);
    assert.match(html, /<main id="main" tabindex="-1">/);
    assert.match(html, /class="skip" href="#main"/);
    assert.match(html, /script-src 'none'/);
    assert.match(html, /connect-src 'none'/);
    assert.equal((html.match(/<h1>/g) ?? []).length, 1);
    assert.doesNotMatch(html, /<script|<form|Opening Hestia|data-form="auth"/);
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      const url = new URL(href, "https://fixture.example/docs/" + name + ".html");
      if (url.origin === "https://fixture.example") {
        const target = path.join(root, output, decodeURIComponent(url.pathname));
        await access(target);
        if (url.hash && !url.hash.startsWith("#/")) {
          const targetHtml = await readFile(target, "utf8");
          assert.ok(targetHtml.includes(`id="${url.hash.slice(1)}"`), `${name}: missing anchor ${href}`);
        }
      } else {
        assert.equal(url.protocol, "https:");
        assert.equal(url.hostname, "github.com");
        const source = url.pathname.match(/^\/phoenixuprising\/hestia\/blob\/main\/(.+)$/)?.[1];
        if (source) {
          const text = await readFile(path.join(root, source), "utf8");
          if (url.hash) {
            const headings = [...text.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => heading.toLowerCase()
              .replace(/[^a-z0-9 -]/g, "").replaceAll(" ", "-"));
            assert.ok(headings.includes(url.hash.slice(1)), `${name}: missing source heading ${href}`);
          }
        } else if (url.pathname.includes("/commit/")) {
          assert.equal(url.href, `${metadata.repository}/commit/${metadata.revision}`);
        } else assert.equal(url.pathname, "/phoenixuprising/hestia");
      }
    }
  }
}

async function checkStylesheet(response, html) {
  const style = html.match(/<link rel="stylesheet"[^>]*href="([^"]+)"/)?.[1];
  assert.ok(style);
  const css = await get(new URL(style, response.url));
  await css.text();
  assert.equal(css.status, 200, `Stylesheet resolved from ${response.url}`);
  assert.match(css.headers.get("content-type"), /text\/css/);
}

async function checkEntryNavigation(url, finalUrl) {
  const entry = await get(url);
  assert.equal(entry.status, 200, url);
  assert.equal(entry.url, finalUrl);
  const html = await entry.text();
  const aiHref = html.match(/href="([^"]+)"[^>]*>AI usage<\/a>/)?.[1];
  assert.ok(aiHref, "Documentation entry must link to AI usage");
  const aiUrl = new URL(aiHref, entry.url);
  const ai = await get(aiUrl);
  const aiHtml = await ai.text();
  assert.equal(ai.status, 200, `AI usage resolved from ${entry.url} to ${aiUrl}`);
  assert.match(aiHtml, /<h1>How Hestia uses AI<\/h1>/);
  await checkStylesheet(ai, aiHtml);
  await checkStylesheet(entry, html);
  const directory = new URL(".", entry.url).pathname;
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    const target = new URL(href, entry.url);
    if (target.origin !== new URL(entry.url).origin || !target.pathname.endsWith(".html")) continue;
    const response = await get(target);
    const body = await response.text();
    assert.equal(response.status, 200, `Navigation resolved from ${entry.url} to ${target}`);
    if (target.pathname.startsWith(directory)) assert.match(body, /Hestia documentation/);
    else assert.match(body, /Opening Hestia/);
    await checkStylesheet(response, body);
  }
}

async function checkDirectoryEntry(origin, prefix = "") {
  for (const query of ["", "?next=https%3A%2F%2Fexample.invalid%2F&value=a%2Fb&value=%25&blank=&literal=?"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await get(origin + prefix + "/docs" + query, { method, redirect: "manual" });
      assert.equal(response.status, 308);
      assert.equal(await response.text(), "");
      const target = new URL(response.headers.get("location"), response.url);
      assert.equal(target.origin, origin);
      assert.equal(target.pathname, prefix + "/docs/");
      assert.equal(target.search, query);
    }
    await checkEntryNavigation(origin + prefix + "/docs" + query, origin + prefix + "/docs/" + query);
    const head = await get(origin + prefix + "/docs" + query, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.url, origin + prefix + "/docs/" + query);
    assert.equal(await head.text(), "");
    assert.match(head.headers.get("content-type"), /text\/html/);
  }
  for (const route of ["/docs/", "/docs/index.html"]) {
    await checkEntryNavigation(origin + prefix + route, origin + prefix + route);
  }
  const post = await get(origin + prefix + "/docs", { method: "POST", redirect: "manual" });
  await post.text();
  assert.equal(post.status, 404);
  assert.equal(post.headers.get("location"), null);
}

async function demoPreview(t, base = "./") {
  const selectedPort = await port();
  const origin = "http://127.0.0.1:" + selectedPort;
  const server = await preview({ mode: "demo", base, preview: { host: "127.0.0.1", port: selectedPort, strictPort: true } });
  t.after(() => new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("Demo preview shutdown timed out.")), 3000);
    server.httpServer.closeAllConnections();
    server.httpServer.close(error => {
      clearTimeout(deadline);
      error ? reject(error) : resolve();
    });
  }));
  return origin;
}

test("production documentation has semantic public HTML and working relative/deeper links", async () => {
  await checkLinks("public");
  const css = await readFile(path.join(root, "web/docs/docs.css"), "utf8");
  assert.match(css, /max-width: 480px/);
  assert.match(css, /flex-wrap: wrap/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /:focus-visible/);
  const ai = await readFile(path.join(root, "public/docs/ai.html"), "utf8");
  assert.match(ai, /Current runtime behavior/);
  assert.match(ai, /bottom-right/);
  assert.match(ai, /semi-transparent, repeated diagonal/);
  assert.match(ai, /<strong>placeholder<\/strong>/);
  assert.match(ai, /does not depict actual community members|does not depict actual|It does not depict actual/);
  assert.doesNotMatch(ai, /are being brought|already been corrected|zero retention|never stored by|opt-in only/i);
});

test("Rails serves public documentation and canonical application URLs", { timeout: 30000 }, async t => {
  await mkdir(path.join(root, "tmp"), { recursive: true });
  const dir = await mkdtemp(path.join(root, "tmp", "public-docs-"));
  let server;
  t.after(async () => {
    try { await server?.stop(); } finally { await rm(dir, { recursive: true, force: true }); }
  });
  const database = await testDatabase(t, dir);
  const selectedPort = await port();
  const origin = "http://127.0.0.1:" + selectedPort;
  server = testServer({
    env: { ...database.env, PORT: String(selectedPort), BIND_HOST: "127.0.0.1", APP_ORIGIN: origin,
      BOOTSTRAP_TOKEN: "synthetic-public-docs-bootstrap-code" }
  });
  await server.start();
  await checkDirectoryEntry(origin);
  for (const route of ["/docs/", ...pages.map(name => "/docs/" + name + ".html")]) {
    const response = await get(origin + route, { redirect: "manual" });
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.equal(response.headers.get("set-cookie"), null);
    const html = await response.text();
    assert.match(html, /Hestia documentation/);
    assert.doesNotMatch(html, /Opening Hestia|data-form="auth"/);
  }
  for (const route of ["/docs/missing.html", "/docs/missing", "/docs/missing/", "/docs/ai.js", "/docs-other"]) {
    const response = await get(origin + route);
    assert.equal(response.status, 404, route);
    await response.text();
  }
  const circleId = "11568fb4-700d-40c3-aa75-42ff9fe5efaa";
  const entryId = "c211cb7f-860f-46a0-9d16-a3d62ff80bf4";
  const target = "36f5fbe0-2cb5-40bc-ac31-a13814e22251.16773";
  for (const [path, route] of [
    ["/public", { page: "public" }],
    [`/circles/${circleId}/activities/${entryId}`, { page: "activity", circleId, id: entryId }],
    [`/public/distros/${circleId}/${entryId}/meals/${target}`, { page: "public-distro", circleId, entryId, target }],
    [`/circles/${circleId}/distros/${entryId}/calendar/2027-04`, { page: "distros", circleId, entryId, calendar: true, target: "2027-04" }]
  ]) {
    const response = await get(origin + path, { redirect: "manual" });
    const html = await response.text();
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(JSON.parse(html.match(/data-route="([^"]+)"/)[1].replaceAll("&quot;", '"')), route);
    await checkStylesheet(response, html);
  }
  const missingRoute = await get(origin + `/circles/${circleId}/unknown-page`);
  assert.equal(missingRoute.status, 404);
  await missingRoute.text();
  const session = await get(origin + "/api/session").then(response => response.json());
  assert.equal(session.account, null);
  assert.equal(session.needsSetup, true);
});

test("standalone demo serves direct docs URLs, assets, and 404s without the app", { timeout: 30000 }, async t => {
  await exec(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--mode", "demo"], {
    cwd: root, timeout: 20000
  });
  await checkLinks("dist");
  const origin = await demoPreview(t);
  await checkDirectoryEntry(origin);
  for (const route of ["/docs/", ...pages.map(name => "/docs/" + name + ".html")]) {
    const response = await get(origin + route, { redirect: "manual" });
    assert.equal(response.status, 200, route);
    const html = await response.text();
    assert.match(html, /Hestia documentation/);
    assert.doesNotMatch(html, /Opening Hestia|<script/);
    const style = html.match(/<link rel="stylesheet"[^>]*href="([^"]+)"/)?.[1];
    assert.ok(style);
    const css = await get(new URL(style, origin + route));
    assert.equal(css.status, 200, style);
    assert.match(css.headers.get("content-type"), /text\/css/);
    await css.text();
  }
  for (const route of ["/docs/missing.html", "/docs/missing", "/docs/missing/", "/docs/ai.js", "/docs-other"]) {
    const response = await get(origin + route);
    assert.equal(response.status, 404, route);
    await response.text();
  }
});

test("standalone demo keeps documentation navigation inside a mounted prefix", { timeout: 30000 }, async t => {
  await exec(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--mode", "demo"], {
    cwd: root, timeout: 20000
  });
  const origin = await demoPreview(t, "/preview/");
  await checkDirectoryEntry(origin, "/preview");
  const response = await get(origin + "/preview/docs/missing");
  await response.text();
  assert.equal(response.status, 404);
});
