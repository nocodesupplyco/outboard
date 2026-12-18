// `outboard deploy cloudflare`: the hosting guide's steps, run. It writes the
// Worker's files, makes Outboard's secret and hands it straight to wrangler
// (it is never printed or written to disk), deploys, and names what is left
// for a person: a GitHub token, and a push. It drives the host's own command
// line, already signed in, so Outboard gains no dependency and holds no
// credential of the host's. Run again, it skips what is done.
//
// Every edit to the site's files is to a string and gives null when the file
// isn't in a shape it can change safely, so the command says what to add by
// hand instead of guessing. Every command it runs goes through `Run`, which
// a test replaces.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { gitToplevel } from "../server/store.js";

const PACKAGE = "@nocodesupplyco/outboard";
/** The major of Astro's Cloudflare adapter this setup is tested on. */
const ADAPTER = 14;
const GUIDE = "https://github.com/nocodesupplyco/outboard/blob/main/docs/outboard/deploy-cloudflare.md";

export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}
/** Runs a command in the site's folder. `input` is written to its stdin: how a secret reaches wrangler. */
export type Run = (command: string, args: string[], options?: { input?: string; env?: Record<string, string> }) => Promise<Ran>;

export function runIn(cwd: string, echo?: (text: string) => void): Run {
  return (command, args, options = {}) =>
    new Promise((done, fail) => {
      // stdin is opened only when there is something to hand over, so a command that reads nothing isn't written to.
      const child = spawn(command, args, { cwd, env: { ...process.env, ...options.env }, stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"], shell: process.platform === "win32" });
      let stdout = "";
      let stderr = "";
      child.stdout!.on("data", (d: Buffer) => {
        stdout += d;
        echo?.(d.toString());
      });
      child.stderr!.on("data", (d: Buffer) => {
        stderr += d;
        echo?.(d.toString());
      });
      child.on("error", fail);
      child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
      if (child.stdin) {
        // A command that exits before reading closes the pipe: its exit code says what happened.
        child.stdin.on("error", () => {});
        child.stdin.end(options.input);
      }
    });
}

// ------------------------------------------------------------ pure pieces

/** `owner/repo` from a GitHub remote's address, or null for any other host. */
export function githubRepo(remote: string): string | null {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?\s*$/.exec(remote.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** A Worker's name from a site's: lowercase letters, digits and dashes. */
export function workerName(site: string): string {
  return (
    site
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "site"
  );
}

/**
 * GitHub's new-token page, filled in: a fine-grained token for the repository's
 * owner with Contents and Pull requests set to write. GitHub's address can't
 * choose the repository, so the person picks the one under "Only select
 * repositories" and presses Generate.
 */
export function tokenLink(repo: string): string {
  const [owner, name] = repo.split("/") as [string, string];
  const q = new URLSearchParams({
    name: `Outboard: ${name}`.slice(0, 40),
    description: `Outboard on ${repo}: comments, releases and publishing. Under Repository access choose “Only select repositories” and pick ${name}.`,
    target_name: owner,
    expires_in: "366",
    contents: "write",
    pull_requests: "write",
  });
  return `https://github.com/settings/personal-access-tokens/new?${q}`;
}

export interface WorkerFiles {
  name: string;
  repo: string;
  branch: string;
  /** The agent's screenshots: the browser binding and its driver. */
  screenshots: boolean;
  /** Today, for `compatibility_date`. */
  date: string;
}

export function workerEntry(screenshots: boolean): string {
  return `// The Worker: your site, with Outboard answering /outboard. wrangler.jsonc's "main".
${screenshots ? `import puppeteer from "@cloudflare/puppeteer";\n` : ""}import { handle } from "@astrojs/cloudflare/handler";
import { outboard } from "${PACKAGE}/astro/instance";
import { withOutboard } from "${PACKAGE}/cloudflare";

export default withOutboard({ fetch: handle }, outboard${screenshots ? ", { browser: puppeteer }" : ""});
// The built-in agent's runs. It must be exported from this file.
export { OutboardAgent } from "${PACKAGE}/cloudflare/agent";
`;
}

export function wranglerConfig(o: WorkerFiles): string {
  return `{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "${o.name}",
  "main": "./src/worker.ts",
  "compatibility_date": "${o.date}",
  // nodejs_compat: Outboard reads its settings from process.env.
  // global_fetch_strictly_public: Outboard can read a release's preview.
  "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
  "workers_dev": true,
  "preview_urls": true,
  // Outboard's own requests reach the Worker; only the loader is a static file.
  "assets": { "binding": "ASSETS", "run_worker_first": ["/outboard/*", "!/outboard/loader.js"] },
  // An agent's turn can take a while. Needs the Workers Paid plan.
  "limits": { "cpu_ms": 300000 },
  "observability": { "enabled": true },
  // The built-in agent's runs.
  "workflows": [{ "name": "${o.name}-agent", "binding": "OUTBOARD_AGENT_WORKFLOW", "class_name": "OutboardAgent" }],
${o.screenshots ? `  // A browser for the agent's screenshots.\n  "browser": { "binding": "OUTBOARD_BROWSER" },\n` : ""}  // Wakes Outboard for scheduled tasks.
  "triggers": { "crons": ["*/15 * * * *"] },
  // Plain values. Secrets are set with \`wrangler secret put\`, never here.
  "vars": {
    "OUTBOARD_GITHUB_REPO": "${o.repo}",
    "OUTBOARD_DEFAULT_BRANCH": "${o.branch}"
  }
}
`;
}

export const PREVIEW_SCRIPT = `// Workers Builds' Preview command: a branch's build, uploaded as a version of
// the same Worker under an address Outboard can work out from the branch's name.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { previewAlias } from "${PACKAGE}/server";

const branch = process.env.WORKERS_CI_BRANCH;
if (!branch) throw new Error("WORKERS_CI_BRANCH is not set: run this from Workers Builds, or set it to the branch.");
const name = /"name"\\s*:\\s*"([^"]+)"/.exec(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"))?.[1];
if (!name) throw new Error("wrangler.jsonc has no name.");
// A DNS label is 63 characters: the alias, a dash, the Worker's name.
const alias = await previewAlias(branch, 63 - name.length - 1);
execFileSync("npx", ["wrangler", "versions", "upload", "--preview-alias", alias], { stdio: "inherit" });
`;

function withImport(source: string, line: string): string {
  const imports = [...source.matchAll(/^import\b[^;]*?(?:from\s*)?["'][^"']+["'];?[ \t]*$/gm)];
  const last = imports[imports.length - 1];
  if (!last) return `${line}\n${source}`;
  const end = last.index + last[0].length;
  return `${source.slice(0, end)}\n${line}${source.slice(end)}`;
}

/**
 * astro.config for a Worker: Cloudflare's adapter, and Outboard told which
 * branch is live so a build of any other is a release's preview, rendered on
 * request. The same text when it is all there, or null when the config has
 * another adapter or isn't in a shape this can change.
 */
export function astroForWorker(source: string, branch: string): string | null {
  let out = source;
  const call = /\boutboard\(\s*(\{)?/.exec(out);
  if (!call || !out.includes(`${PACKAGE}/astro`)) return null;
  if (!/\bdrafts\s*:/.test(out) || !/\bdefaultBranch\s*:/.test(out)) {
    const add = [...(/\bdefaultBranch\s*:/.test(out) ? [] : [`defaultBranch: ${JSON.stringify(branch)}`]), ...(/\bdrafts\s*:/.test(out) ? [] : [`drafts: "on-request"`])].join(", ");
    const at = call.index + call[0].length;
    if (call[1]) out = `${out.slice(0, at)} ${add},${out.slice(at)}`;
    else if (out[at] === ")") out = `${out.slice(0, at)}{ ${add} }${out.slice(at)}`;
    else return null;
  }
  if (!out.includes("@astrojs/cloudflare")) {
    if (/\badapter\s*:/.test(out)) return null;
    const config = /defineConfig\(\s*\{/.exec(out);
    if (!config) return null;
    const at = config.index + config[0].length;
    const lines = [...(/\boutput\s*:/.test(out) ? [] : [`output: "static",`]), "// Pages are prerendered in Node; Outboard keeps its own session in a cookie.", `adapter: cloudflare({ prerenderEnvironment: "node", imageService: "passthrough" }),`, ...(/\bsession\s*:/.test(out) ? [] : ["session: false,"])];
    out = `${out.slice(0, at)}\n${lines.map((l) => `  ${l}`).join("\n")}${out.slice(at)}`;
    out = withImport(out, `import cloudflare from "@astrojs/cloudflare";`);
  }
  return out;
}

/** wrangler.jsonc with a plain variable set, or null when it has no `vars` to put it in. */
export function withVar(source: string, key: string, value: string): string | null {
  const line = `"${key}": ${JSON.stringify(value)}`;
  const has = new RegExp(`"${key}"\\s*:\\s*"(?:[^"\\\\]|\\\\.)*"`).exec(source);
  if (has) return `${source.slice(0, has.index)}${line}${source.slice(has.index + has[0].length)}`;
  const vars = /"vars"\s*:\s*\{/.exec(source);
  if (!vars) return null;
  const at = vars.index + vars[0].length;
  const indent = /\n([ \t]*)"/.exec(source.slice(at))?.[1] ?? "    ";
  return `${source.slice(0, at)}\n${indent}${line},${source.slice(at)}`;
}

/** JSON with comments and trailing commas, read. Null when it still isn't JSON. */
export function readJsonc(source: string): Record<string, unknown> | null {
  let out = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === '"') {
      const start = i;
      for (i++; i < source.length && source[i] !== '"'; i++) if (source[i] === "\\") i++;
      out += source.slice(start, i + 1);
    } else if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && source[i + 1] === "*") {
      i = source.indexOf("*/", i + 2);
      if (i === -1) return null;
      i++;
    } else out += c;
  }
  // A comma before a closing bracket, outside any string.
  out = out.replace(/"(?:[^"\\]|\\.)*"|,(\s*[}\]])/g, (m, close: string | undefined) => close ?? m);
  try {
    const value = JSON.parse(out) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The Worker's address on workers.dev, from what `wrangler deploy` printed. */
export function workersDevUrl(output: string, name: string): string | null {
  const m = new RegExp(`https://${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.([a-z0-9-]+)\\.workers\\.dev`).exec(output);
  return m ? m[0] : null;
}

/** The Workers Builds settings Outboard needs, as the dashboard and the API name them. */
export interface BuildSettings {
  branch: string;
  rootDirectory: string;
  build: string;
  deploy: string;
  preview: string;
  /** Outboard's folder, from the repository's root: a comment doesn't rebuild the site. */
  exclude: string;
}
export function buildSettings(o: { branch: string; manager: string; rootDirectory: string; outboardDir: string }): BuildSettings {
  const install = o.manager === "npm" ? "npm ci" : `${o.manager} install --frozen-lockfile`;
  return { branch: o.branch, rootDirectory: o.rootDirectory, build: `${install} && npx astro build`, deploy: "npx wrangler deploy", preview: "node scripts/upload-preview.mjs", exclude: `${o.outboardDir}/*` };
}

/** The settings as words, for the dashboard. */
export function buildSettingsText(name: string, b: BuildSettings): string {
  return (
    `In Cloudflare's dashboard: Workers & Pages › ${name} › Settings › Builds › Connect (connect this Worker; importing the repository makes a second one).\n` +
    `  Production branch: ${b.branch}\n${b.rootDirectory ? `  Root directory: ${b.rootDirectory}\n` : ""}  Build command: ${b.build}\n  Deploy command: ${b.deploy}\n  Preview builds: on, with the command: ${b.preview}\n  Build watch paths, exclude: ${b.exclude}`
  );
}

// ---------------------------------------------------------------- the run

export interface DeployOptions {
  /** The site's folder: where its package.json is. */
  cwd: string;
  /** The Worker's name; default the site's, from outboard.json. */
  name?: string;
  /** The branch the live site is built from; default the remote's default. */
  branch?: string;
  screenshots?: boolean;
  /** The GitHub token, when the Worker has none yet. Never printed. */
  githubToken?: string;
  /** Asks for the token at a terminal, hidden, after showing where to make it. Absent when nobody can be asked. */
  askToken?: (link: string) => Promise<string>;
  /** Say what would be done, and do none of it. */
  dryRun?: boolean;
  run?: Run;
  log?: (line: string) => void;
  /** A sign-in link for the first admin, signed with `secret`. */
  link?: (secret: string, origin: string) => Promise<string | null>;
  now?: Date;
}

export interface DeployResult {
  url: string | null;
  /** Files written or changed, relative to the site's folder. */
  changed: string[];
  /** What is left for a person, in words. */
  todo: string[];
  /** The first admin's sign-in link, when this run made the Worker's secret. */
  signIn: string | null;
}

const read = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const LOCKS: [string, string][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
];
export function managerOf(dir: string): string {
  for (let at = dir; ; at = dirname(at)) {
    for (const [file, manager] of LOCKS) if (existsSync(join(at, file))) return manager;
    if (dirname(at) === at) return "npm";
  }
}

/** What the command found before changing anything: thrown as words when the site isn't ready. */
export async function surveySite(cwd: string, run: Run, options: { name?: string; branch?: string } = {}): Promise<{ repoRoot: string; outboardDir: string; repo: string; branch: string; name: string; manager: string; rootDirectory: string; astroConfig: string | null; deps: Record<string, string>; hasBuildScript: boolean }> {
  const manifest = read(join(cwd, "package.json"));
  if (manifest === null) throw new Error(`There is no package.json in ${cwd}. Run this in your site's folder.`);
  const pkg = JSON.parse(manifest) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
  const deps = { ...pkg.devDependencies, ...pkg.dependencies };
  if (!deps.astro) throw new Error(`deploy cloudflare sets up an Astro site, and this one has no astro in its package.json. For another kind of site, follow ${GUIDE}: the Worker entry takes any handler with a fetch.`);
  const repoRoot = await gitToplevel(cwd);
  if (!repoRoot) throw new Error("Outboard keeps everything in git. Run this inside your site's repository.");
  const outboardDir = [join(cwd, "outboard"), join(repoRoot, "outboard")].find((d) => existsSync(join(d, "outboard.json")));
  if (!outboardDir) throw new Error("Outboard isn't set up here yet. Run `npm create outboard` first, then this.");
  const remote = (await run("git", ["remote", "get-url", "origin"])).stdout;
  const repo = githubRepo(remote);
  if (!repo) throw new Error("A live Outboard keeps everything in the site's GitHub repository, and this checkout has no GitHub remote named origin. Create the repository, push, then run this again.");
  const astroConfig = ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.mts"].find((f) => existsSync(join(cwd, f))) ?? null;
  const existing = readJsonc(read(join(cwd, "wrangler.jsonc")) ?? "");
  // The live branch: what the site already says, before anything git can guess. A checkout
  // often has no origin/HEAD, and the branch checked out is as likely a release as the live one.
  const said = (existing?.vars as Record<string, unknown> | undefined)?.OUTBOARD_DEFAULT_BRANCH;
  const named = astroConfig ? /\bdefaultBranch\s*:\s*["']([^"']+)["']/.exec(read(join(cwd, astroConfig)) ?? "")?.[1] : undefined;
  let branch = options.branch ?? (typeof said === "string" && said ? said : named);
  if (!branch) {
    const head = await run("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    branch = (head.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : "") || (await run("git", ["branch", "--show-current"])).stdout.trim() || "main";
  }
  const site = (JSON.parse(readFileSync(join(outboardDir, "outboard.json"), "utf8")) as { site?: { name?: string } }).site?.name ?? "";
  const name = options.name ?? (typeof existing?.name === "string" ? existing.name : workerName(site || repo.split("/")[1]!));
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error(`Not a Worker's name: ${name}. Use lowercase letters, digits and dashes.`);
  return { repoRoot, outboardDir, repo, branch, name, manager: managerOf(cwd), rootDirectory: relative(repoRoot, cwd).split("\\").join("/"), astroConfig, deps, hasBuildScript: !!pkg.scripts?.build };
}

export async function deployCloudflare(options: DeployOptions): Promise<DeployResult> {
  const { cwd } = options;
  const log = options.log ?? (() => {});
  const run = options.run ?? runIn(cwd);
  const result: DeployResult = { url: null, changed: [], todo: [], signIn: null };
  const site = await surveySite(cwd, run, options);
  const screenshots = options.screenshots === true || "@cloudflare/puppeteer" in site.deps;
  const must = async (what: string, command: string, args: string[], extra?: { input?: string; env?: Record<string, string> }): Promise<Ran> => {
    const ran = await run(command, args, extra);
    if (ran.code !== 0) throw new Error(`${what} failed (${command} ${args.join(" ")}):\n${(ran.stderr || ran.stdout).trim().split("\n").slice(-12).join("\n")}`);
    return ran;
  };

  if (existsSync(join(cwd, "wrangler.toml")) || existsSync(join(cwd, "wrangler.json"))) throw new Error(`This site has its own wrangler.toml or wrangler.json, which this command doesn't edit. Add Outboard's settings to it by hand: ${GUIDE}`);

  // 1. What the site needs installed.
  //    The adapter's 14: from 15 it reads cloudflare.config.ts in place of wrangler.jsonc, which Outboard isn't tested on.
  const adapter = /\d+/.exec(site.deps["@astrojs/cloudflare"] ?? "")?.[0];
  if (adapter && Number(adapter) > ADAPTER) throw new Error(`This site has @astrojs/cloudflare ${adapter}, which no longer reads wrangler.jsonc. Outboard's Worker setup is tested on ${ADAPTER}: install @astrojs/cloudflare@${ADAPTER}, then run this again.`);
  const wanted = [[`@astrojs/cloudflare@${ADAPTER}`, false], ["wrangler", true], ...(screenshots ? [["@cloudflare/puppeteer", false]] : [])] as [string, boolean][];
  const missing = wanted.filter(([dep]) => !(dep.replace(/(.)@\d+$/, "$1") in site.deps));
  const add = site.manager === "npm" ? "install" : "add";
  log(`Worker “${site.name}” for ${site.repo}, live from ${site.branch}.`);
  if (options.dryRun) {
    for (const [dep, dev] of missing) log(`  would install ${dep}${dev ? " (dev)" : ""}`);
    for (const f of ["src/worker.ts", "wrangler.jsonc", "scripts/upload-preview.mjs"]) if (!existsSync(join(cwd, f))) log(`  would write ${f}`);
    const source = site.astroConfig ? readFileSync(join(cwd, site.astroConfig), "utf8") : null;
    const out = source === null ? null : astroForWorker(source, site.branch);
    if (source === null || out === null) log(`  would stop for you to set the Astro config up for a Worker by hand: ${GUIDE}`);
    else if (out !== source) log(`  would add ${[...(source.includes("@astrojs/cloudflare") ? [] : ["Cloudflare's adapter"]), ...(/\bdrafts\s*:/.test(source) && /\bdefaultBranch\s*:/.test(source) ? [] : ["Outboard's live branch and on-request releases"])].join(" and ")} to ${site.astroConfig}`);
    log("  would build and deploy with wrangler, then set what the Worker lacks: OUTBOARD_SECRET, its address in wrangler.jsonc (with one more deploy), the GitHub token");
    return result;
  }
  for (const dev of [false, true]) {
    const deps = missing.filter(([, d]) => d === dev).map(([dep]) => dep);
    if (deps.length) await must(`Installing ${deps.join(", ")}`, site.manager, [add, ...(dev ? ["-D"] : []), ...deps]);
  }

  // 2. Signed in to Cloudflare? Asked before anything is written.
  const who = await run("npx", ["wrangler", "whoami"]);
  if (who.code !== 0 || /not authenticated/i.test(who.stdout + who.stderr)) throw new Error("wrangler isn't signed in to Cloudflare. Run `npx wrangler login` (it opens a browser), or set CLOUDFLARE_API_TOKEN, then run this again.");

  // 3. The site's files. One that is there already is the site's own, and is kept.
  const create = (file: string, content: string): void => {
    if (existsSync(join(cwd, file))) return;
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), content);
    result.changed.push(file);
  };
  const date = (options.now ?? new Date()).toISOString().slice(0, 10);
  create("src/worker.ts", workerEntry(screenshots));
  create("wrangler.jsonc", wranglerConfig({ name: site.name, repo: site.repo, branch: site.branch, screenshots, date }));
  create("scripts/upload-preview.mjs", PREVIEW_SCRIPT);
  const byHand = `Set your Astro config up for a Worker by hand (step 1 of ${GUIDE}): Cloudflare's adapter, and outboard({ defaultBranch: "${site.branch}", drafts: "on-request" }).`;
  if (site.astroConfig) {
    const source = readFileSync(join(cwd, site.astroConfig), "utf8");
    const out = astroForWorker(source, site.branch);
    if (out === null) result.todo.push(byHand);
    else if (out !== source) {
      writeFileSync(join(cwd, site.astroConfig), out);
      result.changed.push(site.astroConfig);
    }
  } else result.todo.push(byHand);
  if (result.todo.length) return result;

  // 4. Build and deploy, so the Worker exists and says where it answers.
  const build = async (): Promise<void> => {
    const env = { OUTBOARD_DEPLOY_BRANCH: site.branch };
    if (site.hasBuildScript) await must("The site's build", site.manager, ["run", "build"], { env });
    else await must("The site's build", "npx", ["astro", "build"], { env });
  };
  log("Building the site…");
  await build();
  log("Deploying…");
  const first = await must("The deploy", "npx", ["wrangler", "deploy"]);
  let config = readFileSync(join(cwd, "wrangler.jsonc"), "utf8");
  const vars = (readJsonc(config)?.vars ?? {}) as Record<string, unknown>;
  const workersDev = workersDevUrl(first.stdout + first.stderr, site.name);
  const live = typeof vars.OUTBOARD_URL === "string" && vars.OUTBOARD_URL ? vars.OUTBOARD_URL.replace(/\/+$/, "") : workersDev;
  if (!live || !workersDev) {
    if (!workersDev) result.todo.push(`wrangler didn't print the Worker's workers.dev address, so OUTBOARD_URL and OUTBOARD_PREVIEW_URL aren't set. Add them to wrangler.jsonc's vars (step 3 of ${GUIDE}) and run this again.`);
    if (!live) return result;
  }
  result.url = live;

  // 5. Where it answers, in the Worker's variables and in outboard.json.
  const before = config;
  if (workersDev) {
    const sub = new URL(workersDev).host.slice(site.name.length + 1);
    for (const [key, value] of [["OUTBOARD_URL", live], ["OUTBOARD_PREVIEW_URL", `https://{branch}-${site.name}.${sub}`]] as const) {
      if (typeof vars[key] === "string" && vars[key]) continue;
      const out = withVar(config, key, value);
      if (out === null) result.todo.push(`Add "${key}": "${value}" to wrangler.jsonc's vars.`);
      else config = out;
    }
  }
  if (config !== before) {
    writeFileSync(join(cwd, "wrangler.jsonc"), config);
    if (!result.changed.includes("wrangler.jsonc")) result.changed.push("wrangler.jsonc");
  }
  const settingsFile = join(site.outboardDir, "outboard.json");
  const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as { site?: { url?: string } };
  const siteUrl = settings.site?.url ?? "";
  if (settings.site && (!siteUrl || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(siteUrl))) {
    settings.site.url = live;
    writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
    result.changed.push(relative(cwd, settingsFile).split("\\").join("/"));
  }

  // 6. Secrets, from here to wrangler's stdin. One the Worker already has is kept:
  //    a new OUTBOARD_SECRET would sign everyone out.
  const listed = await run("npx", ["wrangler", "secret", "list"]);
  const has = (name: string) => listed.code === 0 && new RegExp(`"name"\\s*:\\s*"${name}"`).test(listed.stdout);
  let secret: string | null = null;
  if (!has("OUTBOARD_SECRET")) {
    secret = randomBytes(32).toString("base64");
    await must("Setting OUTBOARD_SECRET", "npx", ["wrangler", "secret", "put", "OUTBOARD_SECRET"], { input: secret });
    log("Made OUTBOARD_SECRET and set it on the Worker.");
  }
  if (!has("OUTBOARD_GITHUB_TOKEN") && !has("OUTBOARD_GITHUB_APP_PRIVATE_KEY")) {
    const link = tokenLink(site.repo);
    const token = (options.githubToken ?? (options.askToken ? await options.askToken(link) : "")).trim();
    if (token) {
      await must("Setting OUTBOARD_GITHUB_TOKEN", "npx", ["wrangler", "secret", "put", "OUTBOARD_GITHUB_TOKEN"], { input: token });
      log("Set OUTBOARD_GITHUB_TOKEN on the Worker.");
    } else {
      result.todo.push(`Outboard needs a GitHub token for ${site.repo}. Make one here (choose “Only select repositories” and pick the repository, then Generate):\n  ${link}\nThen set it yourself, so it never passes through anyone else's hands:\n  npx wrangler secret put OUTBOARD_GITHUB_TOKEN`);
    }
  }

  // 7. Again, with its address built in.
  if (config !== before || result.changed.some((f) => f.endsWith("outboard.json"))) {
    log("Deploying again with the site's address…");
    await build();
    await must("The deploy", "npx", ["wrangler", "deploy"]);
  }

  if (secret && options.link) result.signIn = await options.link(secret, live);
  result.todo.push(`Commit and push ${result.changed.length ? "these files" : "the site"}, then run \`npx ${PACKAGE} deploy cloudflare --builds\`: it connects the Worker to GitHub, so each push builds the site and each release gets a preview.`);
  return result;
}

// ------------------------------------------------------- Workers Builds

export interface BuildsOptions {
  cwd: string;
  name?: string;
  branch?: string;
  /** The Cloudflare account, when the sign-in reaches more than one. */
  account?: string;
  run?: Run;
  fetch?: typeof fetch;
}

export type BuildsResult = { connected: true; settings: BuildSettings; name: string } | { connected: false; why: string; settings: BuildSettings; name: string };

/**
 * Connects the Worker to its repository through Cloudflare's Workers Builds
 * API, with the settings Outboard needs. It asks wrangler for the sign-in it
 * already holds and keeps it in memory for these calls only. Anything it
 * can't do it says, with the same settings for the dashboard.
 */
export async function connectBuilds(options: BuildsOptions): Promise<BuildsResult> {
  const run = options.run ?? runIn(options.cwd);
  const ask = options.fetch ?? fetch;
  const site = await surveySite(options.cwd, run, options);
  const settings = buildSettings({ branch: site.branch, manager: site.manager, rootDirectory: site.rootDirectory, outboardDir: relative(site.repoRoot, site.outboardDir).split("\\").join("/") });
  const no = (why: string): BuildsResult => ({ connected: false, why, settings, name: site.name });

  let token = process.env.CLOUDFLARE_API_TOKEN?.trim() ?? "";
  if (!token) {
    const got = await run("npx", ["wrangler", "auth", "token", "--json"]);
    try {
      token = (JSON.parse(got.stdout.slice(got.stdout.indexOf("{"))) as { token?: string }).token ?? "";
    } catch {
      token = "";
    }
  }
  if (!token) return no("wrangler gave no Cloudflare sign-in to use (run `npx wrangler login`, or update wrangler).");
  type Envelope<T> = { success?: boolean; result?: T; errors?: { message?: string }[] };
  const api = async <T>(path: string, init?: { method: string; body: unknown }): Promise<{ ok: boolean; result: T | undefined; error: string }> => {
    const res = await ask(`https://api.cloudflare.com/client/v4${path}`, { method: init?.method ?? "GET", headers: { Authorization: `Bearer ${token}`, ...(init ? { "Content-Type": "application/json" } : {}) }, ...(init ? { body: JSON.stringify(init.body) } : {}) });
    const body = (await res.json().catch(() => ({}))) as Envelope<T>;
    return { ok: res.ok && body.success !== false, result: body.result, error: body.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${res.status}` };
  };

  let account = options.account ?? process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
  if (!account) {
    const fromConfig = readJsonc(read(join(options.cwd, "wrangler.jsonc")) ?? "")?.account_id;
    if (typeof fromConfig === "string") account = fromConfig;
  }
  if (!account) {
    const accounts = await api<{ id: string; name: string }[]>("/accounts");
    if (!accounts.ok || !accounts.result?.length) return no(`Cloudflare didn't list an account for this sign-in (${accounts.error}).`);
    if (accounts.result.length > 1) return no(`This sign-in reaches ${accounts.result.length} Cloudflare accounts. Name one with --account <id>: ${accounts.result.map((a) => `${a.name} (${a.id})`).join(", ")}.`);
    account = accounts.result[0]!.id;
  }
  const scripts = await api<{ id: string; tag?: string }[]>(`/accounts/${account}/workers/scripts`);
  const tag = scripts.result?.find((s) => s.id === site.name)?.tag;
  if (!tag) return no(scripts.ok ? `There is no Worker named ${site.name} on this account yet. Run \`npx ${PACKAGE} deploy cloudflare\` first.` : `Cloudflare didn't list this account's Workers (${scripts.error}).`);

  // The repository as GitHub numbers it. A private one needs a sign-in: the gh command's, if it is there.
  type RepoIds = { id?: number; owner?: { id?: number; login?: string }; name?: string };
  let ids: RepoIds | null = null;
  const open = await ask(`https://api.github.com/repos/${site.repo}`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "outboard" } }).catch(() => null);
  if (open?.ok) ids = (await open.json()) as RepoIds;
  else {
    const gh = await run("gh", ["api", `repos/${site.repo}`]).catch(() => null);
    if (gh?.code === 0) ids = JSON.parse(gh.stdout) as RepoIds;
  }
  if (!ids?.id || !ids.owner?.id) return no(`GitHub didn't say which repository ${site.repo} is (it is private, and the gh command isn't signed in).`);

  const tokens = await api<{ build_token_uuid: string }[]>(`/accounts/${account}/builds/tokens`);
  const buildToken = tokens.result?.[0]?.build_token_uuid;
  if (!buildToken) return no(tokens.ok ? "This account has no Workers Builds token yet: Cloudflare makes one the first time a Worker is connected in the dashboard." : `Cloudflare refused the Workers Builds settings (${tokens.error}). wrangler's sign-in may not cover them: set CLOUDFLARE_API_TOKEN to a token of your own with Workers Builds Configuration: Edit.`);

  const common = { build_command: settings.build, build_token_uuid: buildToken, ...(settings.rootDirectory ? { root_directory: settings.rootDirectory } : {}), path_includes: ["*"], path_excludes: [settings.exclude], build_caching_enabled: true };
  const made = await api<unknown>(`/accounts/${account}/builds/workers`, {
    method: "POST",
    body: {
      script_tag: tag,
      git_repository: { provider_type: "github", provider_account_id: String(ids.owner.id), provider_account_name: ids.owner.login ?? site.repo.split("/")[0], repo_id: String(ids.id), repo_name: ids.name ?? site.repo.split("/")[1], branch: site.branch },
      production_settings: { ...common, deploy_command: settings.deploy },
      previews_enabled: true,
      previews_base_config: { ...common, deploy_command: settings.preview },
    },
  });
  if (!made.ok) return no(`Cloudflare didn't connect the Worker (${made.error}). If its GitHub app isn't installed on ${site.repo.split("/")[0]} yet, that is one click in the dashboard, once.`);
  return { connected: true, settings, name: site.name };
}

// ------------------------------------------------------------ the check

/** The command a host runs to decide whether to build: it exits 0 (skip the build) when every
 *  file a commit changed is one of Outboard's own, so a comment doesn't rebuild the site.
 *  The site's content inside Outboard's folder still builds. `from` and `to` are the two commits. */
export function skipBuildCommand(outboardDir: string, from: string, to: string, corpus: boolean): string {
  const dir = outboardDir.replace(/^\/+|\/+$/g, "");
  const keep = corpus ? ` | sed 's#^${dir}/content/#content: #'` : "";
  return `! git diff --name-only ${from} ${to}${keep} | grep -qv '^${dir}/'`;
}

/**
 * Does the host skip a build when only Outboard's own files changed? On the GitHub store a
 * comment outside a release is a commit to the live branch, and a host that builds on every
 * commit rebuilds the site for it. Read from the host's own settings file, where it has one:
 * Netlify's `ignore` and Vercel's `ignoreCommand`. Cloudflare keeps its watch paths in the
 * account (`deploy cloudflare --builds` sets them), so there is nothing here to read for it.
 */
export function checkBuildSkips(options: { cwd: string; repoRoot?: string; outboardDir?: string; corpus?: boolean }): Finding[] {
  const dirs = [...new Set([options.cwd, options.repoRoot ?? options.cwd])];
  const dir = options.outboardDir ?? "outboard";
  const findings: Finding[] = [];
  const first = (name: string) => dirs.map((d) => read(join(d, name))).find((t) => t !== null) ?? null;
  const why = "Without it, every comment outside a release rebuilds the live site.";
  const netlify = first("netlify.toml");
  if (netlify !== null) {
    const ok = /^\s*ignore\s*=/m.test(netlify);
    findings.push(ok ? { ok, what: "Netlify skips a build by its ignore command" } : { ok, what: "Netlify builds on every commit, a comment's included", fix: `${why} In netlify.toml under [build], add: ignore = "${skipBuildCommand(dir, "$CACHED_COMMIT_REF", "$COMMIT_REF", !!options.corpus)}"` });
  }
  const vercel = first("vercel.json");
  if (vercel !== null) {
    const ok = typeof readJsonc(vercel)?.ignoreCommand === "string";
    findings.push(ok ? { ok, what: "Vercel skips a build by its ignoreCommand" } : { ok, what: "Vercel builds on every commit, a comment's included", fix: `${why} In vercel.json, add: "ignoreCommand": ${JSON.stringify(skipBuildCommand(dir, "HEAD^", "HEAD", !!options.corpus))}` });
  }
  return findings;
}

export interface Finding {
  ok: boolean;
  what: string;
  /** What to do about it, when it isn't ok. */
  fix?: string;
}

/**
 * Is this site's hosting set up the way Outboard needs? Reads the Worker's
 * files, then asks the live site. Every finding that isn't ok says what to
 * do, so a person or an agent can fix one and ask again.
 */
export async function checkHosting(options: { cwd: string; url?: string; fetch?: typeof fetch }): Promise<Finding[]> {
  const { cwd } = options;
  const ask = options.fetch ?? fetch;
  const findings: Finding[] = [];
  const say = (ok: boolean, what: string, fix: string): void => void findings.push(ok ? { ok, what } : { ok, what, fix });
  const source = read(join(cwd, "wrangler.jsonc"));
  const config = source === null ? null : readJsonc(source);
  let url = options.url?.replace(/\/+$/, "");
  let branch: string | undefined;
  let release = "";
  if (source !== null) {
    if (!config) return [{ ok: false, what: "wrangler.jsonc can't be read", fix: "It isn't valid JSON (comments and trailing commas are fine)." }];
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const flags = list(config.compatibility_flags);
    const assets = (config.assets ?? {}) as Record<string, unknown>;
    const vars = (config.vars ?? {}) as Record<string, unknown>;
    const str = (key: string): string => (typeof vars[key] === "string" ? (vars[key] as string) : "");
    say(flags.includes("nodejs_compat"), "nodejs_compat is on", 'Add "nodejs_compat" to compatibility_flags: Outboard reads its settings from process.env.');
    say(flags.includes("global_fetch_strictly_public"), "global_fetch_strictly_public is on", 'Add "global_fetch_strictly_public" to compatibility_flags, or Outboard can\'t read a release\'s preview (error 1042).');
    say(assets.binding === "ASSETS", "the assets binding is ASSETS", 'Set "assets": { "binding": "ASSETS", ... }: Outboard reads the site\'s own pages through it.');
    say(list(assets.run_worker_first).includes("/outboard/*"), "/outboard reaches the Worker first", 'Set assets.run_worker_first to ["/outboard/*", "!/outboard/loader.js"].');
    const workflows = Array.isArray(config.workflows) ? (config.workflows as Record<string, unknown>[]) : [];
    if (workflows.length) {
      say(workflows.some((w) => w.binding === "OUTBOARD_AGENT_WORKFLOW" && w.class_name === "OutboardAgent"), "the agent's Workflow is bound", 'The workflows entry needs "binding": "OUTBOARD_AGENT_WORKFLOW" and "class_name": "OutboardAgent".');
      const main = typeof config.main === "string" ? read(join(cwd, config.main)) : null;
      say(!!main && /\bOutboardAgent\b/.test(main), "the Worker entry exports OutboardAgent", `Add \`export { OutboardAgent } from "${PACKAGE}/cloudflare/agent";\` to ${typeof config.main === "string" ? config.main : "the Worker entry"}.`);
    }
    const browser = config.browser as Record<string, unknown> | undefined;
    if (browser) say(browser.binding === "OUTBOARD_BROWSER", "the browser binding is OUTBOARD_BROWSER", 'Name the browser binding "OUTBOARD_BROWSER".');
    say(/^[^/\s]+\/[^/\s]+$/.test(str("OUTBOARD_GITHUB_REPO")), "OUTBOARD_GITHUB_REPO names the repository", 'Set vars.OUTBOARD_GITHUB_REPO to "owner/repo".');
    say(!!str("OUTBOARD_DEFAULT_BRANCH"), "OUTBOARD_DEFAULT_BRANCH is set", "Set vars.OUTBOARD_DEFAULT_BRANCH to the branch the live site is built from.");
    say(/^https:\/\//.test(str("OUTBOARD_URL")), "OUTBOARD_URL is the live site's address", `Set vars.OUTBOARD_URL to the live site's https address (\`npx ${PACKAGE} deploy cloudflare\` fills it in).`);
    say(/^https:\/\/[^/]*\{branch\}/.test(str("OUTBOARD_PREVIEW_URL")), "OUTBOARD_PREVIEW_URL says where a release's preview answers", "Set vars.OUTBOARD_PREVIEW_URL to https://{branch}-<worker>.<subdomain>.workers.dev.");
    release = str("OUTBOARD_RELEASE_URL");
    for (const key of Object.keys(vars)) if (/SECRET|TOKEN|PRIVATE_KEY|API_KEY/.test(key)) say(false, `${key} is in wrangler.jsonc`, `Take ${key} out of vars, where anyone with the repository reads it, and set it with \`npx wrangler secret put ${key}\`. If it was ever committed, make a new one.`);
    branch = str("OUTBOARD_DEFAULT_BRANCH") || undefined;
    const astro = ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.mts"].map((f) => read(join(cwd, f))).find((s) => s !== null);
    if (astro && branch) {
      const named = /\bdefaultBranch\s*:\s*["']([^"']+)["']/.exec(astro)?.[1];
      say(named === branch, "the Astro config names the same live branch", `outboard({ defaultBranch }) in the Astro config ${named ? `says “${named}”` : "is missing"}, and OUTBOARD_DEFAULT_BRANCH says “${branch}”. They must match.`);
      say(/\bdrafts\s*:\s*["']on-request["']/.test(astro), "releases render on request", 'Add drafts: "on-request" to outboard({ ... }) in the Astro config, so a preview can be kept to your team.');
    }
    // Releases on the site's own domain: the wildcard route belongs to the
    // router Worker, never to this one, whose static files answer first.
    const routes = [config.route, ...(Array.isArray(config.routes) ? config.routes : [])].map((r) => (typeof r === "string" ? r : typeof (r as { pattern?: unknown } | null)?.pattern === "string" ? (r as { pattern: string }).pattern : "")).filter(Boolean);
    const wild = routes.find((r) => r.startsWith("*"));
    if (wild) say(false, `the site's Worker has the wildcard route ${wild}`, `Take ${wild} out of wrangler.jsonc, and delete the route in Cloudflare's dashboard too (the domain › Workers Routes): a deploy doesn't remove a route that is gone from the file. The site's static files answer before the Worker, so the live site is served at every subdomain the route catches, a release's address included. The route belongs to the router Worker (wrangler.releases.jsonc; see “Releases on your own domain” in the Cloudflare guide).`);
    if (str("OUTBOARD_RELEASE_URL")) {
      say(/^https:\/\/[^/{}]*\{branch\}[^/{}]*\/?$/.test(str("OUTBOARD_RELEASE_URL")), "OUTBOARD_RELEASE_URL says where a release is opened", "Set vars.OUTBOARD_RELEASE_URL to https://{branch}.<your domain>, with no path.");
      const routerSource = read(join(cwd, "wrangler.releases.jsonc"));
      const router = routerSource === null ? null : readJsonc(routerSource);
      const services = Array.isArray(router?.services) ? (router!.services as Record<string, unknown>[]) : [];
      const routerRoutes = Array.isArray(router?.routes) ? (router!.routes as unknown[]) : [];
      say(!!router && !router.assets && routerRoutes.length > 0 && services.some((b) => b.binding === "OUTBOARD_SITE" && b.service === config.name), "the release router is set up", `OUTBOARD_RELEASE_URL needs the router Worker: wrangler.releases.jsonc with the route *.<your domain>/*, no assets, and "services": [{ "binding": "OUTBOARD_SITE", "service": "${typeof config.name === "string" ? config.name : "<this Worker's name>"}" }]. Deploy it with \`npx wrangler deploy -c wrangler.releases.jsonc\`.`);
    }
    say(existsSync(join(cwd, "scripts/upload-preview.mjs")), "the preview command's script is there", `scripts/upload-preview.mjs is missing: \`npx ${PACKAGE} deploy cloudflare\` writes it.`);
    url ??= str("OUTBOARD_URL").replace(/\/+$/, "") || undefined;
  }
  if (!url) {
    if (source === null) findings.push({ ok: false, what: "no hosting found to check", fix: `There is no wrangler.jsonc here. Pass --url <the live site> to check a site on another host, or run \`npx ${PACKAGE} deploy cloudflare\`.` });
    return findings;
  }

  // The live site.
  const get = async (path: string): Promise<{ status: number; text: string; type: string } | null> => {
    try {
      const res = await ask(`${url}${path}`, { redirect: "manual", headers: { "User-Agent": "outboard-doctor" } });
      return { status: res.status, text: await res.text(), type: res.headers.get("content-type") ?? "" };
    } catch {
      return null;
    }
  };
  const build = await get("/outboard/api/build");
  if (!build) {
    findings.push({ ok: false, what: `${url} doesn't answer`, fix: "Deploy the site, or check the address." });
    return findings;
  }
  type Served = { branch?: string | null; commit?: string | null };
  let served: Served | null = null;
  try {
    served = JSON.parse(build.text) as Served;
  } catch {
    served = null;
  }
  say(build.status === 200 && !!served, "Outboard answers on the live site", `GET ${url}/outboard/api/build gave ${build.status}, not Outboard's answer. The Worker isn't reached first for /outboard, or this deploy has no Outboard.`);
  if (served && branch) say(served.branch === branch, `the live site is built from ${branch}`, `The live site says it was built from “${served.branch ?? "no branch"}”. Deploy from ${branch}, or set OUTBOARD_DEPLOY_BRANCH=${branch} for a build from a terminal.`);
  const loader = await get("/outboard/loader.js");
  say(loader?.status === 200 && /javascript/.test(loader.type), "the loader is served", `GET ${url}/outboard/loader.js gave ${loader?.status ?? "no answer"}.`);
  const page = await get("/outboard");
  const words = page?.text ?? "";
  if (/OUTBOARD_GITHUB_TOKEN/.test(words)) say(false, "the Worker has no GitHub token", "Set it: `npx wrangler secret put OUTBOARD_GITHUB_TOKEN`.");
  else if (/OUTBOARD_SECRET/.test(words) && (page?.status ?? 0) >= 500) say(false, "the Worker has no OUTBOARD_SECRET, or a short one", "Set at least 32 random characters: `openssl rand -base64 32 | npx wrangler secret put OUTBOARD_SECRET`.");
  else say(!!page && page.status < 500, "the sign-in page opens", `GET ${url}/outboard gave ${page?.status ?? "no answer"}: ${words.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200)}`);
  // A release's address on the site's own domain: does a name there reach anything over https?
  //  No release is asked for by name, so whatever answers, answers; only no answer at all is a finding.
  if (release.includes("{branch}")) {
    const probe = release.replace("{branch}", "outboard-doctor").replace(/\/+$/, "");
    const reached = await ask(`${probe}/outboard/api/build`, { redirect: "manual", headers: { "User-Agent": "outboard-doctor" } }).then(
      () => true,
      () => false,
    );
    say(reached, "a release's address on your domain resolves", `${probe} doesn't answer. Add a proxied wildcard DNS record for ${new URL(probe).hostname.replace(/^[^.]+/, "*")} (AAAA, 100::), and check its certificate covers one level under the domain.`);
    // No release is named "doctor", so nothing should open there. A page
    // that does is the live site's own file: a wildcard route still on the
    // site's Worker, whose static files answer before its code.
    if (reached) {
      const opened = await ask(`${probe}/`, { redirect: "manual", headers: { "User-Agent": "outboard-doctor", Accept: "text/html" } }).then(
        (res) => res.status === 200,
        () => false,
      );
      say(!opened, "a release's address doesn't show the live site", `${probe}/ opens a page, though no such release exists: the route ${new URL(probe).hostname.replace(/^[^.]+/, "*")}/* is still on the site's Worker in Cloudflare. Taking a route out of wrangler.jsonc and deploying doesn't delete it. Delete it in the dashboard (the domain › Workers Routes) and deploy the router: \`npx wrangler deploy -c wrangler.releases.jsonc\`.`);
    }
  }
  return findings;
}
