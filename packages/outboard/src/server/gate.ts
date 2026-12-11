// A release's preview, locked to the team. The live site is public;
// a release's preview build is where its unpublished pages render,
// so on a deployment of a release's branch every page asks the live Outboard
// whether the browser is signed in — by its own session, or the live
// Outboard's pass for its agent, QA and pictures — before the site answers.
// Someone signed out is sent to sign in and back. Outboard's own
// files and routes under the base path aren't gated: signing in goes
// through them. Only what reaches code can be locked: a static preview's
// files are the host's to protect.
//
// Web-standard throughout, with nothing of Outboard's store or secrets: a
// preview has neither, and asks the live Outboard, which has both.

import { forward } from "./forward.js";

/** The cookie the live Outboard's own browsers and fetches carry to a preview. */
export const PASS_COOKIE = "outboard_pass";
/** How long a pass is good for. */
export const PASS_TTL_MS = 10 * 60_000;
/** How long a preview keeps a yes before asking again. A no is never kept,
 *  so someone who has just signed in gets in at once. */
const KEEP_MS = 60_000;
const KEEP_MAX = 500;

export interface GateOptions {
  /** The live Outboard's origin. */
  home: string;
  basePath: string;
  /** This deployment's branch: a release's (`outboard/…`) is gated, any other isn't. */
  branch: string | null | undefined;
  fetch?: typeof fetch;
  now?: () => number;
}

/** Whether a deployment of `branch` is a release's preview, and so locked. */
export function gated(branch: string | null | undefined): boolean {
  return !!branch?.startsWith("outboard/");
}

/** The cookies that decide: the session and the pass, as `name=value`, sorted. */
function credentials(req: Request): string {
  const header = req.headers.get("cookie") ?? "";
  return header
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c.startsWith("outboard_session=") || c.startsWith(`${PASS_COOKIE}=`))
    .sort()
    .join("; ");
}

/**
 * The lock for one deployment: `check(req)` is null when the request may go
 * on to the site, else the answer to give instead — a redirect to sign in for
 * a page, 401 for anything else, 503 when the live Outboard can't be asked
 * (closed, never open).
 */
export function previewGate(options: GateOptions): (req: Request) => Promise<Response | null> {
  const kept = new Map<string, number>();
  const now = options.now ?? Date.now;
  const base = options.basePath;
  return async (req) => {
    if (!gated(options.branch)) return null;
    const url = new URL(req.url);
    if (url.origin === new URL(options.home).origin) return null;
    const path = url.pathname;
    if (path === base || path.startsWith(`${base}/`) || path.startsWith("/.well-known/")) return null;
    const key = credentials(req);
    if (key) {
      const until = kept.get(key);
      if (until !== undefined && until > now()) return null;
      const asked = new Request(`${url.origin}${base}/api/gate`, { headers: { cookie: key, accept: "application/json" } });
      const res = await forward(asked, options.home, { branch: options.branch ?? null, ...(options.fetch ? { fetch: options.fetch } : {}) });
      if (res.status === 204) {
        if (kept.size >= KEEP_MAX) kept.clear();
        kept.set(key, now() + KEEP_MS);
        return null;
      }
      if (res.status !== 401) return closed();
    }
    const method = req.method.toUpperCase();
    const page = (method === "GET" || method === "HEAD") && (req.headers.get("accept") ?? "").includes("text/html");
    const headers = { "Cache-Control": "no-store", Vary: "Cookie", "X-Robots-Tag": "noindex" };
    if (page) return new Response(null, { status: 303, headers: { ...headers, Location: `${base || "/"}?next=${encodeURIComponent(path + url.search)}` } });
    return new Response("Sign in to see this release.", { status: 401, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  };
}

function closed(): Response {
  return new Response("Outboard couldn’t check who you are with the live site. Try again in a moment.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "5" } });
}
