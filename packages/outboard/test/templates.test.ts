// The deploy buttons' templates are made, never edited: this fails when a
// starter, the Worker files or the version moved and `templates/` didn't.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const built = existsSync(fileURLToPath(new URL("../dist/node/deploy.js", import.meta.url)));

describe("templates/", () => {
  it.skipIf(!built)("matches what scripts/make-templates.mjs makes", () => {
    const run = () => execFileSync("node", ["scripts/make-templates.mjs", "--check"], { cwd: root, encoding: "utf8", stdio: "pipe" });
    expect(run).not.toThrow();
  });
});
