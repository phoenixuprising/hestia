import { cpSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const output = new URL("dist/", root);
rmSync(output, { recursive: true, force: true });
cpSync(fileURLToPath(new URL("web/", root)), fileURLToPath(output), { recursive: true });
writeFileSync(new URL("config.mjs", output), "export const demo = true;\n");
