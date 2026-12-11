// @nocodesupplyco/outboard/next — Outboard in a Next.js app: the route
// handlers for everything under the base path, and the config wrapper that
// adds dev-only source annotation and keeps Outboard out of Next's server
// bundle.
//
//   // app/outboard/[[...path]]/route.ts
//   import { outboard } from "@nocodesupplyco/outboard/next";
//   export const { GET, HEAD, POST, PUT, PATCH, DELETE } = outboard();
//
//   // app/.well-known/[...path]/route.ts — OAuth discovery at the site's
//   // root, so Claude's and ChatGPT's connectors find sign-in
//   import { outboard } from "@nocodesupplyco/outboard/next";
//   export const { GET, OPTIONS } = outboard();
//
//   // next.config.mjs
//   import { withOutboard } from "@nocodesupplyco/outboard/next";
//   export default withOutboard({ /* your config */ });
//
//   // app/layout.tsx, inside <body>
//   <script src="/outboard/loader.js" defer />

import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Outboard, OutboardOptions, Person } from "../server/index.js";

type Handler = (request: Request) => Promise<Response>;

const INSTANCES = Symbol.for("outboard.next");

/** The checkout's `outboard/mods/`: from the repository root above the app. */
function siteModsDir(options: OutboardOptions): string {
  const root = options.root ?? process.env.OUTBOARD_ROOT ?? "outboard";
  if (isAbsolute(root)) return join(root, "mods");
  let repo = options.repoRoot ? resolve(options.repoRoot) : process.cwd();
  if (!options.repoRoot) for (let d = repo; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) {
      repo = d;
      break;
    }
    if (dirname(d) === d) break;
  }
  return join(repo, root, "mods");
}

/** One Outboard per server process and base path, kept across Next's reloads of the route in dev. */
function instance(options: OutboardOptions): Promise<Outboard> {
  const store = ((globalThis as Record<symbol, unknown>)[INSTANCES] ??= new Map<string, Promise<Outboard>>()) as Map<string, Promise<Outboard>>;
  const key = options.basePath ?? "/outboard";
  let outboard = store.get(key);
  if (!outboard) {
    // `next dev` is a developer's machine; a production server never is.
    // The site's own code for the overlay, built on first ask from the checkout and again after a change.
    const siteMods = options.siteMods ?? import("../server/site-mods.js").then(({ siteModsBuilder }) => siteModsBuilder(siteModsDir(options)));
    outboard = Promise.all([import("../server/index.js"), siteMods]).then(([{ createOutboard }, built]) =>
      createOutboard({ dev: process.env.NODE_ENV === "development", ...options, siteMods: built }),
    );
    store.set(key, outboard);
  }
  return outboard;
}

const LOOPBACK = /^(?:::ffff:)?127\.|^::1$/;

/** `next dev` writes `x-forwarded-*` onto every request itself, from the socket it
 *  answered: with those, no request would ever count as one from the developer's own
 *  machine, and nobody could sign in to a new site, where the link shows on
 *  the page. So in dev, when they say only what Next writes (one loopback client, the
 *  host the request already names) they are taken off. Behind a real proxy the client
 *  isn't loopback, or the proxy's other headers are there, and nothing changes. */
export function ownForwarding(request: Request, dev: boolean = process.env.NODE_ENV === "development"): Request {
  if (!dev) return request;
  const h = request.headers;
  const client = h.get("x-forwarded-for");
  if (client === null || !LOOPBACK.test(client.trim())) return request;
  if (["forwarded", "x-real-ip", "cf-connecting-ip"].some((name) => h.has(name))) return request;
  const host = h.get("x-forwarded-host");
  if (host !== null && host !== h.get("host")) return request;
  const headers = new Headers(h);
  for (const name of ["x-forwarded-for", "x-forwarded-host", "x-forwarded-port", "x-forwarded-proto"]) headers.delete(name);
  return new Request(request, { headers });
}

/** The route handlers for `app/<base>/[[...path]]/route.ts`. */
export function outboard(options: OutboardOptions = {}): Record<"GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS", Handler> {
  // On a host that stops work once a request is answered (Vercel), the agent keeps going.
  const handle: Handler = async (request) => {
    const outboard = await instance(options);
    const waitUntil = (await import("../server/index.js")).hostWaitUntil();
    return (await outboard.handle(ownForwarding(request), waitUntil ? { waitUntil } : {})) ?? new Response("Not found", { status: 404 });
  };
  return { GET: handle, HEAD: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle, OPTIONS: handle };
}

/** Who is signed in to Outboard on the request being rendered, for a site's own
 *  page or route to show or refuse by Outboard's sign-in and roles; null for anyone else.
 *  In a route handler, pass its request; in a server component, call it with none. */
export async function whoIs(request?: Request, options: OutboardOptions = {}): Promise<Person | null> {
  const outboard = await instance(options);
  if (request) return outboard.whoIs(request);
  const { headers } = await import("next/headers.js");
  return outboard.whoIs(new Request("http://localhost/", { headers: new Headers(Object.fromEntries((await headers()).entries())) }));
}

/** What one of the site's own Settings pages saved; undefined when nothing is. */
export async function siteSetting(id: string, options: OutboardOptions = {}): Promise<unknown> {
  return (await instance(options)).siteSetting(id);
}

/** Where to send someone to sign in to Outboard, and back to `next` after. */
export function signInPath(next = "/", options: OutboardOptions = {}): string {
  const base = `/${(options.basePath ?? "/outboard").replace(/^\/+|\/+$/g, "")}`.replace(/^\/$/, "");
  return `${base || "/"}?next=${encodeURIComponent(next.startsWith("/") && !next.startsWith("//") ? next : "/")}`;
}

type Rule = Record<string, unknown>;
interface NextConfigLike {
  turbopack?: { rules?: Record<string, Rule | Rule[]>; [key: string]: unknown };
  webpack?: (config: { module: { rules: unknown[] } }, context: { dev: boolean; [key: string]: unknown }) => unknown;
  serverExternalPackages?: string[];
  [key: string]: unknown;
}

/** The site's Next config with Outboard's dev-only source annotation (Turbopack
 *  and webpack alike, the site's own `.jsx`/`.tsx` files only) and Outboard
 *  kept out of the server bundle (it runs git and reads the repository). */
export function withOutboard<T extends NextConfigLike>(config: T = {} as T): T {
  const loader = fileURLToPath(new URL("./loader.js", import.meta.url));
  const rule: Rule = { condition: { all: [{ not: "foreign" }, "development"] }, loaders: [loader] };
  const rules: Record<string, Rule | Rule[]> = { ...(config.turbopack?.rules ?? {}) };
  for (const glob of ["*.tsx", "*.jsx"]) {
    const had = rules[glob];
    rules[glob] = had === undefined ? rule : [...(Array.isArray(had) ? had : [had]), rule];
  }
  const userWebpack = config.webpack;
  return {
    ...config,
    turbopack: { ...(config.turbopack ?? {}), rules },
    serverExternalPackages: [...new Set([...(config.serverExternalPackages ?? []), "@nocodesupplyco/outboard"])],
    webpack(webpackConfig: { module: { rules: unknown[] } }, context: { dev: boolean; [key: string]: unknown }) {
      const out = (userWebpack ? userWebpack(webpackConfig, context) : webpackConfig) as { module: { rules: unknown[] } };
      if (context.dev) out.module.rules.unshift({ test: /\.(jsx|tsx)$/, exclude: /node_modules/, enforce: "pre", use: [loader] });
      return out;
    },
  };
}
