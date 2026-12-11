// The Content panel's sections and folders: what the panel opens on
// is a short list of sections — the pages, each collection, globals, claims,
// assets — and each is gone into, Settings-style. Inside one, folders group
// what shares an address: a page by the parts of its path (/blog holds
// /blog and every /blog/…), an asset by the parts of its id (asset.team.*),
// so nothing is stored and a thing's folder is where it lives. What has no
// address (claims, globals, a collection's entries) goes in folders people
// make, and any level can be dragged into an order of its own, both kept in
// structure.json for everyone. Folders sit among the things beside
// them, A to Z by name, a folder's own page (the home page at the top)
// first, unless the level was ordered by hand: then its order, and what it
// doesn't list after it. A site's developers can set the sections
// themselves in outboard.json's `ui.content`: which kinds, in what
// order, under what label, split by address or id, folded how. Pure: the
// navigator draws it, tests read it.

import type { ContentIndex, IndexItem } from "../server/types.js";
import { FOLDER_KEY, type SectionStructure, type Structure } from "../server/structure.js";
import { kindId, OTHER_SECTION, type ContentConfig, type ContentFolders, type ContentSectionConfig, type ContentShow } from "../server/ui.js";
import { normalizePath } from "./list.js";

export type SectionKind = "pages" | "collection" | "globals" | "claims" | "assets" | "other";

export interface Folder {
  /** The address parts that name it: `["blog"]`, `["docs", "guides"]`. */
  id: string;
  name: string;
  /** Things and folders, A to Z. */
  rows: Row[];
  /** Everything under it, at any depth. */
  count: number;
  /** Made by hand, not by an address. */
  hand?: boolean;
}

export type Row = { kind: "item"; item: IndexItem } | { kind: "folder"; folder: Folder };

export interface Section {
  id: string;
  label: string;
  kind: SectionKind;
  rows: Row[];
  count: number;
  /** Takes folders made by hand: what has no address to fold by, unless the site's config says otherwise. */
  hand: boolean;
}

/** A row's key in an order: a thing's id, or `folder:<id>`. */
export const rowKey = (r: Row): string => (r.kind === "item" ? r.item.id : `${FOLDER_KEY}${r.folder.id}`);

/** A folder only stands for two or more things; one alone stays where it is. */
const MIN_FOLDER = 2;

const words = (s: string): string => {
  const w = decodeURIComponent(s).replace(/[-_.]+/g, " ").trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** A page's folders are its path's parts: /blog/one → ["blog", "one"] (/blog itself is ["blog"], its folder's own page). */
export const pageParts = (item: IndexItem): string[] => normalizePath(item.path ?? item.id).split("/").filter(Boolean);

/** An asset's folders are its id's middle parts: asset.team.mei-tanaka → ["team"]. */
export const assetParts = (item: IndexItem): string[] => item.id.split(".").slice(1, -1);

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const rowName = (r: Row): string => (r.kind === "item" ? r.item.title : r.folder.name);

/** A to Z by name, the thing a folder is named for (its own page: `/` at the top, `/blog` in Blog) first. */
export function sortRows(rows: Row[], own: (i: IndexItem) => boolean = () => false): Row[] {
  const first = (r: Row) => (r.kind === "item" && own(r.item) ? 0 : 1);
  return [...rows].sort((a, b) => first(a) - first(b) || collator.compare(rowName(a), rowName(b)));
}

/** A level in the order it was dragged into, what that order doesn't list after it as it was; then each folder's own level the same way. */
export function applyOrders(rows: Row[], orders: Record<string, string[]> | undefined, level = ""): Row[] {
  const order = orders?.[level];
  let out = rows;
  if (order?.length) {
    const at = new Map(order.map((k, i) => [k, i]));
    const listed = rows.filter((r) => at.has(rowKey(r))).sort((a, b) => at.get(rowKey(a))! - at.get(rowKey(b))!);
    out = [...listed, ...rows.filter((r) => !at.has(rowKey(r)))];
  }
  return out.map((r) => (r.kind === "folder" ? { kind: "folder", folder: { ...r.folder, rows: applyOrders(r.folder.rows, orders, r.folder.id) } } : r));
}

/** A section's things in the folders people made for them: a thing in a folder that's gone, or in none, at the top. */
export function handRows(items: IndexItem[], sec: SectionStructure | undefined): Row[] {
  if (!sec?.folders.length) return sortRows(items.map((item) => ({ kind: "item", item })));
  const ids = new Set(sec.folders.map((f) => f.id));
  const home = new Map<string, string>();
  for (const f of sec.folders) for (const k of f.items) if (!home.has(k)) home.set(k, f.id);
  const level = (parent: string | undefined): Row[] => {
    const rows: Row[] = items.filter((i) => (ids.has(home.get(i.id) ?? "") ? home.get(i.id) : undefined) === parent).map((item) => ({ kind: "item", item }));
    for (const f of sec.folders) {
      if (f.in !== parent) continue;
      const inner = level(f.id);
      rows.push({ kind: "folder", folder: { id: f.id, name: f.name, rows: inner, count: total(inner), hand: true } });
    }
    return sortRows(rows);
  };
  return level(undefined);
}

/** Group `items` into folders by `parts`, `depth` parts deep, each level A to Z. */
export function folderize(items: IndexItem[], parts: (i: IndexItem) => string[], name: (trail: string[], members: IndexItem[]) => string, depth = 0, trail: string[] = []): Row[] {
  const groups = new Map<string, IndexItem[]>();
  for (const i of items) {
    const p = parts(i);
    if (p.length > depth) groups.set(p[depth]!, [...(groups.get(p[depth]!) ?? []), i]);
  }
  const rows: Row[] = [];
  const placed = new Set<string>();
  for (const i of items) {
    const key = parts(i)[depth];
    const members = key === undefined ? undefined : groups.get(key);
    if (!members || members.length < MIN_FOLDER) {
      rows.push({ kind: "item", item: i });
      continue;
    }
    if (placed.has(key!)) continue;
    placed.add(key!);
    const here = [...trail, key!];
    rows.push({ kind: "folder", folder: { id: here.join("/"), name: name(here, members), rows: folderize(members, parts, name, depth + 1, here), count: members.length } });
  }
  return sortRows(rows, (i) => parts(i).length === depth);
}

const total = (rows: Row[]): number => rows.reduce((n, r) => n + (r.kind === "item" ? 1 : r.folder.count), 0);

/** A thing's address for `match`: a page's or an entry's path, else its id. */
const addressOf = (i: IndexItem): string => (i.kind === "page" || i.path ? normalizePath(i.path ?? i.id) : i.id);

/** `match` as a test: `*` is any run within one part, `**` any run across parts, a trailing `/**` takes its folder's own page too. */
export function matcher(pattern: string): (address: string) => boolean {
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\/\*\*$/, "\u0001")
    .replace(/\*\*/g, "\u0002")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace("\u0001", "(/.*)?")
    .replace(/\u0002/g, ".*");
  const test = new RegExp(`^${re}$`);
  return (address) => test.test(address);
}

/** A page pattern's folders before its first wildcard: `/docs/**` → ["docs"], so Docs doesn't open on one folder named Docs. */
const fixedParts = (pattern: string | undefined): string[] => {
  const parts = (pattern ?? "").split("/").filter(Boolean);
  const i = parts.findIndex((p) => /[*?]/.test(p));
  return i === -1 ? parts.slice(0, -1) : parts.slice(0, i);
};

/** An entry's or a claim's folders by id, for `folders: "address"`: blog/2026/post → ["2026"]; else as an asset's. */
const idParts = (i: IndexItem): string[] => (i.path ? pageParts(i) : i.kind === "entry" ? i.id.split("/").slice(1, -1) : assetParts(i));

interface Kind {
  show: ContentShow;
  kind: SectionKind;
  label: string;
  folders: ContentFolders;
  items: IndexItem[];
}

/** Every kind of thing the index holds, in today's order, with its own label and folders. */
function kindsOf(index: ContentIndex): Kind[] {
  const out: Kind[] = [
    { show: "pages", kind: "pages", label: "Pages", folders: "address", items: index.pages.filter((p) => !p.gated) },
    // The site's pages behind Outboard's sign-in, apart from the ones anyone can see.
    { show: "gated", kind: "pages", label: "Gated", folders: "address", items: index.pages.filter((p) => p.gated) },
  ];
  if (!index.corpus) return out;
  const { corpus } = index;
  // A page's own content is one tap away on its row; a collection lists the rest.
  const shown = new Set(index.pages.map((p) => normalizePath(p.id)));
  for (const c of corpus.collections) {
    const items = corpus.items.filter((i) => i.kind === "entry" && i.id.startsWith(`${c.name}/`) && !(i.path && shown.has(normalizePath(i.path))));
    out.push({ show: `collection:${c.name}`, kind: "collection", label: c.name === "pages" ? "Pages without an address" : c.label, folders: "hand", items });
  }
  const of = (k: IndexItem["kind"]) => corpus.items.filter((i) => i.kind === k);
  out.push({ show: "globals", kind: "globals", label: "Globals", folders: "hand", items: of("global") });
  out.push({ show: "claims", kind: "claims", label: "Claims", folders: "hand", items: of("claim") });
  out.push({ show: "assets", kind: "assets", label: "Assets", folders: "address", items: of("asset") });
  return out;
}

/**
 * The sections the panel opens on, arranged as people left them; empty ones
 * left out. Without `config`, one per kind in today's order. With it, the
 * sections it lists, each thing in the first whose `match` takes it, else the
 * first of its kind with none, and what none takes in "Other".
 */
export function buildSections(index: ContentIndex, structure: Structure | undefined = index.structure, config?: ContentConfig): Section[] {
  const kinds = kindsOf(index);
  const specs: ContentSectionConfig[] = config?.sections.length ? config.sections : kinds.map((k) => ({ id: kindId(k.show), show: k.show }));
  const held = new Map<string, IndexItem[]>(specs.map((s) => [s.id, []]));
  const other: IndexItem[] = [];
  for (const k of kinds) {
    const mine = specs.filter((s) => s.show === k.show);
    const tests = mine.filter((s) => s.match).map((s) => [s, matcher(s.match!)] as const);
    const rest = mine.find((s) => !s.match);
    for (const item of k.items) {
      const to = tests.find(([, test]) => test(addressOf(item)))?.[0] ?? rest;
      (to ? held.get(to.id)! : other).push(item);
    }
  }
  const out: Section[] = [];
  for (const s of specs) {
    const k = kinds.find((x) => x.show === s.show);
    if (!k) continue;
    const items = held.get(s.id)!;
    const folders = s.folders ?? k.folders;
    out.push({ id: s.id, label: s.label ?? k.label, kind: k.kind, rows: rowsOf(items, folders, k, s, structure?.sections[s.id]), count: items.length, hand: folders === "hand" });
  }
  if (other.length) out.push({ id: OTHER_SECTION, label: "Other", kind: "other", rows: handRows(other, structure?.sections[OTHER_SECTION]), count: other.length, hand: true });
  return out.filter((s) => s.count > 0).map((s) => ({ ...s, rows: applyOrders(s.rows, structure?.sections[s.id]?.orders) }));
}

/** A section's things as rows: in folders people made, folded by address, or flat A to Z. */
function rowsOf(items: IndexItem[], folders: ContentFolders, k: Kind, s: ContentSectionConfig, sec: SectionStructure | undefined): Row[] {
  if (folders === "hand") return handRows(items, sec);
  if (folders === "none") return sortRows(items.map((item) => ({ kind: "item", item })));
  if (k.kind === "pages") {
    // A folder of pages is named by its own page's title (/blog is "Blog"), else its address part in words.
    const pageName = (trail: string[], members: IndexItem[]) => members.find((p) => pageParts(p).length === trail.length)?.title ?? words(trail[trail.length - 1]!);
    const fixed = fixedParts(s.match);
    return folderize(items, pageParts, pageName, fixed.length, fixed);
  }
  return folderize(items, k.kind === "assets" ? assetParts : idParts, (trail) => words(trail[trail.length - 1]!));
}

export interface Place {
  section: Section;
  /** The folders gone into, outermost first. */
  folders: Folder[];
  rows: Row[];
  title: string;
  count: number;
}

/**
 * Where `at` points: a section's id, then folder ids. Whatever no longer
 * exists is dropped, so a folder that emptied lands on its parent. A site
 * with one section opens on it, since a list of one is a step for nothing.
 */
export function placeAt(sections: Section[], at: string[]): Place | null {
  const section = sections.find((s) => s.id === at[0]) ?? (sections.length === 1 ? sections[0] : undefined);
  if (!section) return null;
  const folders: Folder[] = [];
  let rows = section.rows;
  for (const id of at.slice(1)) {
    const f = rows.find((r): r is { kind: "folder"; folder: Folder } => r.kind === "folder" && r.folder.id === id)?.folder;
    if (!f) break;
    folders.push(f);
    rows = f.rows;
  }
  const last = folders[folders.length - 1];
  return { section, folders, rows, title: last?.name ?? section.label, count: last?.count ?? section.count };
}

/** Where each thing sits, as folder names under its section ("Blog", "Docs › Guides"); nothing for a section's top. */
export function folderOf(sections: Section[]): Map<string, string> {
  const m = new Map<string, string>();
  const walk = (rows: Row[], trail: string[]) => {
    for (const r of rows) {
      if (r.kind === "item") {
        if (trail.length) m.set(`${r.item.kind}-${r.item.id}`, trail.join(" › "));
      } else walk(r.folder.rows, [...trail, r.folder.name]);
    }
  };
  for (const s of sections) walk(s.rows, []);
  return m;
}
