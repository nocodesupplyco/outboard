// A claim's words carried into the text that cites it. A sentence
// that cites a claim keeps its own words, but its figure is
// the claim's: when the claim changes, every run citing it whose words hold
// the old statement, the old value or the old value's figure gets the new
// one, in the same commit as the claim, as the person. What holds none of
// them is left as written; the content check notes it.

import { type Entry, entryFileText, type GlobalRecord } from "@nocodesupplyco/outboard-data";
import { carryClaim, type ClaimWords } from "./claim-words.js";
import type { Corpus, CorpusView } from "./content.js";
import type { RepoStore } from "./store.js";

/** Every entry and global in the corpus. */
export function allRecords(view: CorpusView): (Entry | GlobalRecord)[] {
  const data = view.data;
  const entries = data.collections().flatMap((c) => data.entries(c));
  const globals = data.globals().flatMap((g) => data.globalRecord(g) ?? []);
  return [...entries, ...globals];
}

/** Runs citing `id` in a record's data, rewritten in a copy; null when none changed. */
function rewrite(data: unknown, id: string, before: ClaimWords, after: ClaimWords): { next: unknown; n: number } | null {
  let n = 0;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node !== "object" || node === null) return node;
    const rec = node as Record<string, unknown>;
    if (typeof rec.t === "string" && rec.claimRef === id) {
      const t = carryClaim(rec.t, before, after);
      if (t !== null) {
        n++;
        return { ...rec, t };
      }
      return rec;
    }
    return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, walk(v)]));
  };
  const next = walk(data);
  return n > 0 ? { next, n } : null;
}

/** The files whose words cite claim `id`, with the claim's change carried into them. */
export function claimCascade(view: CorpusView, id: string, before: ClaimWords, after: ClaimWords): { file: string; text: string; places: number }[] {
  if (before.statement === after.statement && before.value === after.value) return [];
  const out: { file: string; text: string; places: number }[] = [];
  for (const rec of allRecords(view)) {
    const done = rewrite(rec.data, id, before, after);
    if (!done) continue;
    const markdown = "kind" in rec && rec.kind === "markdown";
    out.push({ file: rec.file, text: entryFileText(rec, markdown ? { data: done.next, body: rec.body } : done.next), places: done.n });
  }
  return out;
}

/** The records that cite any of `ids`: in a run, an attribute, or `@claim.…` in Markdown. */
export function citing(view: CorpusView, ids: string[]): (Entry | GlobalRecord)[] {
  if (ids.length === 0) return [];
  return allRecords(view).filter((rec) => {
    const text = view.text(rec.file) ?? "";
    return ids.some((id) => text.includes(`"${id}"`) || text.includes(`@${id}`));
  });
}

/** The pages that show a claim changed between `base` and `branch`: through the entries citing it, and whether a global (on every page) does. */
export async function pagesCiting(corpus: Corpus, store: RepoStore, base: string, branch: string, byId: Map<string, { path?: string }>): Promise<{ paths: string[]; sitewide: boolean }> {
  const [was, now] = await Promise.all([corpus.on(store, base), corpus.on(store, branch)]);
  const words = (c: { statement: string; value?: unknown }) => JSON.stringify([c.statement, c.value ?? null]);
  const before = new Map(was.data.claims().map((c) => [c.id, words(c)]));
  const ids = now.data.claims().filter((c) => before.get(c.id) !== words(c)).map((c) => c.id);
  const paths = new Set<string>();
  let sitewide = false;
  for (const rec of citing(now, ids)) {
    if (!("kind" in rec)) sitewide = true;
    const path = byId.get(rec.id)?.path;
    if (path) paths.add(path);
  }
  return { paths: [...paths], sitewide };
}
