import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export function repositoryUrl(value) {
  if (typeof value !== "string" || value.length > 200 || /\s/.test(value)) return null;
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,100}?)(?:\.git)?\/?$/i.exec(value);
  if (!match || [".", ".."].includes(match[2])) return null;
  return `https://github.com/${match[1]}/${match[2]}`;
}

export function validateRevision(revision, repository) {
  const url = repositoryUrl(repository);
  if (typeof revision !== "string" || revision.length !== 40 || !/^[a-f0-9]+$/i.test(revision) || /^0+$/.test(revision) || !url) return null;
  return { revision: revision.toLowerCase(), repository: url };
}

function git(cwd, args) {
  return execFileSync("git", ["--git-dir", path.join(cwd, ".git"), ...args], {
    cwd, encoding: "utf8", timeout: 5000, maxBuffer: 4096, stdio: ["ignore", "pipe", "ignore"]
  }).trim();
}

export function buildRevision({ cwd = process.cwd(), env = process.env } = {}) {
  if (Object.hasOwn(env, "HESTIA_BUILD_REVISION") || Object.hasOwn(env, "HESTIA_BUILD_REPOSITORY")) {
    return validateRevision(env.HESTIA_BUILD_REVISION, env.HESTIA_BUILD_REPOSITORY);
  }
  if (!existsSync(path.join(cwd, ".git"))) return null;
  try {
    return validateRevision(git(cwd, ["rev-parse", "--verify", "HEAD"]), git(cwd, ["remote", "get-url", "origin"]));
  } catch {
    return null;
  }
}

export function revisionTags(metadata) {
  const build = validateRevision(metadata?.revision, metadata?.repository);
  const tags = build ? [
    { tag: "meta", attrs: { name: "hestia-build-revision", content: build.revision }, injectTo: "head" },
    { tag: "meta", attrs: { name: "hestia-build-repository", content: build.repository }, injectTo: "head" }
  ] : [];
  tags.push({
    tag: "footer", attrs: { class: "build-version", "aria-label": "Build version" }, injectTo: "body",
    children: build ? [{
      tag: "a",
      attrs: {
        href: `${build.repository}/commit/${build.revision}`, target: "_blank", rel: "noopener noreferrer",
        title: `GitHub commit ${build.revision}`
      },
      children: `Version ${build.revision.slice(0, 7)}`
    }] : "Version unknown"
  });
  return tags;
}
