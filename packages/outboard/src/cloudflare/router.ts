// @nocodesupplyco/outboard/cloudflare/router — releases on the site's own
// domain. A Worker of its own, with no static assets, on the route
// `*.example.com/*`:
//
//   // src/release-router.ts — wrangler.releases.jsonc's "main"
//   export { default } from "@nocodesupplyco/outboard/cloudflare/router";
//
// with the site's Worker bound as OUTBOARD_SITE (`"services": [{ "binding":
// "OUTBOARD_SITE", "service": "my-site" }]`). A request at a release's
// address (`outboard-….example.com`) is handed to the site's Worker, which
// passes it on to that release's build; any other subdomain the route
// catches goes on to whatever answered it before, untouched.
//
// It is a second Worker because a Worker's static assets answer before its
// code: on the site's own Worker the route would serve the live site's
// files at every subdomain. This one has no assets and no settings, runs
// only for the domain's subdomains, and never for the live site.

import { RELEASE_ORIGIN } from "../server/forward.js";

interface RouterEnv {
  /** The site's Worker, the one `withOutboard` made. */
  OUTBOARD_SITE?: { fetch(input: Request): Promise<Response> };
  /** Outboard's base path on the site, when it isn't `/outboard`. */
  OUTBOARD_BASE_PATH?: string;
}

/** Whether a host is a release's: Outboard's own branches are `outboard/…`,
 *  so their addresses start `outboard-`. The site's Worker has the last word. */
export function releaseHost(hostname: string): boolean {
  return /^outboard-[a-z0-9-]+\./.test(hostname);
}

export default {
  async fetch(request: Request, env: RouterEnv): Promise<Response> {
    const url = new URL(request.url);
    if (!env.OUTBOARD_SITE || !releaseHost(url.hostname)) return fetch(request);
    const base = `/${(env.OUTBOARD_BASE_PATH ?? "/outboard").replace(/^\/+|\/+$/g, "")}`;
    const headers = new Headers(request.headers);
    headers.set(RELEASE_ORIGIN, url.origin);
    const method = request.method.toUpperCase();
    return env.OUTBOARD_SITE.fetch(new Request(`${url.origin}${base}/~release${url.pathname}${url.search}`, { method, headers, redirect: "manual", ...(method === "GET" || method === "HEAD" ? {} : { body: request.body, duplex: "half" }) } as RequestInit));
  },
};
