import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const documents = ["index.html", "iframe.html"];
const manifest = {};
for (const document of documents) {
  const html = await readFile(`storybook-static/${document}`, "utf8");
  const hashes = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .filter(([, attributes]) => !/\bsrc\s*=/i.test(attributes))
    .map(([, , body]) => `sha256-${createHash("sha256").update(body).digest("base64")}`);
  if (hashes.length === 0) throw new Error(`No inline scripts found in ${document}`);
  manifest[`/storybook/${document}`] = {
    document_sha256: createHash("sha256").update(html).digest("hex"),
    scripts: [...new Set(hashes)].sort(),
  };
}
await writeFile("build/storybook-csp.json", `${JSON.stringify(manifest, null, 2)}\n`);
