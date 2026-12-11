// A release's pages: the pages it changed, the pages commented on in
// it, and the pages someone added by hand — listed first in Pages and laid
// out on the canvas. Adding or taking a page out shows at once; the commit
// follows in the background, and a refusal puts the list back as it was.

import type { ReleasePage } from "../server/types.js";
import { announce, getApi, notify } from "./actions.js";
import { normalizePath } from "./list.js";
import { applyChange, arrangeList, releaseList, type ReleasePagesState } from "./release-list.js";
import { useEffect, useMemo } from "react";
import { store, useApp, type State } from "./store.js";

export { applyChange, arrangeList, releaseList, type ReleasePagesState } from "./release-list.js";

/** Whether a scope gathers pages: an open release, or general updates where they draft (a hosted site). */
export function gathers(s: Pick<State, "session">): boolean {
  const r = s.session?.release;
  return !!r && !r.published && !r.deleted;
}

// The last list read for each scope, in this browser: a panel opens on
// it while the fresh read is out. Storage off just means none is remembered.
const KEY = "outboard.releasePages";
const KEEP = 4;

function recalled(scope: string): { pages: ReleasePage[]; sitewide: number } | null {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, { pages: ReleasePage[]; sitewide: number }>;
    const r = all[scope];
    return r && Array.isArray(r.pages) ? r : null;
  } catch {
    return null;
  }
}

function remember(scope: string, pages: ReleasePage[], sitewide: number): void {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    delete all[scope];
    all[scope] = { pages, sitewide };
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) delete all[k];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* kept for this visit */
  }
}

let reading: Promise<void> | null = null;
let readingKey = "";

/** Read the active release's pages, unless they were read at this change count already. */
export function loadReleasePages(force = false): Promise<void> {
  const s = store.get();
  if (!gathers(s)) {
    if (s.releasePages) store.set({ releasePages: null });
    return Promise.resolve();
  }
  const scope = s.scope;
  const at = s.session?.changed ?? null;
  const have = s.releasePages;
  const key = `${scope}|${at}`;
  if (!force && have && have.scope === scope && have.at === at) return Promise.resolve();
  if (!force && reading && readingKey === key) return reading;
  readingKey = key;
  if (!have || have.scope !== scope) {
    const last = recalled(scope);
    store.set({ releasePages: last ? { scope, pages: applyPending(scope, last.pages), sitewide: last.sitewide, at: null, loading: true, recalled: true } : { scope, pages: [], sitewide: 0, at: null, loading: true } });
  }
  const p = getApi()
    .releasePages(scope)
    .then((d) => {
      if (store.get().scope !== scope) return;
      remember(scope, d.pages, d.sitewide);
      store.set({ releasePages: { scope, pages: applyPending(scope, d.pages), sitewide: d.sitewide, at, loading: false } });
    })
    .catch(() => {
      const cur = store.get().releasePages;
      if (cur?.scope === scope) store.set({ releasePages: { ...cur, loading: false, at } });
    })
    .finally(() => {
      if (reading === p) reading = null;
    });
  reading = p;
  return p;
}

// Writes go one at a time, in order; until each lands, a read keeps it applied.
const pending: { scope: string; add: string[]; remove: string[]; order?: string[] }[] = [];
let writing: Promise<unknown> = Promise.resolve();

function applyPending(scope: string, pages: ReleasePage[]): ReleasePage[] {
  let out = pages;
  for (const w of pending) if (w.scope === scope) out = w.order ? arrangeList(out, w.order) : applyChange(out, w.add, w.remove);
  return out;
}

function change(add: string[], remove: string[]): void {
  const s = store.get();
  const cur = s.releasePages;
  if (!gathers(s) || !cur) return;
  const scope = cur.scope;
  const a = add.map(normalizePath);
  const r = remove.map(normalizePath);
  const w = { scope, add: a, remove: r };
  pending.push(w);
  store.set({ releasePages: { ...cur, pages: applyChange(cur.pages, a, r) } });
  const name = s.session?.release?.name ?? "the release";
  announce(a.length ? `Added ${a.length === 1 ? a[0] : `${a.length} pages`} to ${name}.` : `Took ${r.length === 1 ? r[0] : `${r.length} pages`} out of ${name}.`);
  writing = writing.then(() =>
    getApi()
      .keepPages(scope, { add: a, remove: r })
      .catch((error: unknown) => {
        notify(`${a.length ? "Couldn’t add that page" : "Couldn’t take that page out"}: ${error instanceof Error ? error.message : "the server didn’t answer"}`);
        return true;
      })
      .then((failed) => {
        pending.splice(pending.indexOf(w), 1);
        // A refusal: the list as the server has it.
        if (failed === true) return loadReleasePages(true);
      }),
  );
}

/** Move a page one place left or right among the release's pages: shown at once, committed behind. */
export function movePage(path: string, by: -1 | 1): void {
  const s = store.get();
  const cur = s.releasePages;
  if (!gathers(s) || !cur) return;
  // The order as shown, with any page a comment just brought in.
  const shown = releaseList(cur, s.threads).map((p) => p.path);
  const from = shown.indexOf(normalizePath(path));
  const to = from + by;
  if (from < 0 || to < 0 || to >= shown.length) return;
  [shown[from], shown[to]] = [shown[to]!, shown[from]!];
  const scope = cur.scope;
  const w = { scope, add: [], remove: [], order: shown };
  pending.push(w);
  store.set({ releasePages: { ...cur, pages: arrangeList(cur.pages, shown) } });
  announce(`Moved ${path} ${by < 0 ? "left" : "right"}.`);
  writing = writing.then(() =>
    getApi()
      .keepPages(scope, { order: shown })
      .catch((error: unknown) => {
        notify(`Couldn’t move that page: ${error instanceof Error ? error.message : "the server didn’t answer"}`);
        return true;
      })
      .then((failed) => {
        pending.splice(pending.indexOf(w), 1);
        if (failed === true) return loadReleasePages(true);
      }),
  );
}

export function addToRelease(paths: string[]): void {
  if (paths.length) change(paths, []);
}

export function removeFromRelease(paths: string[]): void {
  if (paths.length) change([], paths);
}

/** The active release's pages, read when the release or its changes change (and once per mount, for anyone else's additions). */
export function useReleasePages(): { pages: ReleasePage[]; sitewide: number; loading: boolean; on: boolean } {
  const rp = useApp((s) => s.releasePages);
  const threads = useApp((s) => s.threads);
  const on = useApp((s) => gathers(s));
  const scope = useApp((s) => s.scope);
  const changed = useApp((s) => s.session?.changed ?? null);
  useEffect(() => {
    void loadReleasePages();
  }, [on, scope, changed]);
  useEffect(() => {
    void loadReleasePages(true);
  }, []);
  const pages = useMemo(() => (on && rp?.scope === scope ? releaseList(rp, threads) : []), [on, rp, threads, scope]);
  return { pages, sitewide: on && rp?.scope === scope ? rp.sitewide : 0, loading: on && (!rp || rp.scope !== scope || (rp.loading && rp.at === null && !rp.recalled)), on };
}
