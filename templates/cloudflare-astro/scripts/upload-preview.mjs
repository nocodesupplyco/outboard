// Workers Builds' Preview command: a branch's build, uploaded as a version of
// the same Worker under an address Outboard can work out from the branch's name.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { previewAlias } from "@nocodesupplyco/outboard/server";

const branch = process.env.WORKERS_CI_BRANCH;
if (!branch) throw new Error("WORKERS_CI_BRANCH is not set: run this from Workers Builds, or set it to the branch.");
const name = /"name"\s*:\s*"([^"]+)"/.exec(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"))?.[1];
if (!name) throw new Error("wrangler.jsonc has no name.");
// A DNS label is 63 characters: the alias, a dash, the Worker's name.
const alias = await previewAlias(branch, 63 - name.length - 1);
execFileSync("npx", ["wrangler", "versions", "upload", "--preview-alias", alias], { stdio: "inherit" });
