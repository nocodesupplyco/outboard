// Where a branch's pages render (contracts §7). Locally the dev
// server renders the checked-out branch, so the site is the canvas. On a
// hosted site a release renders only on its preview build — the build the
// site's host makes of the branch and reports to GitHub — so reading a
// release's pages, checking them, or showing them to a person means going
// there; until a branch has one, the site shows the published content.

import { type RepoStore, workingTreeIs } from "./store.js";

export { RELEASE_ORIGIN, releaseAddresses, type ReleaseAddresses } from "./forward.js";

export interface PageSource {
  /** The origin to read the branch's pages from. */
  origin: string;
  /** Said when the pages there aren't the branch's newest. */
  note?: string;
  /** With a note that the newest change didn't build: the build's error
   *  lines, when the host gives them (`RepoStore.buildLog`). */
  log?: string;
}

export const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** Where `branch`'s pages render. With `waitMs`, waits (polling every
 *  `pollMs`) for the build of the branch's newest commit — what an agent
 *  does after a change, to see it applied. */
export async function pagesOf(
  store: RepoStore,
  branch: string,
  site: string,
  options: { waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<PageSource> {
  if (!store.preview || (await workingTreeIs(store, branch))) return { origin: site };
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = Date.now() + (options.waitMs ?? 0);
  for (;;) {
    const preview = await store.preview(branch);
    // Outboard reads where the build answers; `url` is where people go.
    const at = preview?.reads ?? preview?.url;
    const origin = at ? originOf(at) : null;
    if (preview && origin && preview.current) return { origin };
    // A build not reported yet ("none") is usually one the host is about to
    // start, right after a commit: keep waiting for it, as for one under way.
    if (!preview || preview.state === "failed" || Date.now() >= deadline) {
      if (!preview) return { origin: site, note: "This site’s host reports no preview builds, so these are the published pages, not this draft’s." };
      const log = preview.state === "failed" ? await store.buildLog?.(branch).catch(() => null) : null;
      const why = log ? { log } : {};
      if (origin) return { origin, note: preview.state === "failed" ? "The newest change didn’t build, so this is the last version that did." : "The newest change hasn’t built yet, so this is the version before it.", ...why };
      return { origin: site, note: preview.state === "failed" ? "The draft’s preview didn’t build, so these are the published pages." : "The draft’s preview hasn’t built yet, so these are the published pages.", ...why };
    }
    await sleep(options.pollMs ?? 10_000);
  }
}

/** The origin a person goes to on a hosted site when it isn't `here`: the
 *  newest preview of `branch` — a release's, or general updates' draft — or,
 *  for `null`, the site itself (general updates with nothing in draft).
 *  Null locally, and when there is nowhere else to go. */
export async function elsewhere(store: RepoStore, branch: string | null, site: string | undefined, here: string): Promise<string | null> {
  if (store.switchTo) return null;
  const target = branch === null ? (site ? originOf(site) : null) : await store.preview?.(branch).then((p) => (p?.url ? originOf(p.url) : null));
  return target && target !== here ? target : null;
}

/** A branch's name as a host's preview alias — Cloudflare's Version URLs:
 *  lowercase letters, digits and dashes, starting with a letter,
 *  at most `max` long (a name too long is cut and told apart by four hex
 *  digits of its hash). `outboard/spring-launch` → `outboard-spring-launch`. */
export async function previewAlias(branch: string, max = 63): Promise<string> {
  let alias = branch.replace(/[^a-zA-Z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  if (!/^[a-z]/.test(alias)) alias = `b-${alias}`.replace(/-+$/, "");
  if (alias.length <= max) return alias;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(branch)));
  const hash = [...digest.slice(0, 2)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${alias.slice(0, max - 5).replace(/-+$/, "")}-${hash}`;
}

/** Where a branch's preview answers, from a host's address pattern:
 *  `https://{branch}-site.example.workers.dev`. A DNS label is at most 63
 *  characters, so the alias gets what the rest of its label leaves. */
export async function previewAddress(pattern: string, branch: string): Promise<string> {
  const label = /^[a-z]+:\/\/([^./]*\{branch\}[^./]*)/i.exec(pattern)?.[1];
  const max = label ? 63 - (label.length - "{branch}".length) : 63;
  return pattern.replace("{branch}", await previewAlias(branch, max));
}

