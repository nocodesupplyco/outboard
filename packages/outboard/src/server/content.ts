// The site's content for search and the navigator (contracts §6): the
// pages Outboard read (site.ts) and, on a corpus site, Outboard Data's entries,
// globals, claims and assets — each with the page that shows it, worked
// out from the routes manifest or from the field annotations the crawl saw.

import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type CorpusFiles, diskFiles, type Entry, entryText, entryTitle, type GlobalRecord, type OutboardData, openData, snapshotFiles } from "@nocodesupplyco/outboard-data";
import { fold, type SitePage, snippets, wordAt } from "./site.js";
import { type RepoStore, workingTreeIs } from "./store.js";
import type { ContentIndex, IndexItem, SearchHit } from "./types.js";
import type { GatedPage } from "./ui.js";
import { ownPath } from "./own.js";

export type { ContentIndex, IndexItem, ItemKind, SearchHit } from "./types.js";

/** Where the corpus is, when the site has one: the option, else
 *  OUTBOARD_CORPUS_ROOT, else `<repo>/outboard/content` when it holds a corpus.config.json. */
export function resolveCorpusRoot(option: string | undefined, repoRoot: string | null): string | null {
  const base = repoRoot ?? process.cwd();
  const raw = option ?? process.env.OUTBOARD_CORPUS_ROOT;
  if (raw) {
    const abs = isAbsolute(raw) ? raw : resolve(base, raw);
    return existsSync(join(abs, "corpus.config.json")) ? abs : null;
  }
  const conventional = join(base, "outboard/content");
  return existsSync(join(conventional, "corpus.config.json")) ? conventional : null;
}

/** The corpus as one branch holds it: Outboard Data's read of it, and each
 *  file's text by corpus-relative path, for a write to start from. */
export interface CorpusView {
  readonly data: OutboardData;
  text(file: string): string | null;
  /** The files it was read from, corpus-relative. */
  readonly files: CorpusFiles;
}

const CORPUS_FILE = /\.(json|md)$/;

/** `fn` over `items`, sixteen at a time. */
async function inBatches<T>(items: T[], fn: (item: T) => Promise<void>, size = 16): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

export class Corpus {
  private local: { at: number; view: CorpusView } | null = null;
  private branches = new Map<string, { version: string; view: CorpusView; ids: Set<string> }>();
  /** Corpus text by content id, shared by every kept branch view. */
  private texts = new Map<string, string>();

  /** `root` is absolute; `repoPath` is the same directory relative to the
   *  repository, for commits; `skip`, a repo path inside it that isn't
   *  content (Outboard's own folder). */
  constructor(
    readonly root: string,
    readonly repoPath: string | null,
    private readonly skip: string | null = null,
  ) {}

  static at(root: string, repoRoot: string | null, skip: string | null = null): Corpus {
    const rel = repoRoot ? relative(repoRoot, root).split("\\").join("/") : null;
    return new Corpus(root, rel !== null && !rel.startsWith("..") && !isAbsolute(rel) ? rel : null, skip);
  }

  /** On a deployment without a checkout: the corpus at `option` — a
   *  repository path, or an absolute one inside `repoRoot` — or at `outboard/`,
   *  when the default branch holds its corpus.config.json; read only
   *  through the store. */
  static async inStore(store: RepoStore, option: string | undefined, repoRoot: string | null, skip: string | null = null): Promise<Corpus | null> {
    let rel = option ?? "outboard/content";
    if (isAbsolute(rel)) {
      if (!repoRoot) return null;
      rel = relative(repoRoot, rel).split("\\").join("/");
    }
    rel = rel.replace(/^(\.\/)+|^\/+|\/+$/g, "").replace(/^\.$/, "");
    if (rel.startsWith("..")) return null;
    const config = await store.read(await store.defaultBranch(), rel ? `${rel}/corpus.config.json` : "corpus.config.json").catch(() => null);
    return config ? new Corpus(`/${rel}`, rel, skip) : null;
  }

  /** The working tree's corpus (re-read at most once a second). */
  disk(): CorpusView {
    const now = Date.now();
    if (!this.local || now - this.local.at > 1000) {
      const files = diskFiles(this.root);
      this.local = { at: now, view: { data: openData({ root: this.root, files }), text: (file) => files.read(file), files } };
    }
    return this.local.view;
  }

  /** The corpus on `branch`: the working tree when the store has that
   *  branch checked out (or the corpus is outside the repository), else the
   *  branch's own files read through the store — on a hosted site, never
   *  the deployment's copy — kept until the branch's corpus changes. */
  async on(store: RepoStore, branch: string): Promise<CorpusView> {
    if (this.repoPath === null || (await workingTreeIs(store, branch))) return this.disk();
    const version = (await store.version?.(branch, this.repoPath)) ?? null;
    const kept = this.branches.get(branch);
    if (kept && version !== null && kept.version === version) return kept.view;
    const prefix = this.repoPath === "" ? "" : `${this.repoPath}/`;
    const skip = this.skip;
    const wanted = (p: string) => CORPUS_FILE.test(p) && (skip === null || !ownPath(skip, p));
    const decoder = new TextDecoder();
    const texts = new Map<string, string>();
    // By content id where the store gives one: a file another draft
    // (or the live site) already holds is shared, so a new draft reads only
    // the files it changed, and drafts share one copy of the same text.
    const ids = (await store.ids?.(branch, this.repoPath)) ?? null;
    const held = new Set<string>();
    if (ids) {
      const paths = [...ids.keys()].filter(wanted);
      // Taken now, before any await: another read may prune the shared map meanwhile.
      const got = new Map<string, string>();
      const missing: string[] = [];
      for (const path of paths) {
        const id = ids.get(path)!;
        const text = this.texts.get(id);
        if (text !== undefined) got.set(id, text);
        else missing.push(path);
      }
      if (missing.length) await store.prefetch?.(branch, missing);
      await inBatches(missing, async (path) => {
        const bytes = await store.read(branch, path);
        if (!bytes) return;
        const text = decoder.decode(bytes);
        got.set(ids.get(path)!, text);
        this.texts.set(ids.get(path)!, text);
      });
      for (const path of paths) {
        const id = ids.get(path)!;
        const text = got.get(id);
        if (text === undefined) continue;
        texts.set(path.slice(prefix.length), text);
        held.add(id);
      }
    } else {
      const paths = (await store.tree(branch, this.repoPath)).filter(wanted);
      await store.prefetch?.(branch, paths);
      await inBatches(paths, async (path) => {
        const bytes = await store.read(branch, path);
        if (bytes) texts.set(path.slice(prefix.length), decoder.decode(bytes));
      });
    }
    const files = snapshotFiles(texts);
    const view: CorpusView = { data: openData({ root: this.root, files }), text: (file) => files.read(file), files };
    if (version !== null) {
      this.branches.set(branch, { version, view, ids: held });
      // A draft's preview reads its corpus by commit: the newest few.
      if (this.branches.size > 16) this.branches.delete(this.branches.keys().next().value!);
    }
    if (ids) {
      // Keep only the text some kept view still shows.
      const live = new Set<string>();
      for (const kept of this.branches.values()) for (const id of kept.ids) live.add(id);
      for (const id of this.texts.keys()) if (!live.has(id)) this.texts.delete(id);
    }
    return view;
  }

  /** `view` with some files as they were elsewhere — another commit's text, or null where there was none. */
  patched(view: CorpusView, texts: ReadonlyMap<string, string | null>): CorpusView {
    const files: CorpusFiles = {
      read: (rel) => (texts.has(rel) ? texts.get(rel)! : view.files.read(rel)),
      list: (rel) => {
        const names = new Set(view.files.list(rel) ?? []);
        const dir = rel === "" ? "" : `${rel.replace(/\/+$/, "")}/`;
        for (const [path, text] of texts) {
          if (!path.startsWith(dir)) continue;
          const name = path.slice(dir.length).split("/")[0]!;
          // A file that wasn't there yet: its name only goes when nothing else under it remains.
          if (text !== null) names.add(name);
          else if (!path.slice(dir.length).includes("/")) names.delete(name);
        }
        return names.size || view.files.list(rel) ? [...names] : null;
      },
    };
    return { data: openData({ root: this.root, files }), text: (file) => files.read(file), files };
  }

  /** A repository path as the corpus names it; null outside the corpus or inside Outboard's own folder. */
  rel(repoPath: string): string | null {
    if (this.repoPath === null) return null;
    if (this.skip !== null && ownPath(this.skip, repoPath)) return null;
    if (this.repoPath === "") return repoPath;
    return repoPath.startsWith(`${this.repoPath}/`) ? repoPath.slice(this.repoPath.length + 1) : null;
  }

  /** Whether a repository path is Outboard's own (threads, users, releases). */
  isOutboard(repoPath: string): boolean {
    return this.skip !== null && ownPath(this.skip, repoPath);
  }

  /** Forget what was read: a write just landed. */
  refresh(): void {
    this.local = null;
    // Text kept by content id can't go stale, so it stays.
    this.branches.clear();
  }
}

/** A display title and the readable text of an entry or a global: Outboard Data's own rules. */
export const titleOf = (item: Entry | GlobalRecord): string => entryTitle(item);
export const textOf = (item: Entry | GlobalRecord, data: OutboardData): string => entryText(item, data);

function pagesShowing(pages: SitePage[]): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const p of pages) for (const id of p.entries) by.set(id, [...(by.get(id) ?? []), p.path]);
  return by;
}

/** The one page that shows an entry: the routes manifest's, else the only
 *  crawled page with its fields, else the one whose path ends in its slug. */
function pathFor(id: string, slug: string, data: OutboardData | null, showing: Map<string, string[]>): string | undefined {
  const routes = data?.routes().filter((r) => r.entries.includes(id)) ?? [];
  if (routes.length === 1) return routes[0]!.path;
  const seen = showing.get(id) ?? [];
  if (seen.length === 1) return seen[0];
  const bySlug = seen.find((p) => p.split("/").pop() === slug) ?? (slug === "home" || slug === "index" ? seen.find((p) => p === "/") : undefined);
  return bySlug;
}

/** The tail most page titles share — " · Meridian", " | Acme" — so lists can show "Pricing", not "Pricing · Meridian". */
export function titleSuffix(titles: string[]): string {
  const counts = new Map<string, number>();
  for (const t of titles) {
    const m = /(\s[·|–—-]\s[^·|–—]+)$/.exec(t);
    if (m) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1);
  }
  let best = "";
  let n = 0;
  for (const [tail, c] of counts) if (c > n) [best, n] = [tail, c];
  return titles.length >= 2 && n >= Math.ceil(titles.length / 2) ? best : "";
}

const shorten = (title: string, suffix: string) => (suffix && title.endsWith(suffix) && title.length > suffix.length ? title.slice(0, -suffix.length) : title);

/** What Outboard calls a page: its own label when it gives one, else its title without the shared suffix. */
const pageName = (p: SitePage, suffix: string) => p.label ?? shorten(p.title, suffix);

/** "Page content" for the built-in collection (the site's pages are listed beside it), else its label or its name, capitalised. */
function collectionLabel(data: OutboardData, name: string): string {
  if (name === "pages" && !data.collection(name)?.label) return "Page content";
  const label = data.collection(name)?.label ?? name;
  return label === name ? name.charAt(0).toUpperCase() + name.slice(1) : label;
}

/** The index of everything Content lists; `gated` adds the pages behind Outboard's sign-in that the crawl can't read. */
export function buildIndex(pages: SitePage[], data: OutboardData | null, gated: GatedPage[] = []): ContentIndex {
  const suffix = titleSuffix(pages.map((p) => p.title));
  const behind = new Set(gated.map((g) => g.path));
  const pageItems: IndexItem[] = pages.filter((p) => !behind.has(p.path)).map((p) => ({ kind: "page", id: p.path, title: pageName(p, suffix), path: p.path }));
  for (const g of gated) pageItems.push({ kind: "page", id: g.path, title: g.title, path: g.path, gated: true });
  if (!data) return { pages: pageItems, corpus: null };
  const showing = pagesShowing(pages);
  const items: IndexItem[] = [];
  const collections: { name: string; label: string; count: number }[] = [];
  for (const name of data.collections()) {
    const entries = data.entries(name);
    const label = collectionLabel(data, name);
    collections.push({ name, label, count: entries.length });
    for (const e of entries) {
      const path = pathFor(e.id, e.slug, data, showing);
      items.push({ kind: "entry", id: e.id, title: titleOf(e), detail: path ? `${label} · ${path}` : label, ...(path ? { path } : {}) });
    }
  }
  for (const name of data.globals()) {
    const g = data.globalRecord(name);
    if (g) items.push({ kind: "global", id: g.id, title: titleOf(g), detail: "Global" });
  }
  for (const c of data.claims()) {
    const value = data.claimValue(c.id);
    items.push({ kind: "claim", id: c.id, title: c.statement, ...(value !== null && String(value) !== c.statement ? { detail: String(value) } : {}) });
  }
  for (const a of data.assets()) items.push({ kind: "asset", id: a.id, title: a.alt || a.id, detail: data.assetUrl(a.id) ?? a.id });
  return { pages: pageItems, corpus: { collections, items } };
}

/** Everywhere the words appear: in page text, entries, globals and claims. */
export function searchContent(q: string, pages: SitePage[], data: OutboardData | null, limit = 40): SearchHit[] {
  const query = q.trim();
  if (query.length < 2) return [];
  const needle = fold(query);
  const hits: SearchHit[] = [];
  const push = (item: IndexItem, text: string) => {
    const found = snippets(text, query, 1);
    if (found.length === 0) return;
    let count = 0;
    const hay = fold(text);
    for (let i = wordAt(hay, needle, 0); i !== -1; i = wordAt(hay, needle, i + needle.length)) count++;
    hits.push({ ...item, snippet: found[0]!.text, match: found[0]!.match, count });
  };
  const suffix = titleSuffix(pages.map((p) => p.title));
  for (const p of pages) push({ kind: "page", id: p.path, title: pageName(p, suffix), path: p.path }, p.text);
  if (data) {
    const showing = pagesShowing(pages);
    for (const name of data.collections()) {
      for (const e of data.entries(name)) {
        const path = pathFor(e.id, e.slug, data, showing);
        const label = collectionLabel(data, name);
        push({ kind: "entry", id: e.id, title: titleOf(e), detail: path ? `${label} · ${path}` : label, ...(path ? { path } : {}) }, textOf(e, data));
      }
    }
    for (const name of data.globals()) {
      const g = data.globalRecord(name);
      if (g) push({ kind: "global", id: g.id, title: titleOf(g), detail: "Global" }, textOf(g, data));
    }
    for (const c of data.claims()) {
      const value = data.claimValue(c.id);
      push({ kind: "claim", id: c.id, title: c.statement, ...(value !== null && String(value) !== c.statement ? { detail: String(value) } : {}) }, `${c.statement} ${value ?? ""}`);
    }
  }
  return hits.sort((a, b) => b.count - a.count).slice(0, limit);
}
