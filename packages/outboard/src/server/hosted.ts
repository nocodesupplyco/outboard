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

/** What the GitHub store signs in to GitHub with, from the environment: a
 *  token, or a GitHub App's three values. Null with neither. */
function githubSignIn(env: Env): { token: string } | { appId: string; privateKey: string; installationId: string } | null {
  const token = env.OUTBOARD_GITHUB_TOKEN?.trim();
  if (token) return { token };
  const appId = env.OUTBOARD_GITHUB_APP_ID?.trim();
  const privateKey = env.OUTBOARD_GITHUB_APP_PRIVATE_KEY?.trim();
  const installationId = env.OUTBOARD_GITHUB_APP_INSTALLATION_ID?.trim();
  return appId && privateKey && installationId ? { appId, privateKey, installationId } : null;
}

/** `owner/repo` from a git remote's address on github.com, else null. */
export function repoOfRemote(remote: string): string | null {
  const m = /github\.com[:/]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?\s*$/.exec(remote.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The repository a deployment keeps everything in: `OUTBOARD_GITHUB_REPO`;
 *  else, only where a way in to GitHub is set, the one the host says it
 *  built from (Vercel's `VERCEL_GIT_REPO_OWNER` and `VERCEL_GIT_REPO_SLUG`)
 *  or the one the build found (`found`: a Workers build's own remote). So a
 *  site made from a deploy button needs the token and nothing else. */
export function deployRepo(env: Env = process.env, found?: string): string | undefined {
  const named = env.OUTBOARD_GITHUB_REPO?.trim();
  if (named) return named;
  return githubSignIn(env) ? hostRepo(env, found) : undefined;
}

/** The repository the host built from, whether or not Outboard can sign
 *  in to GitHub yet: what the setup page names. */
export function hostRepo(env: Env = process.env, found?: string): string | undefined {
  const named = env.OUTBOARD_GITHUB_REPO?.trim();
  if (named) return named;
  const owner = env.VERCEL_GIT_REPO_OWNER?.trim();
  const slug = env.VERCEL_GIT_REPO_SLUG?.trim();
  const provider = env.VERCEL_GIT_PROVIDER?.trim();
  if (owner && slug && (!provider || provider === "github")) return `${owner}/${slug}`;
  return found?.trim() || undefined;
}

/**
 * GitHub's new-token page, filled in: a fine-grained token for the repository's
 * owner with Contents and Pull requests set to write. GitHub's address can't
 * choose the repository, so the person picks the one under "Only select
 * repositories" and presses Generate.
 */
export function tokenLink(repo: string): string {
  const [owner, name] = repo.split("/") as [string, string];
  const q = new URLSearchParams({
    name: `Outboard: ${name}`.slice(0, 40),
    description: `Outboard on ${repo}: comments, releases and publishing. Under Repository access choose “Only select repositories” and pick ${name}.`,
    target_name: owner,
    expires_in: "366",
    contents: "write",
    pull_requests: "write",
  });
  return `https://github.com/settings/personal-access-tokens/new?${q}`;
}

/** The live Outboard every deployment of the site uses: `OUTBOARD_URL`;
 *  else, on Vercel, the project's production address, which Vercel names
 *  on every deployment (`VERCEL_PROJECT_PRODUCTION_URL`). */
export function liveUrl(env: Env = process.env): string | undefined {
  const named = env.OUTBOARD_URL?.trim();
  if (named) return named;
  const vercel = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return env.VERCEL && vercel && /^[a-z0-9.-]+$/i.test(vercel) ? `https://${vercel}` : undefined;
}

/** What a deployment signs with when `OUTBOARD_SECRET` is unset: a key made
 *  from its way in to GitHub (HMAC-SHA256, so the token can't be worked back
 *  from it). One secret to set, not two; a new token then signs everyone
 *  out, which a set `OUTBOARD_SECRET` avoids. Null with no way in. */
export async function derivedSecret(env: Env = process.env): Promise<string | null> {
  const way = githubSignIn(env);
  if (!way) return null;
  const from = "token" in way ? way.token : way.privateKey;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(from), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("outboard/secret/v1")));
  let text = "";
  for (const b of mac) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** What proves someone set this deployment up: the GitHub token they gave
 *  it. The first person claims the site with it (`POST /api/auth/claim`). */
export function setupCode(env: Env = process.env): string | null {
  return env.OUTBOARD_GITHUB_TOKEN?.trim() || null;
}

/** The GitHub store when a repository is named (`deployRepo`), else null. */
export function githubStoreFromEnv(env: Env = process.env, overrides: { repo?: string; defaultBranch?: string; branch?: string; previewBuild?: string; previewIgnore?: string[]; previewContent?: () => string | null; objects?: ObjectKeep } = {}): GithubStore | null {
  const repo = deployRepo(env, overrides.repo);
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
  // Optional: lets a failed build say why (Workers CI Read).
  const cloudflareToken = env.OUTBOARD_CLOUDFLARE_TOKEN?.trim();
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
    ...(cloudflareToken && previewUrl ? { cloudflareToken } : {}),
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
