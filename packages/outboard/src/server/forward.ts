// One Outboard for every deployment of a site. The live deployment runs
// Outboard; every other one — a release's preview, a branch build, a static
// host — keeps a thin hook: the loader, its own `GET /api/build`, and this
// forward, which hands every other `/outboard` request to the live Outboard and
// passes its answer back. The browser never leaves the deployment's address,
// so its cookies stay its own; the live Outboard answers as if it were there,
// for the site's own addresses only. Updating Outboard is one deploy: no
// release carries an Outboard of its own.
//
// Web-standard throughout: the same forward serves a Worker, Node and Next.

import { BodyTooLarge, requestBytes } from "./body.js";

/** The address the browser asked at, as the forwarding deployment saw it. */
export const FORWARDED_ORIGIN = "x-outboard-forwarded-origin";
/** The forwarding deployment's own branch: the release its address shows. */
export const FORWARDED_BRANCH = "x-outboard-branch";

// Hop-by-hop headers, and what a fetch decodes or sizes itself.
const HOP_REQUEST = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "host", "content-length", "accept-encoding"]);
const HOP_RESPONSE = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "trailer", "content-encoding", "content-length", "set-cookie"]);
const NO_BODY = new Set([101, 204, 205, 304]);

/** What a deployment answers itself, Outboard or not: the loader, and which build it is. */
const OWN = new Set(["/api/build", "/loader.js"]);

/**
 * Where `req` goes: the live Outboard's origin when this deployment isn't it,
 * else null (it answers itself). Without `outboardUrl` every deployment is its
 * own Outboard, as before.
 */
export function forwardTarget(req: Request, outboardUrl: string | undefined, basePath: string): string | null {
  if (!outboardUrl) return null;
  let home: string;
  try {
    home = new URL(outboardUrl).origin;
  } catch {
    return null;
  }
  const url = new URL(req.url);
  if (url.origin === home) return null;
  return OWN.has(url.pathname.slice(basePath.length)) ? null : home;
}

/** Hand `req` to the Outboard at `home` and pass its answer back, cookies and redirects as they are. */
export async function forward(req: Request, home: string, options: { branch?: string | null; fetch?: typeof fetch } = {}): Promise<Response> {
  // A forwarded request is answered, never forwarded again: no loop between two misconfigured deployments.
  if (req.headers.has(FORWARDED_ORIGIN)) return text(508, "Outboard: this deployment forwards to the live Outboard, and so did the one that sent this. Check OUTBOARD_URL.");
  const url = new URL(req.url);
  return relay(req, `${home}${url.pathname}${url.search}`, { [FORWARDED_ORIGIN]: url.origin, "x-forwarded-host": url.host, "x-forwarded-proto": url.protocol.slice(0, -1), ...(options.branch ? { [FORWARDED_BRANCH]: options.branch } : {}) }, options.fetch, "the live site's Outboard");
}

/** Ask `target` what `req` asked, with `extra` headers, and pass its answer
 *  back as it is: cookies, redirects and all. */
export async function relay(req: Request, target: string, extra: Record<string, string>, doFetch: typeof fetch = fetch, who = "the other deployment"): Promise<Response> {
  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!HOP_REQUEST.has(key)) headers.set(key, value);
  });
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  const method = req.method.toUpperCase();
  let body: Uint8Array | undefined;
  try {
    body = method === "GET" || method === "HEAD" ? undefined : await requestBytes(req);
  } catch (error) {
    if (error instanceof BodyTooLarge) return new Response(JSON.stringify({ error: error.message }), { status: 413, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    throw error;
  }
  let res: Response;
  try {
    res = await doFetch(target, { method, headers, ...(body ? { body: body as BodyInit } : {}), redirect: "manual" });
  } catch (error) {
    console.error(`[outboard] ${who} didn't answer:`, error instanceof Error ? error.message : error);
    return text(502, `Outboard: ${who} didn't answer. Try again in a moment.`);
  }
  const out = new Headers();
  res.headers.forEach((value, key) => {
    if (!HOP_RESPONSE.has(key)) out.set(key, value);
  });
  for (const cookie of res.headers.getSetCookie?.() ?? []) out.append("set-cookie", cookie);
  return new Response(method === "HEAD" || NO_BODY.has(res.status) ? null : res.body, { status: res.status, statusText: res.statusText, headers: out });
}

/**
 * The address a forwarded request was asked at, and the forwarding
 * deployment's branch: from the forward's own header, else a host proxy's
 * `X-Forwarded-Host` (a static host's rewrite rule). Null for a request asked
 * here. Whether to believe it is the caller's call: only the site's own
 * addresses are (`trustedOrigin`).
 */
export function forwardedFrom(req: Request): { origin: string; branch: string | null } | null {
  let raw = req.headers.get(FORWARDED_ORIGIN);
  if (!raw) {
    const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    if (!host) return null;
    const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
    raw = `${proto}://${host}`;
  }
  let origin: string;
  try {
    origin = new URL(raw).origin;
  } catch {
    return null;
  }
  if (origin === new URL(req.url).origin) return null;
  return { origin, branch: req.headers.get(FORWARDED_BRANCH) };
}

/** A preview address pattern (`https://{branch}-site.example.workers.dev`) as a test for an origin. */
export function previewOriginPattern(pattern: string): RegExp | null {
  let url: URL;
  try {
    url = new URL(pattern.replace("{branch}", "branch-placeholder"));
  } catch {
    return null;
  }
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const origin = escape(url.origin).replace("branch-placeholder", "[a-z0-9][a-z0-9-]{0,62}");
  return new RegExp(`^${origin}$`);
}

/** Whether a forwarded origin is one of the site's own: the live site, the Outboard, or a preview of it. */
export function trustedOrigin(origin: string, own: { siteUrl?: string | undefined; outboardUrl?: string | undefined; previewUrl?: string | undefined; releaseUrl?: string | undefined }): boolean {
  const originOf = (u: string | undefined) => {
    try {
      return u ? new URL(u).origin : null;
    } catch {
      return null;
    }
  };
  if (origin === originOf(own.siteUrl) || origin === originOf(own.outboardUrl)) return true;
  const pattern = own.previewUrl ? previewOriginPattern(own.previewUrl) : null;
  if (pattern?.test(origin)) return true;
  // A release's address on the site's own domain: a release's only, so no
  // other subdomain of the site's is believed.
  return !!own.previewUrl && !!own.releaseUrl && releaseAddresses(own.previewUrl, own.releaseUrl)?.behind(origin) != null;
}

/** The header a release's address on the site's own domain is passed on
 *  under: the address the browser asked at. A preview believes it only
 *  when it is the one address its own maps to. */
export const RELEASE_ORIGIN = "x-outboard-release-origin";

export interface ReleaseAddresses {
  /** Where people open the preview that answers at `origin`; null when it
   *  isn't a release's (or general updates') preview. */
  open(origin: string): string | null;
  /** The preview behind a release's address; null when `origin` isn't one. */
  behind(origin: string): string | null;
  /** Whether `origin` has the shape of a release's address without being
   *  one: another subdomain a wildcard route also catches. */
  beside(origin: string): boolean;
}

/**
 * A release's address on the site's own domain (`OUTBOARD_RELEASE_URL`,
 * `https://{branch}.example.com`) beside where its build answers
 * (`OUTBOARD_PREVIEW_URL`, `https://{branch}-site.example.workers.dev`): the
 * same alias in both, so one maps to the other with nothing looked up. Only
 * Outboard's own branches (`outboard/…`, alias `outboard-…`) have one, so no
 * other name under the domain is ever taken for a release. Null when either
 * pattern is unusable.
 */
export function releaseAddresses(previewUrl: string, releaseUrl: string): ReleaseAddresses | null {
  const split = (pattern: string): { before: string; after: string; test: RegExp } | null => {
    const m = /^(https:\/\/[^/{}]*)\{branch\}([^/{}]*)\/?$/.exec(pattern.trim());
    if (!m) return null;
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return { before: m[1]!, after: m[2]!, test: new RegExp(`^${escape(m[1]!)}([a-z0-9][a-z0-9-]*)${escape(m[2]!)}$`) };
  };
  const build = split(previewUrl);
  const release = split(releaseUrl);
  if (!build || !release) return null;
  const alias = (from: typeof build, origin: string): string | null => {
    const found = from.test.exec(origin)?.[1];
    return found && found.startsWith("outboard-") ? found : null;
  };
  const made = (to: typeof build, name: string | null): string | null => {
    if (!name) return null;
    try {
      const url = new URL(`${to.before}${name}${to.after}`);
      // A DNS label is 63 characters: a longer one has no address here.
      return url.hostname.split(".").every((label) => label.length <= 63) ? url.origin : null;
    } catch {
      return null;
    }
  };
  return {
    open: (origin) => made(release, alias(build, origin)),
    behind: (origin) => made(build, alias(release, origin)),
    beside: (origin) => release.test.test(origin) && !alias(release, origin),
  };
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
