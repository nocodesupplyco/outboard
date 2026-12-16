// @nocodesupplyco/outboard/cloudflare — what a Cloudflare Worker adds. A
// Worker's work stops 30 seconds after it answers, so each of the built-in
// agent's runs is a Workflow instance of its own, which has as long as it
// needs and starts at once beside the others (a queue held them to
// one at a time); and a Worker can't fetch its own address, so Outboard
// reads the site's own pages from its static assets.
//
//   // src/worker.ts — wrangler.jsonc's "main"
//   import astro from "@astrojs/cloudflare/entrypoints/server";
//   import { outboard } from "@nocodesupplyco/outboard/astro/instance";
//   import { withOutboard } from "@nocodesupplyco/outboard/cloudflare";
//   export default withOutboard(astro, outboard);
//   export { OutboardAgent } from "@nocodesupplyco/outboard/cloudflare/agent";
//
// with the agent's Workflow bound as OUTBOARD_AGENT_WORKFLOW (wrangler.jsonc's
// `"workflows": [{ "name": "outboard-agent", "binding": "OUTBOARD_AGENT_WORKFLOW",
// "class_name": "OutboardAgent" }]`) and the site's static assets as ASSETS.
//
// Outboard's own requests (`/outboard/*`) go straight to Outboard, not through the
// site's handler: a release's preview forwards them to the live Outboard, and
// the live one answers them on the preview's behalf — which a
// framework's own origin check would refuse. Its static files (the overlay,
// its fonts) the live deployment serves from its assets; a preview forwards
// even those, so it never shows an Outboard older than the live one. With
// wrangler.jsonc's `"run_worker_first": ["/outboard/*", "!/outboard/loader.js"]`
// they reach the Worker at all; the loader stays a static file.
//
// Screenshots: a Worker has no Chromium of its own, but Cloudflare's
// Browser Rendering lends one. Bind it as OUTBOARD_BROWSER (wrangler.jsonc's
// `"browser": { "binding": "OUTBOARD_BROWSER" }`) and hand the Worker the
// driver, which the site installs — Outboard carries no browser dependency:
//
//   import puppeteer from "@cloudflare/puppeteer";
//   export default withOutboard(astro, outboard, { browser: puppeteer });
//
// Single sign-on: with OUTBOARD_ACCESS_TEAM_DOMAIN and OUTBOARD_ACCESS_AUD
// set, someone Cloudflare Access let through `/outboard/sso` is signed in
// as the person in users.json with their email (`./access.ts`). A provider
// of your own goes in the options: `{ identity: (request) => email | null }`.

import { assetVersion, CHUNK, outboardFile, IMMUTABLE } from "../server/assets.js";
import { CaptureUnavailable, clamp, inspectScript, pageUrl, runScript, type Capturer, type ColorScheme, type Inspection } from "../server/capture.js";
import { relay } from "../server/forward.js";
import type { Outboard, OutboardOptions } from "../server/index.js";
import { RELEASE_ORIGIN, releaseAddresses } from "../server/preview.js";
import { cloudflareAccess } from "./access.js";

export { cloudflareAccess, type CloudflareAccessOptions } from "./access.js";

interface Fetcher {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}
/** The part of a Workflow binding Outboard uses. */
interface Workflow {
  create(options?: { id?: string; params?: unknown }): Promise<unknown>;
}
interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

/** The bindings Outboard looks for. */
export interface OutboardEnv {
  ASSETS?: Fetcher;
  /** The agent's runs: a Workflow whose class is `OutboardAgent`. */
  OUTBOARD_AGENT_WORKFLOW?: Workflow;
  /** Browser Rendering, for the agent's screenshots. */
  OUTBOARD_BROWSER?: unknown;
  /** Single sign-on with Cloudflare Access: the Zero Trust team's domain… */
  OUTBOARD_ACCESS_TEAM_DOMAIN?: string;
  /** …and the Access application's AUD tag. Both set, it is on. */
  OUTBOARD_ACCESS_AUD?: string;
  /** The provider's name on the sign-in button: `Google` reads "Continue with Google". */
  OUTBOARD_ACCESS_LABEL?: string;
}

/** The part of `@cloudflare/puppeteer` Outboard drives. */
export interface BrowserDriver {
  launch(binding: never): Promise<{
    newPage(): Promise<{
      setViewport(v: { width: number; height: number }): Promise<unknown>;
      emulateMediaFeatures?(features: { name: string; value: string }[]): Promise<unknown>;
      setCookie?(...cookies: { name: string; value: string; url: string }[]): Promise<unknown>;
      goto(url: string, opts: { waitUntil: "load"; timeout: number }): Promise<unknown>;
      evaluate<A, R>(fn: (arg: A) => R, arg: A): Promise<R>;
      evaluate(expression: string): Promise<unknown>;
      screenshot(opts: { type: "png" }): Promise<Uint8Array | string>;
      $(selector: string): Promise<{ screenshot(opts: { type: "png" }): Promise<Uint8Array | string> } | null>;
    }>;
    close(): Promise<unknown>;
  }>;
}

export interface WorkerOptions {
  /** The Browser Rendering driver (`@cloudflare/puppeteer`), for screenshots. */
  browser?: BrowserDriver;
  /** Single sign-on from a provider of your own: who a request is, as
   *  `createOutboard`'s `identity`. It wins over Cloudflare Access set up
   *  from the environment. */
  identity?: Identity;
}

type Identity = NonNullable<OutboardOptions["identity"]>;

interface Seen {
  env: OutboardEnv;
  /** This Worker's own origin, from the last request it answered. */
  origin: string | null;
  browser?: BrowserDriver;
  identity?: Identity;
}

const KEY = Symbol.for("outboard.cloudflare");
const seen = (): Seen | undefined => (globalThis as Record<symbol, Seen | undefined>)[KEY];

function remember(env: unknown, origin?: string, options: WorkerOptions = {}): void {
  const now = seen();
  (globalThis as Record<symbol, Seen>)[KEY] = { env: (env ?? {}) as OutboardEnv, origin: origin ?? now?.origin ?? null, ...(options.browser ? { browser: options.browser } : {}), ...(options.identity ? { identity: options.identity } : {}) };
}

/** A setting from the Worker's bindings, else its process environment. */
function setting(name: "OUTBOARD_ACCESS_TEAM_DOMAIN" | "OUTBOARD_ACCESS_AUD" | "OUTBOARD_ACCESS_LABEL"): string {
  const bound = seen()?.env[name];
  const value = typeof bound === "string" ? bound : typeof process !== "undefined" ? process.env?.[name] : undefined;
  return (value ?? "").trim();
}

/** Cloudflare Access as the environment sets it up, one verifier (and its
 *  keys) for as long as the two settings stay the same. */
let access: { key: string; identity: Identity } | null = null;
function accessIdentity(): Identity | null {
  const teamDomain = setting("OUTBOARD_ACCESS_TEAM_DOMAIN");
  const aud = setting("OUTBOARD_ACCESS_AUD");
  if (!teamDomain || !aud) return null;
  const key = `${teamDomain} ${aud}`;
  if (access?.key !== key) access = { key, identity: cloudflareAccess({ teamDomain, aud }) };
  return access.identity;
}

type DriverPage = Awaited<ReturnType<Awaited<ReturnType<BrowserDriver["launch"]>>["newPage"]>>;

/** A Browser Rendering page at the request's size, loaded; closed after `use`. */
async function withPage<T>(req: { url: string; width?: number; height?: number; script?: string; colorScheme?: ColorScheme; cookies?: { name: string; value: string }[] }, use: (page: DriverPage) => Promise<T>): Promise<T> {
  const { env, browser: driver } = seen() ?? { env: {} as OutboardEnv };
  if (!driver || !env.OUTBOARD_BROWSER) throw new CaptureUnavailable("Screenshots on a Worker need Browser Rendering: bind it as OUTBOARD_BROWSER and pass @cloudflare/puppeteer to withOutboard.");
  const url = pageUrl(req.url);
  const browser = await driver.launch(env.OUTBOARD_BROWSER as never);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: clamp(req.width ?? 1280, 200, 3840), height: clamp(req.height ?? 800, 200, 3840) });
    // The commenter's colour scheme, so before and after match.
    await page.emulateMediaFeatures?.([{ name: "prefers-color-scheme", value: req.colorScheme ?? "light" }]);
    // The live Outboard's pass through a release preview's lock.
    if (req.cookies?.length) await page.setCookie?.(...req.cookies.map((c) => ({ ...c, url: url.origin })));
    await page.goto(url.href, { waitUntil: "load", timeout: 20_000 });
    await runScript(page, req.script);
    return await use(page);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** Screenshots, and what the browser made of an element, through Browser Rendering. */
const browserCapturer: Capturer = {
  capture: (req) =>
    withPage(req, async (page) => {
      let shot: Uint8Array | string;
      if (req.selector) {
        const el = await page.$(req.selector);
        if (!el) throw new Error(`Nothing on the page matches ${req.selector}.`);
        shot = await el.screenshot({ type: "png" });
      } else {
        if (req.scroll) {
          await page.evaluate((at: { x: number; y: number }) => window.scrollTo(at.x, at.y), req.scroll);
          await new Promise((r) => setTimeout(r, 250));
        }
        shot = await page.screenshot({ type: "png" });
      }
      return typeof shot === "string" ? Uint8Array.from(atob(shot), (c) => c.charCodeAt(0)) : new Uint8Array(shot);
    }),
  inspect: (req) => withPage(req, async (page) => ({ url: req.url, ...((await page.evaluate(inspectScript(req.selector, req.properties))) as Omit<Inspection, "url">) })),
};

interface WorkerCache {
  match(key: string): Promise<Response | undefined>;
  put(key: string, value: Response): Promise<void>;
}

/** The repository's unchanging objects in the Worker's own cache:
 *  nothing to bind or set up, kept per data centre, and gone whenever
 *  Cloudflare likes, which costs one round trip to GitHub. The address is
 *  only the entry's name, in a cache of Outboard's own that no request
 *  reaches; `.invalid` is a host that can never exist. */
const workerObjects: NonNullable<OutboardOptions["objects"]> = (() => {
  let opened: Promise<WorkerCache | null> | undefined;
  const cache = (): Promise<WorkerCache | null> =>
    (opened ??= (async () => {
      const storage = (globalThis as { caches?: { open(name: string): Promise<WorkerCache> } }).caches;
      return storage ? storage.open("outboard-objects") : null;
    })().catch(() => null));
  const at = (key: string): string => `https://objects.outboard.invalid/${key}`;
  return {
    get: async (key) => {
      const hit = await (await cache())?.match(at(key));
      return hit ? hit.text() : null;
    },
    put: async (key, value) => {
      await (await cache())?.put(at(key), new Response(value, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=31536000, immutable" } }));
    },
  };
})();

/** The canvas's pictures of pages, shared between browsers, in the same
 *  kind of cache under its own name: kept a month at most, per data centre,
 *  so a browser far from the one that took a picture may not see it. */
const workerShots: NonNullable<OutboardOptions["shots"]> = (() => {
  let opened: Promise<WorkerCache | null> | undefined;
  const cache = (): Promise<WorkerCache | null> =>
    (opened ??= (async () => {
      const storage = (globalThis as { caches?: { open(name: string): Promise<WorkerCache> } }).caches;
      return storage ? storage.open("outboard-shots") : null;
    })().catch(() => null));
  const at = (key: string): string => `https://shots.outboard.invalid/${key}`;
  return {
    get: async (key) => {
      const hit = await (await cache())?.match(at(key));
      return hit ? hit.text() : null;
    },
    put: async (key, value) => {
      await (await cache())?.put(at(key), new Response(value, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=2592000" } }));
    },
  };
})();

/** The options a Worker's bindings give Outboard: the agent's runs to its
 *  Workflow, the site's own pages from its static assets, its cache for
 *  what never changes in the repository, and single sign-on — the
 *  `identity` handed to `withOutboard`, else Cloudflare Access when
 *  OUTBOARD_ACCESS_TEAM_DOMAIN and OUTBOARD_ACCESS_AUD are set, its
 *  button named by OUTBOARD_ACCESS_LABEL. Empty
 *  anywhere else. */
export function cloudflareOptions(): Pick<OutboardOptions, "agentDispatch" | "siteFetch" | "capturer" | "objects" | "shots" | "identity" | "sso"> {
  if (!seen()) return {};
  const sso = !!(seen()?.identity ?? accessIdentity());
  return {
    // Asked per request: the Worker's options win over its environment.
    ...(sso ? { sso: setting("OUTBOARD_ACCESS_LABEL") || true, identity: (req: Request) => (seen()?.identity ?? accessIdentity())?.(req) ?? null } : {}),
    objects: workerObjects,
    shots: workerShots,
    capturer: browserCapturer,
    agentDispatch: async (job) => {
      const workflow = seen()?.env.OUTBOARD_AGENT_WORKFLOW;
      if (!workflow) throw new Error("No OUTBOARD_AGENT_WORKFLOW binding: the built-in agent's runs need the Workflow on a Worker (export OutboardAgent from the Worker and bind it in wrangler.jsonc).");
      await workflow.create({ params: job });
    },
    siteFetch: ((input: Request | string | URL, init?: RequestInit) => {
      const { env, origin } = seen() ?? { env: {}, origin: null };
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (env.ASSETS && origin && url.origin === origin) return env.ASSETS.fetch(new Request(url, init));
      return fetch(input as RequestInfo, init);
    }) as typeof fetch,
  };
}

/** Where the router Worker (`./router.ts`) hands the site's Worker a request
 *  at a release's address, under Outboard's base path: a path the Worker
 *  answers before its static assets do. */
export const RELEASE_VIA = "/~release";

/**
 * A release at an address on the site's own domain. Cloudflare gives a
 * branch's build an address on workers.dev only, so a small router Worker
 * with no assets (`@nocodesupplyco/outboard/cloudflare/router`) holds the
 * route `*.example.com/*` and hands a request at a release's address to
 * the live deployment, under `<base>/~release`. With `OUTBOARD_RELEASE_URL`
 * (`https://{branch}.example.com`) the live deployment passes it to that
 * release's build, which answers as if it had been asked there: its lock,
 * its sign-in and its cookies are the address's own.
 *
 * The route can't be this Worker's own: a Worker's static assets answer
 * before its code, so the live site's files would be served at every
 * subdomain the route catches.
 *
 * Answers a Response when the request is passed on (or isn't a release's),
 * a Request when a build takes one passed to it, null for any other.
 */
export async function releaseRoute(request: Request, basePath = "/outboard", env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}, doFetch: typeof fetch = fetch): Promise<Response | Request | null> {
  const previewUrl = env.OUTBOARD_PREVIEW_URL?.trim();
  const releaseUrl = env.OUTBOARD_RELEASE_URL?.trim();
  const said = request.headers.get(RELEASE_ORIGIN);
  const addresses = previewUrl && releaseUrl ? releaseAddresses(previewUrl, releaseUrl) : null;
  const url = new URL(request.url);
  const via = `${basePath}${RELEASE_VIA}`;
  const handed = url.pathname === via || url.pathname.startsWith(`${via}/`);
  if (said === null && !handed) return null;
  const headers = new Headers(request.headers);
  headers.delete(RELEASE_ORIGIN);
  const plain = new Request(request, { headers });
  // From the router: on to the release's build, by the address asked at.
  if (handed) {
    const build = addresses?.behind(url.origin);
    if (!build) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
    const res = await relay(plain, `${build}${url.pathname.slice(via.length) || "/"}${url.search}`, { [RELEASE_ORIGIN]: url.origin }, doFetch, "this release's preview");
    // Cloudflare marks a workers.dev preview noindex; here it is ours to say.
    const out = new Headers(res.headers);
    out.set("X-Robots-Tag", "noindex");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  }
  // A build asked on a release's behalf: only its own release's address is
  // believed, which anyone could have worked out, so the header opens nothing.
  return addresses && said === addresses.open(url.origin) ? new Request(`${said}${url.pathname}${url.search}`, plain) : plain;
}

/** A deployment's own copy of an Outboard file, kept for good when it is the version asked for. */
async function byVersion(res: Response, url: URL, chunk = false): Promise<Response> {
  if (chunk && res.status === 200) {
    // A chunk of the overlay is named by its content.
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", IMMUTABLE);
    return new Response(res.body, { status: 200, headers });
  }
  const asked = url.searchParams.get("v");
  if (!asked || res.status !== 200) return res;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const headers = new Headers(res.headers);
  if (asked === (await assetVersion(bytes))) headers.set("Cache-Control", IMMUTABLE);
  return new Response(bytes, { status: 200, headers });
}

/** The Worker: the site's handler for requests, Outboard's beside it, and
 *  the cron that wakes scheduled tasks. Its Outboard is what `OutboardAgent`
 *  runs the agent on, in the same Worker. */
export function withOutboard<H extends { fetch(request: Request, env: never, ctx: never): Promise<Response> | Response }>(handler: H, outboard: () => Outboard, options: WorkerOptions = {}) {
  (globalThis as Record<symbol, Registered>)[REGISTERED] = { outboard, options };
  return {
    ...handler,
    async fetch(request: Request, env: unknown, ctx: unknown) {
      // The bindings first: the site's Outboard is made from them.
      remember(env, undefined, options);
      // A release at its own address on the site's domain.
      const instance = outboard();
      const base = instance.basePath;
      const routed = await releaseRoute(request, base);
      if (routed instanceof Response) return routed;
      if (routed) request = routed;
      const url = new URL(request.url);
      remember(env, url.origin, options);
      if (base && (url.pathname === base || url.pathname.startsWith(`${base}/`) || url.pathname.startsWith("/.well-known/oauth-"))) {
        const waitUntil = (ctx as Partial<Context> | undefined)?.waitUntil?.bind(ctx);
        const ip = request.headers.get("cf-connecting-ip");
        const res = await instance.handle(request, { ...(waitUntil ? { waitUntil } : {}), ...(ip ? { clientAddress: ip } : {}) });
        if (res) {
          // A file Outboard serves, which a bundle can't read: the deployment's own copy.
          const assets = (env as OutboardEnv | undefined)?.ASSETS;
          const method = request.method.toUpperCase();
          const file = url.pathname.slice(base.length + 1);
          if (res.status === 404 && assets && (method === "GET" || method === "HEAD") && outboardFile(file)) return byVersion(await assets.fetch(request), url, CHUNK.test(file));
          return res;
        }
      }
      // A release's preview is locked to the team.
      const locked = await instance.gate?.(request);
      if (locked) return locked;
      return handler.fetch(request, env as never, ctx as never);
    },
    // Scheduled tasks: a cron trigger in wrangler.jsonc, such as
    // "triggers": { "crons": ["*/15 * * * *"] }, only wakes Outboard;
    // the schedules themselves are read from outboard.json, so a new task
    // needs no deploy. The site's own `scheduled`, if it has one, runs too.
    // A Worker that was a queue's consumer (before agent runs became Workflows) stays one until
    // the queue lets it go, and Cloudflare refuses a deploy with no handler:
    // a message still on it starts its run as a Workflow instance.
    async queue(batch: { messages: readonly { body: unknown; ack(): void; retry(): void }[] }, env: unknown) {
      remember(env, undefined, options);
      const workflow = (env as OutboardEnv | undefined)?.OUTBOARD_AGENT_WORKFLOW;
      for (const message of batch.messages) {
        const job = message.body as AgentJob | null;
        if (!workflow || typeof job?.thread !== "string") {
          message.ack();
          continue;
        }
        await workflow.create({ params: job }).then(() => message.ack(), () => message.retry());
      }
    },
    async scheduled(controller: unknown, env: unknown, ctx: Context) {
      remember(env, undefined, options);
      const own = (handler as { scheduled?: (c: unknown, e: unknown, x: unknown) => unknown }).scheduled;
      const waitUntil = ctx.waitUntil.bind(ctx);
      const ticked = outboard().tick({ waitUntil }).catch((error) => console.error("[outboard] scheduled tasks:", error));
      ctx.waitUntil(ticked);
      await Promise.all([ticked, own ? Promise.resolve(own.call(handler, controller, env, ctx)) : null]);
    },
  };
}

const REGISTERED = Symbol.for("outboard.cloudflare.worker");
interface Registered {
  outboard: () => Outboard;
  options: WorkerOptions;
}

/** What one agent run is handed: the thread, the origin it was asked on,
 *  when it was sent, and for a quick change's after picture, the reply. */
export interface AgentJob {
  thread?: unknown;
  /** A mention of the site's Slack app, in place of a thread. */
  slack?: unknown;
  origin?: unknown;
  sent?: unknown;
  picture?: unknown;
}

/** One agent run on the Worker withOutboard made, in a Workflow
 *  instance's own invocation: `OutboardAgent` (`./agent.ts`, a module of its
 *  own so nothing outside a Worker loads `cloudflare:workers`) calls it
 *  inside its step. */
export async function workAgentJob(env: unknown, job: Readonly<AgentJob>): Promise<void> {
  const registered = (globalThis as Record<symbol, Registered | undefined>)[REGISTERED];
  if (!registered) throw new Error("OutboardAgent runs on the Worker withOutboard made: export it from the same module.");
  if (typeof job.thread !== "string" && !job.slack) return;
  remember(env, undefined, registered.options);
  if (job.slack) return registered.outboard().slack(job.slack, typeof job.origin === "string" ? job.origin : undefined);
  if (typeof job.thread !== "string") return;
  await registered.outboard().work(job.thread, typeof job.origin === "string" ? job.origin : undefined, typeof job.sent === "number" ? job.sent : undefined, typeof job.picture === "string" ? job.picture : undefined);
}
