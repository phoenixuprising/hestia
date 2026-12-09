import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));

test("production and demo emit a synchronous same-origin appearance bootstrap before styles and app execution", { timeout: 40000 }, async t => {
  await mkdir(path.join(root, "tmp"), { recursive: true });
  const dir = await mkdtemp(path.join(root, "tmp", "appearance-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const source of ["web", "build", "vite.config.mjs", "package.json"]) await cp(path.join(root, source), path.join(dir, source), { recursive: true });
  for (const mode of ["production", "demo"]) {
    await exec(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--mode", mode], { cwd: dir, timeout: 30000 });
    const output = path.join(dir, mode === "demo" ? "dist" : "public");
    const html = await readFile(path.join(output, "index.html"), "utf8");
    const bootstrap = html.match(/<script\s+src="([^"]*appearance\.js)"\s*><\/script>/);
    assert.ok(bootstrap, `${mode}: missing parser-blocking external bootstrap`);
    assert.ok(html.indexOf(bootstrap[0]) < html.indexOf('<link rel="stylesheet"'), `${mode}: stylesheet precedes bootstrap`);
    assert.ok(html.indexOf(bootstrap[0]) < html.indexOf('<script type="module"'), `${mode}: app precedes bootstrap`);
    assert.equal(await readFile(path.join(output, bootstrap[1]), "utf8"), await readFile(path.join(root, "web/public/appearance.js"), "utf8"));
    const assets = await readdir(path.join(output, "assets"));
    const css = (await Promise.all(assets.filter(file => file.endsWith(".css")).map(file => readFile(path.join(output, "assets", file), "utf8")))).join("\n");
    assert.match(css, /data-palette.{0,3}earthy/);
    assert.match(html, /script-src 'self'/);
    assert.doesNotMatch(html, /unsafe-inline|<script[^>]*>\s*[^<\s]/i);
    const docs = await readFile(path.join(output, "docs/index.html"), "utf8");
    assert.match(docs, /script-src 'none'/);
    assert.doesNotMatch(docs, /<script/i);
  }
});
