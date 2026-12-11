// A site's own code for Outboard's overlay: `outboard/mods/index.tsx`
// (or .ts, .jsx, .js) in the repository, built with esbuild into one ES
// module the overlay loads after its own. Built from the files on disk only —
// the site's checkout, in `astro dev`, a build or `outboard serve` —
// never from anything sent to Outboard: nothing Outboard commits may touch the
// folder (service.ts guards every commit), so what runs here is what the
// site's developers put in their repository.
//
// esbuild is an optional dependency: only a site with that folder needs it.
// `react` and `react/jsx-runtime` are the overlay's own (handed over on
// `globalThis.__outboard`), so the site's hooks run in Outboard's React;
// `@nocodesupplyco/outboard/mods` is this package's own copy, whatever the site resolves.

import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SITE_MODS_FILE = "mods.js";
const ENTRIES = ["index.tsx", "index.ts", "index.jsx", "index.js"];
const SHIM_NS = "outboard-shim";
const SHIMS: Record<string, string> = {
  react: "module.exports = globalThis.__outboard.React;",
  "react/jsx-runtime": "module.exports = globalThis.__outboard.jsxRuntime;",
  "react/jsx-dev-runtime": "module.exports = globalThis.__outboard.jsxRuntime;",
  "react-dom": "module.exports = globalThis.__outboard.ReactDOM;",
};
const INTERNAL_NS = "outboard-internal";
const INTERNAL = /^@nocodesupplyco\/outboard\/mods\/internal\/(.+)$/;

export interface SiteMods {
  bytes: Uint8Array;
  /** The start of its SHA-256, and `i` when it uses `@nocodesupplyco/outboard/mods/internal`:
   *  the overlay asks for `mods.js?v=<version>`. */
  version: string;
}

/** The folder's entry, or null when the site has none. */
export function siteModsEntry(dir: string): string | null {
  for (const name of ENTRIES) {
    const file = join(dir, name);
    if (existsSync(file)) return file;
  }
  return null;
}

/** The newest change under the folder, to build again only after one. */
function newest(dir: string): number {
  let at = 0;
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const p = join(d, name);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if (s.mtimeMs > at) at = s.mtimeMs;
    }
  };
  walk(dir);
  return at;
}

/** This package's `@nocodesupplyco/outboard/mods`, built (dist) or as source (tests). */
function publicUi(): string {
  const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
  for (const p of [here("../mods/index.js"), here("../mods/index.ts")]) if (existsSync(p)) return p;
  throw new Error("@nocodesupplyco/outboard/mods is missing from this install of Outboard.");
}

// Loaded by a name no bundler follows: a Next.js app bundles its route handlers, and
// esbuild's native binary can't be bundled. Outboard's own install first, then the site's.
async function esbuild(): Promise<typeof import("esbuild")> {
  const name = ["es", "build"].join("");
  for (const from of [import.meta.url, join(process.cwd(), "package.json")]) {
    try {
      const path = createRequire(from).resolve(name);
      return (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ pathToFileURL(path).href)) as typeof import("esbuild");
    } catch {
      // Not installed there.
    }
  }
  throw new Error("outboard/mods/ needs esbuild to build: add it to the site (npm i -D esbuild).");
}

/** Build the folder: null when the site has none. A build that fails throws, with esbuild's message. */
export async function buildSiteMods(dir: string): Promise<SiteMods | null> {
  const entry = siteModsEntry(dir);
  if (!entry) return null;
  const { build } = await esbuild();
  const ui = publicUi();
  let internal = false;
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2020",
    minify: true,
    jsx: "automatic",
    legalComments: "none",
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    // A theme's own files (themes): its fonts inlined, its icons and CSS as text.
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".svg": "text", ".css": "text" },
    plugins: [
      {
        name: "outboard-ui",
        setup(b) {
          b.onResolve({ filter: /^react(-dom)?(\/jsx-(dev-)?runtime)?$/ }, (a) => ({ path: a.path, namespace: SHIM_NS }));
          // An ejected piece's imports of Outboard's own modules: the overlay's instances.
          b.onResolve({ filter: INTERNAL }, (a) => ((internal = true), { path: INTERNAL.exec(a.path)![1]!, namespace: INTERNAL_NS }));
          b.onLoad({ filter: /.*/, namespace: INTERNAL_NS }, (a) => ({
            contents: `var m = globalThis.__outboard.internal && globalThis.__outboard.internal[${JSON.stringify(a.path)}];
if (!m) throw new Error(${JSON.stringify(`@nocodesupplyco/outboard/mods/internal/${a.path} is not in this version of Outboard: run outboard doctor.`)});
module.exports = m;`,
            loader: "js",
          }));
          b.onLoad({ filter: /.*/, namespace: SHIM_NS }, (a) => ({ contents: SHIMS[a.path] ?? "module.exports = {};", loader: "js" }));
          b.onResolve({ filter: /^@nocodesupplyco\/outboard\/mods$/ }, () => ({ path: ui }));
        },
      },
    ],
  });
  const bytes = out.outputFiles[0]!.contents;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  const version = Array.from(new Uint8Array(digest).subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
  return { bytes, version: internal ? `${version}i` : version };
}

/** A builder for a running server (dev, `serve`): built on first ask, again after a file in the folder changes. */
export function siteModsBuilder(dir: string): () => Promise<SiteMods | null> {
  let kept: { at: number; built: Promise<SiteMods | null> } | null = null;
  let warned = "";
  return async () => {
    if (!existsSync(dir) || !siteModsEntry(dir)) return null;
    const at = newest(dir);
    if (!kept || kept.at !== at) kept = { at, built: buildSiteMods(dir) };
    try {
      return await kept.built;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message !== warned) console.warn(`[outboard] outboard/mods/ didn't build: ${(warned = message)}`);
      return null;
    }
  };
}
