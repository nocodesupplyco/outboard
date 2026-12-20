// A site's own Markdown, as collections: on a site that keeps its
// posts where its framework reads them (`src/content/blog/*.md`, a docs
// folder), outboard.json's `collections` names those folders, and the content
// editor opens each file as an entry — its frontmatter as typed fields
// (fields.ts), its body in the block editor — and saves it back to the same
// file, the YAML as written. No corpus and no content model of Outboard's:
// the files stay the site's, where its build finds them.

import { type MarkdownEntry, entryFileText, parseMarkdownEntry } from "@nocodesupplyco/outboard-data";
import { createHash } from "node:crypto";
import { applyTypedFields, type FieldOptions, typedFields, withSuggestions } from "./fields.js";
import { HttpError } from "./service.js";
import { fold, snippets, wordAt } from "./site.js";
import { type RepoStore, workingTreeIs } from "./store.js";
import type { EntryDoc, EntryView, IndexItem, SearchHit } from "./types.js";
import type { SiteCollection } from "./collection-config.js";

export { parseCollections, type SiteCollection } from "./collection-config.js";

const FILE = /\.(?:md|mdx|markdown)$/i;
const MAX_ENTRIES = 5000;

/** One Markdown file of a collection, read. */
export interface SiteEntry {
  /** `<collection>/<slug>`. */
  id: string;
  collection: string;
  /** The file's path under the collection's folder, extension left off: `hello`, `2024/launch`. */
  slug: string;
  /** Repo-relative. */
  file: string;
  source: string;
  data: Record<string, unknown>;
  body: string;
  /** Why its frontmatter couldn't be read, when it couldn't: it lists, and opens read-only. */
  broken?: string;
}

const versionOf = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 16);

function titleOf(e: SiteEntry): string {
  for (const key of ["title", "name", "heading"]) {
    const v = e.data[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  const heading = /^#\s+(.+)$/m.exec(e.body)?.[1]?.trim();
  if (heading) return heading;
  const last = e.slug.split("/").pop()!;
  const words = last.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const pathOf = (c: SiteCollection, e: SiteEntry): string | undefined => {
  if (!c.route) return undefined;
  // An index file is its folder's page: `guides/index` is at `guides`.
  const slug = e.slug.replace(/(?:^|\/)index$/, "");
  const path = c.route.replace(":slug", slug).replace(/\/{2,}/g, "/");
  return path.length > 1 ? path.replace(/\/$/, "") : path;
};

/** A site's own collections, read through the store by branch and kept until the folder changes. */
export class SiteCollections {
  private kept = new Map<string, { version: string | null; at: number; entries: SiteEntry[] }>();

  constructor(readonly list: SiteCollection[]) {}

  get any(): boolean {
    return this.list.length > 0;
  }

  named(name: string): SiteCollection | undefined {
    return this.list.find((c) => c.name === name);
  }

  /** The collection an entry id belongs to, when it is one of these. */
  of(id: string): SiteCollection | undefined {
    const slash = id.indexOf("/");
    return slash > 0 ? this.named(id.slice(0, slash)) : undefined;
  }

  refresh(): void {
    this.kept.clear();
  }

  /** A collection's entries on `branch`, A to Z by file. */
  async entries(store: RepoStore, branch: string, c: SiteCollection): Promise<SiteEntry[]> {
    const key = `${branch}\u0000${c.name}\u0000${c.path}`;
    const local = await workingTreeIs(store, branch);
    const version = local ? null : ((await store.version?.(branch, c.path)) ?? null);
    const kept = this.kept.get(key);
    // A checkout is read again after a second (someone may be typing in it); a branch when its folder changes.
    if (kept && (version !== null ? kept.version === version : Date.now() - kept.at < 1000)) return kept.entries;
    const prefix = `${c.path}/`;
    const paths = (await store.tree(branch, c.path)).filter((p) => p.startsWith(prefix) && FILE.test(p)).slice(0, MAX_ENTRIES);
    await store.prefetch?.(branch, paths);
    const decoder = new TextDecoder();
    const entries: SiteEntry[] = [];
    for (let i = 0; i < paths.length; i += 16) {
      const read = await Promise.all(paths.slice(i, i + 16).map(async (file) => ({ file, bytes: await store.read(branch, file) })));
      for (const { file, bytes } of read) {
        if (!bytes) continue;
        const source = decoder.decode(bytes);
        const slug = file.slice(prefix.length).replace(FILE, "");
        const base = { id: `${c.name}/${slug}`, collection: c.name, slug, file, source };
        try {
          const parsed = parseMarkdownEntry(source);
          entries.push({ ...base, data: parsed.data, body: parsed.body });
        } catch (err) {
          entries.push({ ...base, data: {}, body: source, broken: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    this.kept.set(key, { version, at: Date.now(), entries });
    if (this.kept.size > 64) this.kept.delete(this.kept.keys().next().value!);
    return entries;
  }

  async all(store: RepoStore, branch: string): Promise<{ collection: SiteCollection; entries: SiteEntry[] }[]> {
    return Promise.all(this.list.map(async (collection) => ({ collection, entries: await this.entries(store, branch, collection).catch(() => []) })));
  }

  /** Every entry that reads, with its body: what the content check looks through (formatting.ts). */
  async bodies(store: RepoStore, branch: string): Promise<{ id: string; title: string; group: string; file: string; body: string; path?: string }[]> {
    const out: { id: string; title: string; group: string; file: string; body: string; path?: string }[] = [];
    for (const { collection: c, entries } of await this.all(store, branch)) {
      for (const e of entries) {
        if (e.broken) continue;
        const path = pathOf(c, e);
        out.push({ id: e.id, title: titleOf(e), group: c.label, file: e.file, body: e.body, ...(path ? { path } : {}) });
      }
    }
    return out;
  }

  /** What the Content panel lists: each collection, and its entries with the page that shows each. */
  async index(store: RepoStore, branch: string): Promise<{ collections: { name: string; label: string; count: number }[]; items: IndexItem[] }> {
    const collections: { name: string; label: string; count: number }[] = [];
    const items: IndexItem[] = [];
    for (const { collection: c, entries } of await this.all(store, branch)) {
      collections.push({ name: c.name, label: c.label, count: entries.length });
      for (const e of entries) {
        const path = pathOf(c, e);
        items.push({ kind: "entry", id: e.id, title: titleOf(e), detail: path ? `${c.label} · ${path}` : c.label, ...(path ? { path } : {}) });
      }
    }
    return { collections, items };
  }

  /** Where the words appear in these entries: their fields' text and their bodies. */
  async search(store: RepoStore, branch: string, q: string): Promise<SearchHit[]> {
    const query = q.trim();
    if (query.length < 2) return [];
    const needle = fold(query);
    const hits: SearchHit[] = [];
    for (const { collection: c, entries } of await this.all(store, branch)) {
      for (const e of entries) {
        const text = `${Object.values(e.data).flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === "string") : [])).join("\n")}\n${e.body}`;
        const found = snippets(text, query, 1);
        if (found.length === 0) continue;
        let count = 0;
        const hay = fold(text);
        for (let i = wordAt(hay, needle, 0); i !== -1; i = wordAt(hay, needle, i + needle.length)) count++;
        const path = pathOf(c, e);
        hits.push({ kind: "entry", id: e.id, title: titleOf(e), detail: path ? `${c.label} · ${path}` : c.label, ...(path ? { path } : {}), snippet: found[0]!.text, match: found[0]!.match, count });
      }
    }
    return hits;
  }

  private async find(store: RepoStore, branch: string, id: string): Promise<{ collection: SiteCollection; entry: SiteEntry; siblings: SiteEntry[] }> {
    const collection = this.of(id);
    if (!collection) throw new HttpError(404, `No entry ${id}.`);
    const entries = await this.entries(store, branch, collection);
    const entry = entries.find((e) => e.id === id);
    if (!entry) throw new HttpError(404, `No entry ${id}.`);
    return { collection, entry, siblings: entries.filter((e) => e !== entry) };
  }

  /** References name an entry by its slug, as a site's own frontmatter does; assets and claims are a corpus's, so plain text here. */
  private fields(collection: SiteCollection, entry: SiteEntry) {
    const opts: FieldOptions = { refs: "slug" };
    const specs = collection.fields && Object.fromEntries(Object.entries(collection.fields).map(([k, s]) => [k, s.type === "asset" || s.type === "claim" ? { ...s, type: "string" as const } : s.type === "list" && (s.of === "asset" || s.of === "claim") ? { ...s, of: "string" as const } : s]));
    return typedFields(entry.data, specs, opts);
  }

  /** An entry as the editor shows it. */
  async view(store: RepoStore, branch: string, id: string): Promise<EntryView> {
    const { collection, entry, siblings } = await this.find(store, branch, id);
    const path = pathOf(collection, entry);
    const doc: EntryDoc = { kind: "markdown", fields: withSuggestions(this.fields(collection, entry), siblings.map((s) => s.data)), body: entry.body };
    return {
      id,
      itemKind: "entry",
      title: titleOf(entry),
      file: entry.file,
      ...(path ? { path } : {}),
      version: versionOf(entry.source),
      doc,
      ...(entry.broken ? { readOnly: `Its frontmatter can’t be read (${entry.broken}). Fix the file, or ask an agent to.` } : {}),
    };
  }

  /** The file's new text after an edit, or a 409 when it changed since `version`. */
  async edit(store: RepoStore, branch: string, id: string, version: string, next: EntryDoc): Promise<{ file: string; text: string; message: string }> {
    const { collection, entry } = await this.find(store, branch, id);
    if (entry.broken) throw new HttpError(422, `Its frontmatter can’t be read (${entry.broken}).`);
    if (versionOf(entry.source) !== version) throw new HttpError(409, "Someone saved this since you opened it. Load their version, then make your change again.");
    if (next.kind !== "markdown") throw new HttpError(400, "That edit doesn’t fit this entry.");
    const { data, changed } = applyTypedFields(entry.data, this.fields(collection, entry), next.fields);
    const body = typeof next.body === "string" ? next.body : entry.body;
    const as: MarkdownEntry = { kind: "markdown", id, collection: collection.name, slug: entry.slug, file: entry.file, data: entry.data, body: entry.body, source: entry.source } as MarkdownEntry;
    // Nothing changed in a part: that part of the file stays byte for byte.
    const text = changed.length === 0 && body === entry.body ? entry.source : entryFileText(as, { data, body });
    return { file: entry.file, text, message: changed.length === 1 && body === entry.body ? `Edit ${id} · ${changed[0]}` : `Edit ${id}` };
  }
}
