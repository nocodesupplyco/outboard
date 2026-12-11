import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ZodType } from "zod";
import {
  type AssetIndex,
  AssetIndexSchema,
  type ClaimsRegistry,
  ClaimsRegistrySchema,
  COLLECTION_NAME,
  type CollectionDoc,
  CollectionDocSchema,
  type ContentDoc,
  ContentDocSchema,
  ENTRY_SLUG,
  GLOBAL_NAME,
  GLOBALS_PREFIX,
  GlobalDocSchema,
  type NavDoc,
  NavDocSchema,
  PAGES_COLLECTION,
  RESERVED_COLLECTIONS,
  type RoutesDoc,
  RoutesDocSchema,
} from "@nocodesupplyco/outboard-schema";
import { FrontmatterError, parseMarkdownEntry } from "./markdown.js";

/** A problem met while reading — the validator's Finding shape, so the
 *  validator reports it as one of its own. */
export interface Problem {
  severity: "error" | "warning";
  rule: string;
  /** Corpus-relative file. */
  file: string;
  path?: string;
  message: string;
}

interface EntryBase {
  /** `<collection>/<slug>` — `pages/pricing`, `posts/hello-world`. */
  id: string;
  collection: string;
  /** The id within its collection: the file's or the page directory's name. */
  slug: string;
  /** Corpus-relative path of the file the entry is. */
  file: string;
  /** The file's text as read, which a write edits in place so the rest of
   *  the file — formatting, comments, key order — is left as it was. */
  source?: string;
}

/** A page: `pages/<slug>/content.json`, the built-in `pages` collection. */
export interface PageEntry extends EntryBase {
  kind: "page";
  data: ContentDoc;
}

/** `collections/<name>/<slug>.md`: frontmatter as `data`, the Markdown as `body`. */
export interface MarkdownEntry extends EntryBase {
  kind: "markdown";
  data: Record<string, unknown>;
  body: string;
}

/** `collections/<name>/<slug>.json`: structured data. */
export interface JsonEntry extends EntryBase {
  kind: "json";
  data: Record<string, unknown>;
}

export type Entry = PageEntry | MarkdownEntry | JsonEntry;

export interface CollectionInfo {
  name: string;
  /** Its `collection.json`, when it has one. */
  doc: CollectionDoc | null;
  /** Corpus-relative directory: `pages` or `collections/<name>`. */
  dir: string;
  entries: Entry[];
}

export interface GlobalRecord {
  /** `footer`, or a navigation's id (`nav.main`). */
  name: string;
  /** `globals/<name>`. */
  id: string;
  file: string;
  /** The record's fields, `$schema` left out. */
  data: Record<string, unknown>;
  /** The file's text as read (see EntryBase). */
  source?: string;
}

export interface CorpusContent {
  root: string;
  collections: Map<string, CollectionInfo>;
  claims: ClaimsRegistry | null;
  assets: AssetIndex | null;
  globals: Map<string, GlobalRecord>;
  routes: RoutesDoc | null;
  problems: Problem[];
}

/** What the reader needs of a corpus directory, by corpus-relative path:
 *  the disk by default (`diskFiles`), or any snapshot of the files — a
 *  branch read through git, a test's fixtures (`snapshotFiles`). */
export interface CorpusFiles {
  /** A file's text; null when there is no file there. */
  read(rel: string): string | null;
  /** The names directly inside a directory; null when it isn't one. */
  list(rel: string): string[] | null;
}

/** The corpus directory on disk. */
export function diskFiles(root: string): CorpusFiles {
  return {
    read(rel) {
      const p = join(root, rel);
      return existsSync(p) && !statSync(p).isDirectory() ? readFileSync(p, "utf8") : null;
    },
    list(rel) {
      const p = join(root, rel);
      return existsSync(p) && statSync(p).isDirectory() ? readdirSync(p) : null;
    },
  };
}

/** Files held in memory, by corpus-relative path (`pages/home/content.json`); directories are implied by the paths. */
export function snapshotFiles(files: ReadonlyMap<string, string>): CorpusFiles {
  const norm = (rel: string) => rel.replace(/\\/g, "/").replace(/^\.?\/+|\/+$/g, "").replace(/^\.$/, "");
  const dirs = new Map<string, Set<string>>([["", new Set()]]);
  const texts = new Map<string, string>();
  for (const [raw, text] of files) {
    const path = norm(raw);
    texts.set(path, text);
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      let names = dirs.get(dir);
      if (!names) dirs.set(dir, (names = new Set()));
      names.add(parts[i]!);
    }
  }
  return {
    read: (rel) => texts.get(norm(rel)) ?? null,
    list: (rel) => {
      const names = dirs.get(norm(rel));
      return names ? [...names] : null;
    },
  };
}

/** Read the corpus's content model: pages, collections, claims, assets,
 *  globals (and the navigations, as globals), and the routes manifest —
 *  from disk at `root`, or from `files`. Never throws on bad content — what
 *  cannot be read is left out and reported in `problems`; the validator is
 *  the gate. */
export function readCorpusContent(root: string, files: CorpusFiles = diskFiles(root)): CorpusContent {
  const problems: Problem[] = [];
  const problem = (rule: string, file: string, message: string, path?: string, severity: Problem["severity"] = "error") =>
    problems.push({ severity, rule, file, message, ...(path !== undefined ? { path } : {}) });
  const isDir = (rel: string): boolean => files.list(rel) !== null;
  const names = (rel: string): string[] => [...(files.list(rel) ?? [])].sort();

  // Each JSON file's text by path, for the entries' `source`.
  const texts = new Map<string, string>();
  function readJson(rel: string, text: string | null = files.read(rel)): unknown {
    try {
      if (text === null) throw new Error("the file is missing");
      texts.set(rel, text);
      return JSON.parse(text);
    } catch (err) {
      problem("schema/parse", rel, `invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }
  /** A JSON document checked against its schema; null when the file is absent or doesn't fit. */
  function readDoc<T>(schema: ZodType<T>, rel: string): T | null {
    const text = files.read(rel);
    if (text === null) return null;
    const raw = readJson(rel, text);
    if (raw === undefined) return null;
    const result = schema.safeParse(raw);
    if (!result.success) {
      for (const issue of result.error.issues) problem("schema/parse", rel, issue.message, issue.path.map(String).join(".") || undefined);
      return null;
    }
    // Validated, not rebuilt: the file's own object keeps the file's key
    // order (a schema parse would reorder it), so a writer keeps it too.
    return raw as T;
  }

  const collections = new Map<string, CollectionInfo>();

  // --- pages: the built-in collection ------------------------------------
  const pages: Entry[] = [];
  if (isDir("pages")) {
    for (const slug of names("pages")) {
      const rel = `pages/${slug}/content.json`;
      if (!isDir(`pages/${slug}`)) continue;
      const content = readDoc(ContentDocSchema, rel);
      if (content) pages.push({ kind: "page", id: `${PAGES_COLLECTION}/${slug}`, collection: PAGES_COLLECTION, slug, file: rel, source: texts.get(rel)!, data: content });
    }
  }
  collections.set(PAGES_COLLECTION, { name: PAGES_COLLECTION, doc: null, dir: "pages", entries: pages });

  // --- collections/<name>/ -----------------------------------------------
  if (isDir("collections")) {
    for (const name of names("collections")) {
      const dir = `collections/${name}`;
      if (!isDir(dir)) continue;
      if (!COLLECTION_NAME.test(name)) {
        problem("collections/name", dir, `collection name "${name}" must be lowercase words joined by hyphens`);
        continue;
      }
      if ((RESERVED_COLLECTIONS as readonly string[]).includes(name)) {
        problem("collections/name", dir, `"${name}" is reserved (${name === PAGES_COLLECTION ? "pages live in pages/<slug>/content.json" : "globals live in globals/<name>.json"})`);
        continue;
      }
      const doc = readDoc(CollectionDocSchema, `${dir}/collection.json`);
      const entries: Entry[] = [];
      const seen = new Map<string, string>();
      for (const fileName of names(dir)) {
        if (fileName === "collection.json" || fileName.startsWith(".")) continue;
        const rel = `${dir}/${fileName}`;
        const ext = fileName.endsWith(".md") ? ".md" : fileName.endsWith(".json") ? ".json" : null;
        if (ext === null || isDir(rel)) {
          problem("collections/file-kind", rel, "a collection holds <id>.md and <id>.json entries (and collection.json); this file is not read", undefined, "warning");
          continue;
        }
        const slug = fileName.slice(0, -ext.length);
        if (!ENTRY_SLUG.test(slug)) {
          problem("collections/entry-name", rel, `entry id "${slug}" must be lowercase words joined by hyphens (dots separate levels)`);
          continue;
        }
        const other = seen.get(slug);
        if (other !== undefined) {
          problem("collections/duplicate-id", rel, `${name}/${slug} is both ${other} and ${fileName}; an entry is one file`);
          continue;
        }
        seen.set(slug, fileName);
        const id = `${name}/${slug}`;
        if (ext === ".md") {
          try {
            const source = files.read(rel) ?? "";
            const parsed = parseMarkdownEntry(source);
            entries.push({ kind: "markdown", id, collection: name, slug, file: rel, source, data: parsed.data, body: parsed.body });
          } catch (err) {
            if (!(err instanceof FrontmatterError)) throw err;
            problem("collections/frontmatter", rel, `frontmatter does not parse: ${err.message}`);
          }
        } else {
          const raw = readJson(rel);
          if (raw === undefined) continue;
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
            problem("collections/json-object", rel, "a JSON entry is an object of fields");
            continue;
          }
          entries.push({ kind: "json", id, collection: name, slug, file: rel, source: texts.get(rel)!, data: raw as Record<string, unknown> });
        }
      }
      collections.set(name, { name, doc, dir, entries });
    }
  }

  // --- claims, assets ----------------------------------------------------
  const claims = readDoc(ClaimsRegistrySchema, "claims/claims.json");
  const assets = readDoc(AssetIndexSchema, "assets/assets.json");

  // --- globals, and the navigations as globals ---------------------------
  const globals = new Map<string, GlobalRecord>();
  if (isDir("globals")) {
    for (const fileName of names("globals")) {
      const rel = `globals/${fileName}`;
      if (!fileName.endsWith(".json")) {
        if (!fileName.startsWith(".")) problem("globals/file-kind", rel, "globals are <name>.json files; this one is not read", undefined, "warning");
        continue;
      }
      const name = fileName.slice(0, -".json".length);
      if (!GLOBAL_NAME.test(name)) {
        problem("globals/name", rel, `global name "${name}" must be lowercase words joined by hyphens`);
        continue;
      }
      const doc = readDoc(GlobalDocSchema, rel);
      if (!doc) continue;
      const { $schema: _schema, ...data } = doc;
      globals.set(name, { name, id: `${GLOBALS_PREFIX}/${name}`, file: rel, source: texts.get(rel)!, data });
    }
  }
  if (isDir("nav")) {
    for (const fileName of names("nav")) {
      if (!fileName.endsWith(".json")) continue;
      const rel = `nav/${fileName}`;
      const nav: NavDoc | null = readDoc(NavDocSchema, rel);
      if (!nav) continue;
      const { $schema: _schema, ...data } = nav;
      globals.set(nav.id, { name: nav.id, id: `${GLOBALS_PREFIX}/${nav.id}`, file: rel, source: texts.get(rel)!, data });
    }
  }

  // --- the routes manifest (optional) ------------------------------------
  const routes = readDoc(RoutesDocSchema, "routes.json");

  return { root, collections, claims, assets, globals, routes, problems };
}
