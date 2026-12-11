// The static files Outboard serves itself: the loader, the overlay bundle and
// the fonts. Found relative to this module whether it runs from dist/ (built)
// or src/ (tests), read once, and cached.

import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** A file beside this module — worked out when asked, not on load: in a
 *  bundle on a Worker there is no file URL to start from. */
const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/** Candidates for a dist file: beside dist/server, or from src/server. */
const DIST = (name: string) => () => [here(`../${name}`), here(`../../dist/${name}`)];
const ASSET = (name: string) => () => [here(`../../assets/${name}`)];

export const ASSETS: Record<string, { candidates: () => string[]; type: string; cache: string }> = {
  "loader.js": { candidates: DIST("loader.js"), type: "text/javascript; charset=utf-8", cache: "public, max-age=300" },
  "overlay.js": { candidates: DIST("overlay.js"), type: "text/javascript; charset=utf-8", cache: "public, max-age=300" },
  "capture.js": { candidates: DIST("capture.js"), type: "text/javascript; charset=utf-8", cache: "public, max-age=300" },
  "live.js": { candidates: DIST("live.js"), type: "text/javascript; charset=utf-8", cache: "public, max-age=300" },
  // Geist and Geist Mono (SIL OFL 1.1, latin subsets): assets/README.md.
  "fonts/Geist-latin.woff2": { candidates: ASSET("Geist-latin.woff2"), type: "font/woff2", cache: "public, max-age=31536000, immutable" },
  "fonts/GeistMono-latin.woff2": { candidates: ASSET("GeistMono-latin.woff2"), type: "font/woff2", cache: "public, max-age=31536000, immutable" },
  // The built-in themes' fonts (SIL OFL 1.1, latin subsets): assets/themes/OFL.txt. Each loads only with its theme.
  ...Object.fromEntries(
    ["SpaceGrotesk", "SpaceMono", "IBMPlexSans", "IBMPlexMono", "Inter", "JetBrainsMono", "DMSans", "DMMono"].map((f) => [`fonts/themes/${f}-latin.woff2`, { candidates: ASSET(`themes/${f}-latin.woff2`), type: "font/woff2", cache: "public, max-age=31536000, immutable" }]),
  ),
};

/** A chunk of the overlay: `overlay-<hash>.js`, named by its content. */
export const CHUNK = /^overlay-[A-Z0-9]{8}\.js$/;

/** How Outboard serves one of its own files, or null when `name` isn't one. A chunk is kept for good: a new build names it anew. */
export function outboardFile(name: string): { candidates: () => string[]; type: string; cache: string } | null {
  if (Object.hasOwn(ASSETS, name)) return ASSETS[name]!;
  if (CHUNK.test(name)) return { candidates: DIST(name), type: "text/javascript; charset=utf-8", cache: IMMUTABLE };
  return null;
}

/** The overlay's chunks as built, for a host that copies Outboard's files (Astro's build). */
export async function overlayChunks(): Promise<string[]> {
  for (const dir of [here("../"), here("../../dist/")]) {
    try {
      const names = await readdir(dir);
      if (names.includes("overlay.js")) return names.filter((n) => CHUNK.test(n)).sort();
    } catch {
      /* next, or no files here (a Worker) */
    }
  }
  return [];
}

const cache = new Map<string, Uint8Array | null>();

export async function readAsset(name: string): Promise<Uint8Array | null> {
  if (cache.has(name)) return cache.get(name) ?? null;
  const spec = outboardFile(name);
  if (!spec) return null;
  let candidates: string[];
  try {
    candidates = spec.candidates();
  } catch {
    // No files to read here (a Worker): the host serves them.
    cache.set(name, null);
    return null;
  }
  for (const path of candidates) {
    try {
      const bytes = new Uint8Array(await readFile(path));
      cache.set(name, bytes);
      return bytes;
    } catch {
      /* next */
    }
  }
  // Not cached: a build may produce it while the server runs.
  return null;
}

/** The loader with the base path baked in (the built file says `/outboard`),
 *  and the overlay's version, so the overlay it asks for is cached for good
 *  and a new build is a new address. The chunks overlay.js imports
 *  are named in it by the build. */
export function withBase(loader: Uint8Array, base: string, overlay?: string): Uint8Array {
  if (base === "/outboard" && !overlay) return loader;
  let text = new TextDecoder().decode(loader);
  if (base !== "/outboard") text = text.replaceAll('"/outboard"', JSON.stringify(base));
  if (overlay) text = text.replaceAll(VERSION_MARK, overlay);
  return new TextEncoder().encode(text);
}

/** What the built loader says where the overlay's version goes. */
export const VERSION_MARK = "OUTBOARD_OVERLAY_VERSION";

const versions = new WeakMap<Uint8Array, Promise<string>>();

/** A file's version: the start of its SHA-256, in hex. */
export function assetVersion(bytes: Uint8Array): Promise<string> {
  let v = versions.get(bytes);
  if (!v) {
    v = crypto.subtle.digest("SHA-256", bytes as BufferSource).then((d) => Array.from(new Uint8Array(d).subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(""));
    versions.set(bytes, v);
  }
  return v;
}

/** What the built loader says where a release's build says it is one. */
export const RELEASE_MARK = "OUTBOARD_RELEASE_BUILD";

/** The loader as served at `base`: its base path and the overlay's version
 *  baked in, and, built for a release's branch (`outboard/…`), that it is a
 *  release's preview: one that sends a signed-out visitor to sign in. */
export async function servedLoader(base: string, branch?: string | null): Promise<Uint8Array | null> {
  const loader = await readAsset("loader.js");
  if (!loader) return null;
  const overlay = await readAsset("overlay.js");
  const out = withBase(loader, base, overlay ? await assetVersion(overlay) : undefined);
  return branch?.startsWith("outboard/") ? new TextEncoder().encode(new TextDecoder().decode(out).replaceAll(RELEASE_MARK, "1")) : out;
}

/** Cached for good: the version asked for is the one served. */
export const IMMUTABLE = "public, max-age=31536000, immutable";
