// @nocodesupplyco/outboard/astro — the Astro integration: one on-demand route for
// everything under the base path, and the loader's script on every page.
//
//   // astro.config.mjs
//   import outboard from "@nocodesupplyco/outboard/astro";
//   export default defineConfig({ integrations: [outboard()] });
//
// The route is rendered on demand (prerender: false). In `astro dev` that
// needs nothing else; a production build needs an adapter (e.g. @astrojs/node,
// @astrojs/vercel), and ships the loader and the overlay as static files
// beside the site's own, so the host serves them, not the route.

import type { AstroIntegration } from "astro";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSETS, overlayChunks, readAsset, servedLoader } from "../server/assets.js";
import { resolveCorpusRoot } from "../server/content.js";
import { deployBranch, deployCommit, repoOfRemote } from "../server/hosted.js";
import { wellKnownPaths } from "../server/oauth.js";
import type { OutboardOptions } from "../server/index.js";
import { annotateAstro } from "./annotate.js";
import { buildSiteMods, siteModsBuilder, SITE_MODS_FILE } from "../server/site-mods.js";

export const VIRTUAL_OPTIONS = "virtual:outboard/options";
export const OPTIONS_KEY = Symbol.for("outboard.options");

/** The options that survive into a built server: plain data only. A store,
 *  mailer, tagger or capturer is used in `astro dev` (same process) only. */
const SERIALISABLE = ["repoRoot", "root", "basePath", "siteUrl", "defaultBranch", "deployBranch", "deployCommit", "githubRepo", "corpus"] as const;
export const VIRTUAL_CORPUS = "virtual:outboard/corpus";

/** The corpus's content files as this build read them: what a page
 *  rendered on request shows when the branch can't be read just then. */
function builtCorpus(root: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!root || !existsSync(root)) return out;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const rel = relative(root, abs).split("\\").join("/");
      if (statSync(abs).isDirectory()) {
        if (rel !== "assets" || existsSync(join(abs, "assets.json"))) walk(abs);
      } else if (/\.(json|md)$/.test(name)) out[rel] = readFileSync(abs, "utf8");
    }
  };
  walk(root);
  return out;
}

/** A path with forward slashes: Vite's ids have them on Windows, where Node's paths have backslashes. */
const norm = (p: string) => p.split("\\").join("/");

/** Dev source annotation. It answers `load` for the site's own .astro files with the
 *  annotated template, because a `transform` can't count on seeing the template: Astro's
 *  compiler is a `pre` transform registered ahead of an integration's plugins, so by then
 *  the code is compiled JavaScript and its lines aren't the file's. */
function sourceAnnotation(projectRoot: string) {
  const repoRoot = gitToplevel(projectRoot) ?? projectRoot;
  const project = norm(projectRoot).replace(/\/+$/, "");
  return {
    name: "outboard-source",
    enforce: "pre" as const,
    load(id: string) {
      // A component's own request only: `?astro&type=style` and the like are Astro's to answer.
      const file = norm(id);
      if (!file.endsWith(".astro") || file.includes("/node_modules/") || !file.startsWith(`${project}/`)) return undefined;
      let source: string;
      try {
        source = readFileSync(id, "utf8");
      } catch {
        return undefined;
      }
      return { code: annotateAstro(source, norm(relative(repoRoot, file))), map: null };
    },
  };
}

function gitToplevel(dir: string): string | null {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** The repository the site is in: git's top level, else (a host's build
 *  without git) the nearest folder up with `.git` or a pnpm workspace. */
function repoRootOf(dir: string): string | null {
  const top = gitToplevel(dir);
  if (top) return top;
  for (const marker of [".git", "pnpm-workspace.yaml"]) {
    for (let d = dir; ; d = dirname(d)) {
      if (existsSync(join(d, marker))) return d;
      if (dirname(d) === d) break;
    }
  }
  return null;
}

/** The loader, the overlay, its chunks and its fonts, emitted into the client build at
 *  the base path: a deployment's host serves them as static files. */
function staticAssets(basePath: string, siteMods: Uint8Array | null, branch: string | undefined) {
  return {
    name: "outboard-assets",
    async generateBundle(this: { environment?: { name: string }; emitFile(file: { type: "asset"; fileName: string; source: Uint8Array }): string; warn(message: string): void }) {
      if (this.environment && this.environment.name !== "client") return;
      for (const name of [...Object.keys(ASSETS), ...(await overlayChunks())]) {
        const bytes = name === "loader.js" ? await servedLoader(basePath, branch) : await readAsset(name);
        if (!bytes) {
          this.warn(`${name} is not built: build the @nocodesupplyco/outboard package before the site's build.`);
          continue;
        }
        this.emitFile({ type: "asset", fileName: `${basePath.slice(1)}/${name}`, source: bytes });
      }
      // The site's own code for the overlay, built from its repository when the build began.
      if (siteMods) this.emitFile({ type: "asset", fileName: `${basePath.slice(1)}/${SITE_MODS_FILE}`, source: siteMods });
    },
  };
}

/** The branch a site's live deployment is built from: a build of any other
 *  branch is a draft's preview. Unknown, every build is the live one. */
function liveBranch(options: OutboardOptions): string | undefined {
  return options.defaultBranch ?? (process.env.OUTBOARD_DEFAULT_BRANCH?.trim() || undefined);
}

export default function outboard(options: OutboardOptions = {}): AstroIntegration {
  const basePath = `/${(options.basePath ?? "/outboard").replace(/^\/+|\/+$/g, "")}`;
  return {
    name: "@nocodesupplyco/outboard",
    hooks: {
      "astro:config:setup": async ({ injectRoute, injectScript, updateConfig, addMiddleware, config, command, logger }) => {
        // A static build with no adapter cannot serve an on-demand route:
        // the site ships without Outboard (production), and staging runs
        // `astro dev` or adds an adapter. Never fail the site's build.
        if (command === "build" && !config.adapter) {
          logger.info("no adapter: this static build ships without Outboard");
          return;
        }
        const plain: Record<string, string | boolean> = {};
        for (const key of SERIALISABLE) {
          const value = options[key];
          if (typeof value === "string") plain[key] = value;
        }
        plain.basePath = basePath;
        // `astro dev` is a developer's machine: a local request may
        // get its sign-in link on the page. A build never is.
        plain.dev = options.dev ?? command === "dev";
        if (!plain.siteUrl && config.site) plain.siteUrl = config.site;
        // A preview build knows its branch only now.
        if (command === "build" && !plain.deployBranch) {
          const branch = deployBranch();
          if (branch) plain.deployBranch = branch;
        }
        // A Workers build names no repository, but it cloned one: a site made
        // from a deploy button finds its own. Used only where a token is set.
        if (command === "build" && !plain.githubRepo && !process.env.OUTBOARD_GITHUB_REPO && process.env.WORKERS_CI_BRANCH) {
          try {
            const repo = repoOfRemote(execFileSync("git", ["remote", "get-url", "origin"], { cwd: fileURLToPath(config.root), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
            if (repo) plain.githubRepo = repo;
          } catch {
            /* no git, or no remote: OUTBOARD_GITHUB_REPO says it */
          }
        }
        // And its commit, which the build answers for.
        if (command === "build" && !plain.deployCommit) {
          const commit = deployCommit();
          if (commit) plain.deployCommit = commit;
        }
        // A build runs somewhere else: its paths are the repository's, not this machine's.
        if (command === "build" && !options.repoRoot) {
          const repoRoot = repoRootOf(fileURLToPath(config.root));
          for (const key of ["corpus", "root"] as const) {
            const value = plain[key] as string | undefined;
            if (repoRoot && value && isAbsolute(value)) {
              const rel = relative(repoRoot, value).split("\\").join("/");
              if (!rel.startsWith("..")) plain[key] = rel || ".";
            }
          }
        }
        // A draft's preview renders its pages on request, from the
        // branch's corpus as it is now: a change of words shows on the next
        // load, with no build. The live deployment stays static.
        const live = liveBranch(options);
        const onRequest = command === "build" && options.drafts === "on-request" && !!plain.deployBranch && !!live && plain.deployBranch !== live;
        if (onRequest) {
          plain.drafts = "on-request";
          logger.info(`${plain.deployBranch} is a draft: its pages render on request from its corpus as it is now`);
        }
        let snapshot: Record<string, string> | null = null;
        // The site's own code for the overlay: outboard/mods/ in the checkout,
        // built again after each change in dev, once for a build (never failing it).
        const projectRoot = config.root ? fileURLToPath(config.root) : process.cwd();
        const repoRoot = options.repoRoot ?? repoRootOf(projectRoot) ?? projectRoot;
        const envRoot = process.env.OUTBOARD_ROOT;
        const outboardDir = options.root ? (isAbsolute(options.root) ? options.root : resolve(repoRoot, options.root)) : envRoot ? resolve(process.cwd(), envRoot) : join(repoRoot, "outboard");
        const modsDir = join(outboardDir, "mods");
        let siteMods: Uint8Array | null = null;
        if (command === "dev") options.siteMods ??= siteModsBuilder(modsDir);
        else {
          try {
            const built = await buildSiteMods(modsDir);
            if (built) {
              siteMods = built.bytes;
              plain.siteModsVersion = built.version;
              logger.info(`outboard/mods/ built (${built.bytes.length} B)`);
            }
          } catch (e) {
            logger.error(`outboard/mods/ didn't build, so this deployment ships without it: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        // Same-process dev: hand the full options (store, mailer…) to the endpoint.
        (globalThis as Record<symbol, unknown>)[OPTIONS_KEY] = { ...options, ...plain };

        updateConfig({
          ...(onRequest ? { output: "server" as const } : {}),
          vite: {
            plugins: [
              // Source annotation: dev only, the site's own .astro files.
              ...(command === "dev" && config.root ? [sourceAnnotation(fileURLToPath(config.root))] : []),
              ...(command === "build" ? [staticAssets(basePath, siteMods, plain.deployBranch as string | undefined)] : []),
              {
                name: "outboard-options",
                resolveId(id: string) {
                  return id === VIRTUAL_OPTIONS ? `\0${VIRTUAL_OPTIONS}` : undefined;
                },
                load(id: string) {
                  return id === `\0${VIRTUAL_OPTIONS}` ? `export default ${JSON.stringify(plain)};` : undefined;
                },
              },
              {
                name: "outboard-corpus",
                resolveId(id: string) {
                  return id === VIRTUAL_CORPUS ? `\0${VIRTUAL_CORPUS}` : undefined;
                },
                load(id: string) {
                  if (id !== `\0${VIRTUAL_CORPUS}`) return undefined;
                  snapshot ??= onRequest ? builtCorpus(resolveCorpusRoot(options.corpus, repoRootOf(fileURLToPath(config.root)))) : {};
                  return `export default ${JSON.stringify(snapshot)};`;
                },
              },
            ],
            ssr: { noExternal: ["@nocodesupplyco/outboard"] },
          },
        });

        injectRoute({
          pattern: `${basePath}/[...path]`,
          entrypoint: new URL("./endpoint.js", import.meta.url),
          prerender: false,
        });
        // OAuth discovery at the site's root: how Claude's and
        // ChatGPT's connectors find Outboard's sign-in.
        for (const pattern of wellKnownPaths(basePath)) injectRoute({ pattern, entrypoint: new URL("./endpoint.js", import.meta.url), prerender: false });

        // A release's preview is locked to the team: its pages rendered on request.
        if (command === "build" && typeof plain.deployBranch === "string" && plain.deployBranch.startsWith("outboard/")) addMiddleware({ entrypoint: new URL("./gate.js", import.meta.url), order: "pre" });
        if (onRequest) addMiddleware({ entrypoint: new URL("./drafts.js", import.meta.url), order: "pre" });

        // A few bytes inline that add the loader; the loader decides the rest.
        injectScript("head-inline", `(function(){var s=document.createElement("script");s.src=${JSON.stringify(`${basePath}/loader.js`)};s.defer=true;document.head.appendChild(s)})();`);
      },
      // Scheduled tasks under `astro dev`: the dev server is their
      // clock, once a minute, through Outboard's own tick route — so it works
      // whichever runtime the adapter runs the route in. A deployment ticks
      // from its host's cron (a Worker's `scheduled`, or the tick URL).
      "astro:server:start": ({ address }) => {
        const host = address.family === "IPv6" ? `[${address.address === "::" ? "::1" : address.address}]` : address.address === "0.0.0.0" ? "127.0.0.1" : address.address;
        const tickUrl = `http://${host}:${address.port}${basePath}/api/tasks/tick`;
        clearInterval(devClock);
        devClock = setInterval(() => void fetch(tickUrl, { method: "POST" }).catch(() => undefined), 60_000);
        devClock.unref?.();
      },
      "astro:server:done": () => clearInterval(devClock),
    },
  };
}

let devClock: ReturnType<typeof setInterval> | undefined;

export { outboard };
