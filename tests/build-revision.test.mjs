import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildRevision, repositoryUrl, revisionTags, validateRevision } from "../build/revision.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const revision = "0123456789abcdef0123456789abcdef01234567";
const repository = "https://github.com/fixture-owner/hestia";
const metadata = { revision, repository };

async function archive(t) {
  await mkdir(path.join(root, "tmp"), { recursive: true });
  const dir = await mkdtemp(path.join(root, "tmp", "build-revision-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const source of ["web", "build", "vite.config.mjs", "package.json"]) {
    await cp(path.join(root, source), path.join(dir, source), { recursive: true });
  }
  return dir;
}

async function buildArchive(dir, mode, overrides = {}) {
  const env = { ...process.env };
  delete env.HESTIA_BUILD_REVISION;
  delete env.HESTIA_BUILD_REPOSITORY;
  await exec(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--mode", mode], {
    cwd: dir, env: { ...env, ...overrides }, timeout: 30000
  });
  return readFile(path.join(dir, mode === "demo" ? "dist" : "public", "index.html"), "utf8");
}

function assertUnknown(html) {
  assert.match(html, /<footer[^>]*aria-label="Build version"[^>]*>Version unknown<\/footer>/);
  assert.doesNotMatch(html, /hestia-build-revision|hestia-build-repository|\/commit\//);
}

test("accepts full revisions and canonicalizes GitHub repository origins", () => {
  assert.deepEqual(validateRevision(revision.toUpperCase(), repository + ".git"), metadata);
  assert.equal(repositoryUrl(repository + "/"), repository);
  assert.equal(repositoryUrl(repository + ".git/"), repository);
  assert.equal(repositoryUrl("git@github.com:fixture-owner/hestia.git"), repository);
  assert.equal(repositoryUrl("https://GITHUB.COM/fixture-owner/hestia"), repository);
  assert.equal(repositoryUrl("https://github.com/fixture-owner/hestia.docs"), repository + ".docs");
});

test("rejects missing, abbreviated, malformed, and injectable revisions", () => {
  for (const value of [undefined, null, 123, {}, "", "main", "abcdef0", revision.slice(1), revision + "a",
    "g".repeat(40), "0".repeat(40), revision + "\n", " " + revision, revision + '" onclick="alert(1)', "0".repeat(39) + "/"]) {
    assert.equal(validateRevision(value, repository), null, JSON.stringify(value));
  }
  assert.equal(validateRevision(revision, undefined), null);
});

test("rejects credentials, paths, spoofed hosts, unsafe schemes, and URL suffixes", () => {
  for (const value of [undefined, null, 123, {}, "", "/internal/build/hestia", "../hestia", "file:///internal/build/hestia",
    "javascript:alert(1)", "data:text/html,hello", "http://github.com/fixture-owner/hestia",
    "https://token@github.com/fixture-owner/hestia", "https://user:password@github.com/fixture-owner/hestia",
    "https://github.com@evil.example/fixture-owner/hestia", "https://github.com.evil.example/fixture-owner/hestia",
    "https://evil.example/fixture-owner/hestia", "https://github.com:8443/fixture-owner/hestia",
    repository + "?token=fixture", repository + "#fixture", repository + "/tree/main",
    repository + "\n", repository + "\t", repository + "\u0000", repository + "%22", repository + '"',
    "https://github.com/fixture-owner/..", "https://github.com/fixture-owner/.",
    "https://github.com/fixture-owner/%2e%2e", "https://github.com/fixture-owner/hestia\\evil",
    "git@evil.example:fixture-owner/hestia.git", "ssh://user:password@github.com/fixture-owner/hestia",
    "https://github.com/fixture-owner/" + "a".repeat(101)]) {
    assert.equal(repositoryUrl(value), null, JSON.stringify(value));
    assert.equal(validateRevision(revision, value), null, JSON.stringify(value));
  }
});

test("explicit build metadata is an atomic pair and never falls back to Git when invalid", () => {
  assert.deepEqual(buildRevision({ cwd: root, env: {
    HESTIA_BUILD_REVISION: revision, HESTIA_BUILD_REPOSITORY: repository + ".git"
  } }), metadata);
  for (const env of [
    { HESTIA_BUILD_REVISION: revision }, { HESTIA_BUILD_REPOSITORY: repository },
    { HESTIA_BUILD_REVISION: "", HESTIA_BUILD_REPOSITORY: "" },
    { HESTIA_BUILD_REVISION: "main", HESTIA_BUILD_REPOSITORY: repository },
    { HESTIA_BUILD_REVISION: revision, HESTIA_BUILD_REPOSITORY: "https://fixture-secret@github.com/fixture-owner/hestia" }
  ]) assert.equal(buildRevision({ cwd: root, env }), null);
});

test("archives do not borrow a parent checkout's revision", async t => {
  const dir = await archive(t);
  assert.equal(buildRevision({ cwd: dir, env: {} }), null);
});

test("unavailable Git, invalid worktree pointers, and empty Git directories fail closed", async t => {
  const dir = await archive(t);
  await writeFile(path.join(dir, ".git"), "gitdir: /synthetic/missing/worktree\n");
  assert.equal(buildRevision({ cwd: dir, env: {} }), null);
  await rm(path.join(dir, ".git"));
  await mkdir(path.join(dir, ".git"));
  assert.equal(buildRevision({ cwd: dir, env: {} }), null);
});

test("footer shows a short SHA with the exact full commit link and referrer protection", () => {
  const tags = revisionTags(metadata);
  assert.deepEqual(tags.slice(0, 2).map(tag => tag.attrs.content), [revision, repository]);
  const footer = tags.at(-1);
  assert.equal(footer.tag, "footer");
  const link = footer.children[0];
  assert.equal(link.children, "Version 0123456");
  assert.equal(link.attrs.href, repository + "/commit/" + revision);
  assert.equal(link.attrs.title, "GitHub commit " + revision);
  assert.equal(link.attrs.rel, "noopener noreferrer");
  assert.equal(link.attrs.target, "_blank");
  for (const value of [undefined, null, {}, { revision }, { ...metadata, repository: "javascript:alert(1)" }]) {
    assert.deepEqual(revisionTags(value), [{
      tag: "footer", attrs: { class: "build-version", "aria-label": "Build version" }, injectTo: "body",
      children: "Version unknown"
    }]);
  }
});

test("production and demo artifacts bake metadata without a Git directory or Git executable", { timeout: 60000 }, async t => {
  const dir = await archive(t);
  for (const mode of ["production", "demo"]) {
    const html = await buildArchive(dir, mode, {
      HESTIA_BUILD_REVISION: revision.toUpperCase(), HESTIA_BUILD_REPOSITORY: "git@github.com:fixture-owner/hestia.git",
      PATH: path.join(dir, "no-executables")
    });
    assert.match(html, new RegExp(`<meta name="hestia-build-revision" content="${revision}">`));
    assert.match(html, new RegExp(`<meta name="hestia-build-repository" content="${repository}">`));
    assert.match(html, new RegExp(`href="${repository}/commit/${revision}"`));
    assert.match(html, />Version 0123456<\/a>/);
    assert.doesNotMatch(html, /git@github|no-executables|build-revision-/);
  }
});

test("missing or invalid archive metadata produces only Version unknown, without leaking inputs", { timeout: 60000 }, async t => {
  const dir = await archive(t);
  for (const env of [{}, {
    HESTIA_BUILD_REVISION: revision, HESTIA_BUILD_REPOSITORY: "https://fixture-secret@github.com/fixture-owner/hestia"
  }, {
    HESTIA_BUILD_REVISION: "/internal/build/hestia", HESTIA_BUILD_REPOSITORY: repository
  }]) {
    const html = await buildArchive(dir, "production", env);
    assertUnknown(html);
    assert.doesNotMatch(html, /fixture-secret|\/internal\/build|fixture-owner|build-revision-/);
  }
});

test("changing build metadata changes the static artifact, not a runtime lookup", { timeout: 60000 }, async t => {
  const dir = await archive(t);
  const first = await buildArchive(dir, "production", {
    HESTIA_BUILD_REVISION: revision, HESTIA_BUILD_REPOSITORY: repository
  });
  const secondRevision = "abcdef0123456789abcdef0123456789abcdef01";
  const second = await buildArchive(dir, "production", {
    HESTIA_BUILD_REVISION: secondRevision, HESTIA_BUILD_REPOSITORY: repository
  });
  assert.match(first, new RegExp("/commit/" + revision));
  assert.match(second, new RegExp("/commit/" + secondRevision));
  assert.doesNotMatch(second, new RegExp(revision));
});
