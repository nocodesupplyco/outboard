// A deployment without a checkout (contracts §7): the GitHub
// store, set up from the deployment's environment, and what the host offers
// for work that outlives a response.

import { releaseAddresses } from "./preview.js";
import { githubStore, type GithubStore, type ObjectKeep } from "./github.js";

type Env = Record<string, string | undefined>;

/** The branch this deployment was built from, as its host names it — at
 *  build time on every host (Cloudflare's Workers Builds names it only
 *  then, `WORKERS_CI_BRANCH`), at run time on some. */
export function deployBranch(env: Env = process.env): string | undefined {
  return env.OUTBOARD_DEPLOY_BRANCH?.trim() || env.WORKERS_CI_BRANCH?.trim() || env.VERCEL_GIT_COMMIT_REF?.trim() || env.CF_PAGES_BRANCH?.trim() || undefined;
}

/** The commit this deployment was built from, named the same ways: what
 *  `GET /api/build` answers, so Outboard can tell which commit a preview
 *  serves. */
export function deployCommit(env: Env = process.env): string | undefined {
  return env.OUTBOARD_DEPLOY_COMMIT?.trim() || env.WORKERS_CI_COMMIT_SHA?.trim() || env.VERCEL_GIT_COMMIT_SHA?.trim() || env.CF_PAGES_COMMIT_SHA?.trim() || undefined;
}

/** The GitHub store when `OUTBOARD_GITHUB_REPO` names a repository, else null. */
export function githubStoreFromEnv(env: Env = process.env, overrides: { defaultBranch?: string; branch?: string; previewBuild?: string; previewIgnore?: string[]; previewContent?: () => string | null; objects?: ObjectKeep } = {}): GithubStore | null {
  const repo = env.OUTBOARD_GITHUB_REPO?.trim();
  if (!repo) return null;
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(repo);
  if (!m) throw new Error(`OUTBOARD_GITHUB_REPO must be owner/repo, not “${repo}”.`);
  const token = env.OUTBOARD_GITHUB_TOKEN?.trim();
  const appId = env.OUTBOARD_GITHUB_APP_ID?.trim();
  const privateKey = env.OUTBOARD_GITHUB_APP_PRIVATE_KEY?.trim();
  const installationId = env.OUTBOARD_GITHUB_APP_INSTALLATION_ID?.trim();
  if (!token && !(appId && privateKey && installationId)) throw new Error("OUTBOARD_GITHUB_REPO is set, so Outboard keeps everything in GitHub: set OUTBOARD_GITHUB_TOKEN, or OUTBOARD_GITHUB_APP_ID, OUTBOARD_GITHUB_APP_PRIVATE_KEY and OUTBOARD_GITHUB_APP_INSTALLATION_ID.");
  const branch = overrides.branch ?? deployBranch(env);
  const defaultBranch = overrides.defaultBranch ?? (env.OUTBOARD_DEFAULT_BRANCH?.trim() || undefined);
  // A host whose previews are found by address (Cloudflare's).
  const previewUrl = env.OUTBOARD_PREVIEW_URL?.trim();
  if (previewUrl && !/^https:\/\/[^/]*\{branch\}/.test(previewUrl)) throw new Error(`OUTBOARD_PREVIEW_URL must be an https address with {branch} in its host, like https://{branch}-site.example.workers.dev, not “${previewUrl}”.`);
  // A release's address on the site's own domain, passed on to its build.
  const releaseUrl = env.OUTBOARD_RELEASE_URL?.trim();
  if (releaseUrl && !previewUrl) throw new Error("OUTBOARD_RELEASE_URL names where a release is opened; OUTBOARD_PREVIEW_URL must say where its build answers.");
  if (releaseUrl && !releaseAddresses(previewUrl!, releaseUrl)) throw new Error(`OUTBOARD_RELEASE_URL must be an https address with {branch} in its host and no path, like https://{branch}.example.com, not “${releaseUrl}”.`);
  const apiUrl = env.OUTBOARD_GITHUB_API_URL?.trim();
  return githubStore({
    owner: m[1]!,
    repo: m[2]!,
    // A key pasted into a one-line variable keeps its line breaks as `\n`.
    ...(token ? { token } : { app: { appId: appId!, privateKey: privateKey!.replace(/\\n/g, "\n"), installationId: installationId! } }),
    ...(branch ? { branch } : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
    ...(previewUrl ? { previewUrl, ...(releaseUrl ? { releaseUrl } : {}), ...(overrides.previewBuild ? { previewBuild: overrides.previewBuild } : {}), ...(overrides.previewIgnore ? { previewIgnore: overrides.previewIgnore } : {}), ...(overrides.previewContent ? { previewContent: overrides.previewContent } : {}) } : {}),
    // GitHub Enterprise Server, or a stand-in.
    ...(apiUrl ? { apiUrl } : {}),
    ...(overrides.objects ? { objects: overrides.objects } : {}),
  });
}

type WaitUntil = { waitUntil?: (p: Promise<unknown>) => void };

/** What the host gives a request for work after its response — a
 *  Cloudflare Worker's `ctx.waitUntil` (Astro's adapter puts the context at
 *  `locals.cfContext`; before Astro 7, `locals.runtime.ctx`), or Vercel's,
 *  from the request context its runtime keeps (what `@vercel/functions`
 *  reads). Undefined on a long-lived server, which needs none. */
export function hostWaitUntil(locals?: unknown): ((promise: Promise<unknown>) => void) | undefined {
  const l = locals as { cfContext?: WaitUntil; runtime?: { ctx?: WaitUntil } } | undefined;
  let cf: WaitUntil | undefined = l?.cfContext;
  if (typeof cf?.waitUntil !== "function") {
    try {
      cf = l?.runtime?.ctx;
    } catch {
      /* Astro 7 throws on the old `runtime` */
    }
  }
  if (typeof cf?.waitUntil === "function") return (p) => cf.waitUntil!(p);
  const vercel = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined>)[Symbol.for("@vercel/request-context")]?.get?.();
  if (typeof vercel?.waitUntil === "function") return (p) => vercel.waitUntil!(p);
  return undefined;
}
