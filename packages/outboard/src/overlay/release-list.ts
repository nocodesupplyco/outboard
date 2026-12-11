// A release's pages as the overlay holds them, apart from the DOM:
// the list with this browser's additions and removals applied, and with the
// pages of comments just posted.

import { arrange, isChat } from "../server/threads.js";
import type { ReleasePage, Thread } from "../server/types.js";
import { normalizePath } from "./list.js";

export interface ReleasePagesState {
  scope: string;
  /** What the server said, with this browser's pending additions and removals applied. */
  pages: ReleasePage[];
  sitewide: number;
  /** The session's change count the list was read at: a new one reads it again. */
  at: number | null;
  loading: boolean;
  /** The list as this browser last read it, shown while a fresh read is out. */
  recalled?: boolean;
}

/** A list with pages added by hand, or hand-added ones taken out. */
export function applyChange(pages: ReleasePage[], add: string[], remove: string[]): ReleasePage[] {
  const out: ReleasePage[] = [];
  for (const p of pages) {
    if (!remove.includes(p.path)) out.push(p);
    // Taken out, but the release changed it or it has comments: it stays, no longer kept.
    else if (p.status || p.comments) out.push({ ...p, kept: false });
  }
  for (const path of add) {
    const i = out.findIndex((p) => p.path === path);
    if (i >= 0) out[i] = { ...out[i]!, kept: true };
    else out.push({ path, status: null, kept: true, comments: 0 });
  }
  return out;
}

/** Pages in an arranged order; any not in it after, as they came. */
export function arrangeList(pages: ReleasePage[], order: readonly string[]): ReleasePage[] {
  return arrange(pages, order);
}

/**
 * The release's pages as shown: the server's list, then any page with an
 * open comment the list doesn't have yet (a comment just posted shows at
 * once). Outboard's own pages never.
 */
export function releaseList(rp: ReleasePagesState | null, threads: Thread[], own = "/outboard"): ReleasePage[] {
  if (!rp) return [];
  const out = rp.pages.map((p) => ({ ...p, comments: 0 }));
  const at = new Map(out.map((p, i) => [normalizePath(p.path), i]));
  for (const t of threads) {
    if (t.resolved || isChat(t) || t.review || !t.page.path) continue;
    const path = normalizePath(t.page.path);
    if (path === own || path.startsWith(`${own}/`)) continue;
    const i = at.get(path);
    if (i !== undefined) out[i]!.comments++;
    else {
      at.set(path, out.length);
      out.push({ path, status: null, kept: false, comments: 1 });
    }
  }
  return out;
}
