import { sep } from "node:path";
import type { Asset, Claim, ClaimValue, InlineRun, Route, RoutesDoc } from "@nocodesupplyco/outboard-schema";
import { isClaimRef } from "@nocodesupplyco/outboard-schema";
import { resolveClaimTokens, runsText, shownValue } from "./claims.js";
import { type CorpusContent, type CorpusFiles, type Entry, type GlobalRecord, type Problem, readCorpusContent } from "./read.js";
import { type RootOptions, corpusRoot } from "./root.js";
import { scopedCorpus } from "./scope.js";

/** Where a site serves the corpus's asset files — the base the
 *  corpus's `assets/` is mirrored into. */
export const ASSET_URL_BASE = "/_outboard/assets";

export interface OpenDataOptions extends RootOptions {
  /** The URL asset files are served under; default "/_outboard/assets". */
  assetBase?: string;
  /** Read these instead of the disk: a snapshot of the corpus directory
   *  (`snapshotFiles`), such as a branch read through git. */
  files?: CorpusFiles;
}

/**
 * The corpus as content: what any frontend reads, with or without
 * the component registry. Synchronous and read once — call `openData()`
 * again (it is cheap) to see what changed on disk.
 */
export class OutboardData {
  readonly root: string;
  /** What could not be read; the validator reports the same and more. */
  readonly problems: Problem[];
  private readonly content: CorpusContent;
  private readonly byId = new Map<string, Entry>();
  private readonly claimsById = new Map<string, Claim>();
  private readonly assetsById = new Map<string, Asset>();
  private readonly assetBase: string;

  constructor(content: CorpusContent, options: Pick<OpenDataOptions, "assetBase"> = {}) {
    this.content = content;
    this.root = content.root;
    this.problems = content.problems;
    this.assetBase = (options.assetBase ?? ASSET_URL_BASE).replace(/\/$/, "");
    for (const collection of content.collections.values()) for (const entry of collection.entries) this.byId.set(entry.id, entry);
    for (const claim of content.claims?.claims ?? []) if (!this.claimsById.has(claim.id)) this.claimsById.set(claim.id, claim);
    for (const asset of content.assets?.assets ?? []) if (!this.assetsById.has(asset.id)) this.assetsById.set(asset.id, asset);
  }

  /** Every collection's name: `pages` first, then `collections/*` by name. */
  collections(): string[] {
    return [...this.content.collections.keys()];
  }

  /** A collection's label and field declarations, when it has a collection.json. */
  collection(name: string): { name: string; label: string; fields: Record<string, unknown> | undefined } | null {
    const info = this.content.collections.get(name);
    if (!info) return null;
    return { name, label: info.doc?.label ?? name, fields: info.doc?.fields };
  }

  /** The entries of a collection, in file-name order; [] for an unknown one. */
  entries(collection: string): Entry[] {
    return [...(this.content.collections.get(collection)?.entries ?? [])];
  }

  /** An entry by id — `pages/pricing`, `posts/hello-world` — or null. */
  entry(id: string): Entry | null {
    return this.byId.get(id) ?? null;
  }

  /** An entry or a global by id — `pages/pricing`, `globals/footer`,
   *  `globals/nav.main`: whatever a field annotation's entry id names. */
  find(id: string): Entry | GlobalRecord | null {
    return this.byId.get(id) ?? this.globalById(id) ?? null;
  }

  claims(): Claim[] {
    return [...this.claimsById.values()];
  }

  claim(id: string): Claim | null {
    return this.claimsById.get(id) ?? null;
  }

  /** What a citation of the claim shows: its value, else its statement.
   *  Null when the registry has no such claim. */
  claimValue(id: string): ClaimValue | null {
    const claim = this.claimsById.get(id);
    return claim ? shownValue(claim) : null;
  }

  assets(): Asset[] {
    return [...this.assetsById.values()];
  }

  asset(id: string): Asset | null {
    return this.assetsById.get(id) ?? null;
  }

  /** The URL an asset is served at: `/_outboard/assets/<file>` for a file in
   *  the corpus (mirrored into the site's public folder), or
   *  the asset's own `src`. Null for an unknown asset. */
  assetUrl(id: string): string | null {
    const asset = this.assetsById.get(id);
    if (!asset) return null;
    return asset.file !== undefined ? `${this.assetBase}/${asset.file.split(sep).join("/")}` : (asset.src ?? null);
  }

  /** Every global's name: `globals/*.json` by name, then the navigations by id. */
  globals(): string[] {
    return [...this.content.globals.keys()];
  }

  /** A global's fields (`$schema` left out) — `global("footer")`, or a
   *  navigation by id, `global("nav.main")`. Null when there is none. */
  global<T extends Record<string, unknown> = Record<string, unknown>>(name: string): T | null {
    return (this.content.globals.get(name)?.data as T | undefined) ?? null;
  }

  /** The global's record with its entry id and file, for annotation. */
  globalRecord(name: string): GlobalRecord | null {
    return this.content.globals.get(name) ?? null;
  }

  /** The routes manifest's routes; [] when the corpus has no routes.json. */
  routes(): Route[] {
    return [...(this.content.routes?.routes ?? [])];
  }

  /** The routes manifest itself, or null. */
  routesDoc(): RoutesDoc | null {
    return this.content.routes;
  }

  /** The route for a path (`/pricing`, `/pricing/`, `/pricing?x#y` alike), or null. */
  routeFor(path: string): Route | null {
    const want = normalizePath(path);
    return this.content.routes?.routes.find((r) => normalizePath(r.path) === want) ?? null;
  }

  /** The entries a route shows, resolved, in the manifest's order (which
   *  says nothing about the page's). Unknown ids are skipped. */
  entriesFor(path: string): (Entry | GlobalRecord)[] {
    const route = this.routeFor(path);
    if (!route) return [];
    return route.entries.map((id) => this.find(id)).filter((e): e is Entry | GlobalRecord => e !== null);
  }

  /** Inline runs, a string, or a cited value as plain text, every claim
   *  resolved: a run that cites a claim and says nothing shows the claim's
   *  value, `@claim.x` in text shows it, `{ claimRef }` shows it. */
  text(value: readonly InlineRun[] | string | { claimRef: string } | number | boolean | null | undefined): string {
    const lookup = (id: string) => this.claimValue(id);
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return resolveClaimTokens(value, lookup);
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) return runsText(value as readonly InlineRun[], lookup);
    if (isClaimRef(value as never)) return String(lookup((value as { claimRef: string }).claimRef) ?? "");
    return "";
  }

  private globalById(id: string): GlobalRecord | undefined {
    for (const record of this.content.globals.values()) if (record.id === id) return record;
    return undefined;
  }
}

function normalizePath(href: string): string {
  let path = href;
  const cut = path.search(/[?#]/);
  if (cut !== -1) path = path.slice(0, cut);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path === "" ? "/" : path;
}

/** Open the corpus's content: the root resolved as every Outboard host does
 *  (`root`, else OUTBOARD_CORPUS_ROOT, else the nearest `outboard/content/`, else
 *  `fallbackRoot`) — from `files` when given, else the request's corpus
 *  when a host set one (`withCorpus`), else the disk. Never throws on bad
 *  content. */
export function openData(options: OpenDataOptions = {}): OutboardData {
  if (options.files) return new OutboardData(readCorpusContent(corpusRoot(options), options.files), options);
  // A request's corpus: read once per request and asset base, however
  // many lookups the page makes.
  const scoped = scopedCorpus();
  if (!scoped) return new OutboardData(readCorpusContent(corpusRoot(options)), options);
  let byBase = opened.get(scoped);
  if (!byBase) opened.set(scoped, (byBase = new Map()));
  const key = `${corpusRoot(options)}\0${options.assetBase ?? ""}`;
  let data = byBase.get(key);
  if (!data) byBase.set(key, (data = new OutboardData(readCorpusContent(corpusRoot(options), scoped), options)));
  return data;
}

const opened = new WeakMap<CorpusFiles, Map<string, OutboardData>>();
