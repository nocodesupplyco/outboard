// @nocodesupplyco/outboard/next/gate — a release's preview locked to the team, in a
// Next.js app. Outboard's server stays out of Next's proxy: this
// is fetch and nothing else, so it runs in Next's Node proxy and at the edge
// alike. On a deployment of a release's branch (`outboard/…`) with
// `OUTBOARD_URL` set, every page asks the live Outboard who is signed in;
// anywhere else it lets everything through.
//
//   // proxy.ts
//   export { proxy } from "@nocodesupplyco/outboard/next/gate";
//
//   // or beside the site's own proxy
//   import { outboardGate } from "@nocodesupplyco/outboard/next/gate";
//   const gate = outboardGate();
//   export async function proxy(request: Request) {
//     return (await gate(request)) ?? yourOwnProxy(request);
//   }

import { previewGate } from "../server/gate.js";

export interface GateOptions {
  /** The live Outboard's address. Default `OUTBOARD_URL`, else on Vercel the project's production address. */
  outboardUrl?: string;
  /** Default `/outboard`. */
  basePath?: string;
  /** This deployment's branch. Default the host's (`OUTBOARD_DEPLOY_BRANCH`, `VERCEL_GIT_COMMIT_REF`, `CF_PAGES_BRANCH`). */
  branch?: string;
}

const env = (name: string): string | undefined => (typeof process === "undefined" ? undefined : process.env[name]?.trim() || undefined);

/** The lock: undefined when the request may go on to the site, else the answer to give instead. */
export function outboardGate(options: GateOptions = {}): (request: Request) => Promise<Response | undefined> {
  // As the server works it out (`liveUrl`): on Vercel, the project's production address.
  const vercel = env("VERCEL") ? env("VERCEL_PROJECT_PRODUCTION_URL") : undefined;
  const outboardUrl = options.outboardUrl ?? env("OUTBOARD_URL") ?? (vercel && /^[a-z0-9.-]+$/i.test(vercel) ? `https://${vercel}` : undefined);
  const branch = options.branch ?? env("OUTBOARD_DEPLOY_BRANCH") ?? env("VERCEL_GIT_COMMIT_REF") ?? env("CF_PAGES_BRANCH");
  let home: string | null = null;
  try {
    home = outboardUrl ? new URL(outboardUrl).origin : null;
  } catch {
    home = null;
  }
  if (!home) return async () => undefined;
  const gate = previewGate({ home, basePath: `/${(options.basePath ?? "/outboard").replace(/^\/+|\/+$/g, "")}`, branch });
  return async (request) => (await gate(request)) ?? undefined;
}

let shared: ((request: Request) => Promise<Response | undefined>) | null = null;

/** A ready proxy, for `proxy.ts` to export. */
export async function proxy(request: Request): Promise<Response | undefined> {
  return (shared ??= outboardGate())(request);
}
