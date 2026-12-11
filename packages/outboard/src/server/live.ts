// The page as its release holds it now, before its build does. A
// hosted page is a build of one commit; every content change since — a
// save, a teammate's, Claude's — is listed here as each entry before and
// after, and the overlay of every signed-in viewer shows it in place with
// the same swaps a save makes on its own page (overlay/inplace.ts).
// Its build takes over when it lands. One answer serves every viewer: it is
// kept by the build's commit and the release's head, so a poll costs a
// cached ref lookup until something changes.

import type { Corpus, CorpusView } from "./content.js";
import { entryView } from "./entries.js";
import type { RepoStore } from "./store.js";
import type { EntryDoc, LiveChanges, LiveEntry } from "./types.js";

const kept = new Map<string, Promise<LiveChanges>>();
const KEEP = 64;

/** What the release changed in the corpus since `from` (the build's commit). */
export async function liveChanges(store: RepoStore, corpus: Corpus, branch: string, from: string): Promise<LiveChanges> {
  if (corpus.repoPath === null) return { version: null, entries: [], code: false };
  const version = (await store.head?.(branch)) ?? (await store.version?.(branch, corpus.repoPath)) ?? null;
  const key = version === null ? null : `${branch}\0${from}\0${version}`;
  const hit = key ? kept.get(key) : undefined;
  if (hit) return hit;
  const work = compute(store, corpus, branch, from, version);
  if (key) {
    kept.set(key, work);
    work.catch(() => kept.delete(key));
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  }
  return work;
}

async function compute(store: RepoStore, corpus: Corpus, branch: string, from: string, version: string | null): Promise<LiveChanges> {
  const changed = await store.changes(from, branch);
  const before = new Map<string, string | null>();
  let code = false;
  const decoder = new TextDecoder();
  await Promise.all(
    changed.map(async (f) => {
      const rel = corpus.rel(f.path);
      if (rel === null) {
        if (!corpus.isOutboard(f.path)) code = true;
        return;
      }
      if (!/\.(json|md)$/.test(rel)) return;
      const bytes = f.status === "added" ? null : await store.read(from, f.path);
      before.set(rel, bytes ? decoder.decode(bytes) : null);
    }),
  );
  if (before.size === 0) return { version, entries: [], code };
  const now = await corpus.on(store, branch);
  const then = corpus.patched(now, before);
  const ids = new Set<string>();
  for (const view of [then, now]) for (const id of idsIn(view, before)) ids.add(id);
  const entries: LiveEntry[] = [];
  for (const id of ids) {
    const a = docOf(then, id);
    const b = docOf(now, id);
    if (JSON.stringify(a) !== JSON.stringify(b)) entries.push({ id, before: a, after: b });
    // Changed where its document can't say — an attribute, a binding: only its build shows it.
    else if (JSON.stringify(recordOf(then, id)) !== JSON.stringify(recordOf(now, id))) entries.push({ id, before: a, after: b, build: true });
  }
  return { version, entries, code };
}

/** Every entry, global and claim the changed files hold. Assets are files: their builds show them. */
function idsIn(view: CorpusView, files: ReadonlyMap<string, unknown>): string[] {
  const data = view.data;
  const out: string[] = [];
  for (const c of data.collections()) for (const e of data.entries(c)) if (files.has(e.file)) out.push(e.id);
  for (const g of data.globals()) {
    const r = data.globalRecord(g);
    if (r && files.has(r.file)) out.push(r.id);
  }
  if (files.has("claims/claims.json")) for (const c of data.claims()) out.push(c.id);
  return out;
}

/** What the corpus stores for an entry or a global, whole. A claim's document is all a page shows of it. */
function recordOf(view: CorpusView, id: string): unknown {
  return view.data.find(id)?.data ?? null;
}

function docOf(view: CorpusView, id: string): EntryDoc | null {
  try {
    const doc = entryView(view, id).doc;
    // Where an entry is used, not what it says: the same before and after.
    return doc.kind === "asset" ? null : doc;
  } catch {
    return null;
  }
}
