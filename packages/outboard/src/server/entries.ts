// The fallback content editor's server side (contracts §6): an entry, a
// global, a claim or an asset as the editor shows it, and a save back to
// its file. Pages go through Outboard Data's document loop (derive, reconcile
// the stored block ids, carry what Markdown can't hold); other
// entries are edited field by field, only where a field is plain text.
// Outboard Data writes the file text; Outboard commits it as the person.

import { createHash } from "node:crypto";
import { type Entry, type GlobalRecord, type PageEntry, entryFileText, FieldNotPlainError, getField, blockOrders, moveBlock, removeBlock, removeField, setField, setFieldRuns } from "@nocodesupplyco/outboard-data";
import { documentToPage, pageToDocument } from "@nocodesupplyco/outboard-data/document";
import { claimCascade } from "./claims.js";
import { type CorpusView, titleOf } from "./content.js";
import { HttpError } from "./service.js";
import { applyTypedFields, isRuns, typedFields, withSuggestions } from "./fields.js";
import type { EntryDoc, EntryView, FieldSpecLike, ItemKind } from "./types.js";

type ContentDoc = PageEntry["data"];
type InlineRun = Parameters<typeof setFieldRuns>[2][number];

const versionOf = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 16);

/** The fields an entry's collection declares, when it declares any. */
function specsOf(view: CorpusView, entry: Entry): Record<string, FieldSpecLike> | undefined {
  return view.data.collection(entry.collection)?.fields as Record<string, FieldSpecLike> | undefined;
}

/** The records of the entry's collection beside it, for a list's suggestions. */
function siblingsOf(view: CorpusView, entry: Entry): Record<string, unknown>[] {
  return view.data.entries(entry.collection).filter((e) => e.id !== entry.id && e.kind !== "page").map((e) => e.data as Record<string, unknown>);
}

interface Located {
  kind: ItemKind;
  title: string;
  file: string;
  entry?: Entry | GlobalRecord;
  path?: string;
}

function locate(view: CorpusView, id: string): Located {
  const data = view.data;
  if (id.startsWith("claim.")) {
    const claim = data.claim(id);
    if (!claim) throw new HttpError(404, `No claim ${id}.`);
    return { kind: "claim", title: claim.statement, file: "claims/claims.json" };
  }
  if (id.startsWith("asset.")) {
    const asset = data.asset(id);
    if (!asset) throw new HttpError(404, `No asset ${id}.`);
    return { kind: "asset", title: asset.alt || id, file: "assets/assets.json" };
  }
  const found = data.find(id);
  if (!found) throw new HttpError(404, `No entry ${id}.`);
  return { kind: "kind" in found ? "entry" : "global", title: titleOf(found), file: found.file, entry: found };
}

function readText(view: CorpusView, file: string): string {
  const text = view.text(file);
  if (text === null) throw new HttpError(404, `There is no ${file} in the corpus.`);
  return text;
}

/** An item as the editor shows it, read from one branch's corpus. */
export function entryView(view: CorpusView, id: string, path?: string): EntryView {
  const at = locate(view, id);
  const text = readText(view, at.file);
  const data = view.data;
  let doc: EntryDoc;
  if (at.kind === "claim") {
    const c = data.claim(id)!;
    doc = { kind: "claim", statement: c.statement, value: c.value === undefined ? "" : String(c.value) };
  } else if (at.kind === "asset") {
    const a = data.asset(id)!;
    doc = { kind: "asset", alt: a.alt ?? "", url: data.assetUrl(id), ...(a.file ? { file: a.file } : {}), ...(a.width && a.height ? { width: a.width, height: a.height } : {}), uses: assetUses(view, id) };
  } else if (at.entry && "kind" in at.entry && at.entry.kind === "page") {
    const d = pageToDocument(at.entry.data);
    const meta = at.entry.data.meta;
    doc = { kind: "page", title: d.title, description: d.description, body: d.body, unsupported: d.unsupported, path: meta.canonicalUrl, seoTitle: meta.seoTitle ?? "", image: meta.image ?? "" };
  } else if (at.entry && "kind" in at.entry && at.entry.kind === "markdown") {
    doc = { kind: "markdown", fields: withSuggestions(typedFields(at.entry.data, specsOf(view, at.entry)), siblingsOf(view, at.entry)), body: at.entry.body };
  } else doc = { kind: "json", fields: at.entry && "kind" in at.entry ? withSuggestions(typedFields(at.entry.data as Record<string, unknown>, specsOf(view, at.entry)), siblingsOf(view, at.entry)) : typedFields(at.entry!.data as Record<string, unknown>, undefined) };
  return {
    id,
    itemKind: at.kind,
    title: at.title,
    file: at.file,
    ...(path ? { path } : {}),
    version: versionOf(text),
    doc,
  };
}

/** The new text of the entry's file after an edit, or a 409 when it changed since `version`. */
/** What a save is told when the entry changed after it was opened. */
export const SAVED_SINCE = "Someone saved this since you opened it. Load their version, then make your change again.";

export function applyEdit(view: CorpusView, id: string, version: string, next: EntryDoc): { file: string; text: string; message: string; also?: { file: string; text: string }[] } {
  const at = locate(view, id);
  const before = readText(view, at.file);
  if (versionOf(before) !== version) throw new HttpError(409, SAVED_SINCE);

  if (at.kind === "claim" || at.kind === "asset") {
    const doc = JSON.parse(before) as Record<string, unknown>;
    const list = (at.kind === "claim" ? doc.claims : doc.assets) as Record<string, unknown>[];
    const item = list.find((x) => x.id === id);
    if (!item) throw new HttpError(404, `No ${at.kind} ${id}.`);
    if (next.kind === "claim" && at.kind === "claim") {
      const statement = next.statement.trim();
      if (!statement) throw new HttpError(400, "A claim needs a statement.");
      const was = { statement: String(item.statement ?? ""), value: item.value === undefined ? "" : String(item.value) };
      item.statement = statement;
      const value = next.value.trim();
      if (value === "") delete item.value;
      else item.value = typeof item.value === "number" && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
      // The sentences that cite it carry its new figure, in the same commit.
      const also = claimCascade(view, id, was, { statement, value });
      const places = also.reduce((n, c) => n + c.places, 0);
      return { file: at.file, text: `${JSON.stringify(doc, null, 2)}\n`, message: places ? `Edit ${id} · and the ${places === 1 ? "sentence" : `${places} sentences`} citing it` : `Edit ${id}`, also: also.map(({ file, text }) => ({ file, text })) };
    } else if (next.kind === "asset" && at.kind === "asset") {
      const alt = next.alt.trim();
      if (alt) item.alt = alt;
      else delete item.alt;
    } else throw new HttpError(400, "That edit doesn’t fit this item.");
    return { file: at.file, text: `${JSON.stringify(doc, null, 2)}\n`, message: `Edit ${id}` };
  }

  const entry = at.entry!;
  if ("kind" in entry && entry.kind === "page") {
    if (next.kind !== "page") throw new HttpError(400, "A page is edited as a document.");
    const result = documentToPage(entry.data, { title: next.title, description: next.description, body: next.body });
    if (result.errors.length > 0) throw new HttpError(422, `The page doesn’t fit the content model: ${result.errors.slice(0, 3).join("; ")}`);
    const doc = withSettings(view, entry.id, result.doc, next);
    return { file: at.file, text: entryFileText(entry, doc), message: doc.meta.canonicalUrl !== entry.data.meta.canonicalUrl ? `Edit ${id} · move to ${doc.meta.canonicalUrl}` : `Edit ${id}` };
  }
  if (next.kind !== "markdown" && next.kind !== "json") throw new HttpError(400, "That edit doesn’t fit this entry.");
  const original = typedFields(entry.data as Record<string, unknown>, "kind" in entry ? specsOf(view, entry) : undefined);
  const { data: record, changed } = applyTypedFields(entry.data as Record<string, unknown>, original, next.fields);
  const body = next.kind === "markdown" && "kind" in entry && entry.kind === "markdown" ? next.body : undefined;
  const text = "kind" in entry && entry.kind === "markdown" ? entryFileText(entry, { data: record, body: body ?? entry.body }) : entryFileText(entry, record);
  return { file: at.file, text, message: changed.length === 1 ? `Edit ${id} · ${changed[0]}` : `Edit ${id}` };
}

/** A page's path as typed, tidied: one leading slash, no trailing one, no doubled ones. */
export function cleanPath(raw: string): string {
  const path = `/${raw.trim().replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/")}`;
  return path;
}

/** A page's settings onto its new ContentDoc: its path, its search
 *  title and its preview picture. Fields the editor didn't send stay. */
function withSettings(view: CorpusView, id: string, doc: ContentDoc, next: Extract<EntryDoc, { kind: "page" }>): ContentDoc {
  const meta = { ...doc.meta };
  if (next.path !== undefined) {
    const path = cleanPath(next.path);
    if (!/^\/[A-Za-z0-9\-._~/]*$/.test(path)) throw new HttpError(422, "A path takes letters, numbers, dashes and slashes, like /blog/my-post.");
    if (path !== meta.canonicalUrl) {
      const taken = view.data.entries("pages").find((p) => p.id !== id && p.kind === "page" && p.data.meta.canonicalUrl === path);
      if (taken) throw new HttpError(409, `${titleOf(taken)} is already at ${path}. Pick another path.`);
      meta.canonicalUrl = path;
    }
  }
  if (next.seoTitle !== undefined) {
    const t = next.seoTitle.trim();
    if (t && t !== meta.title) meta.seoTitle = t;
    else delete meta.seoTitle;
  }
  if (next.image !== undefined) {
    const image = next.image.trim();
    if (image && !view.data.asset(image)) throw new HttpError(422, `There’s no asset ${image}.`);
    if (image) meta.image = image;
    else delete meta.image;
  }
  return { ...doc, meta };
}

/** How many entries show the asset: a media block, a page's preview picture, a field naming it. */
function assetUses(view: CorpusView, id: string): number {
  const needle = JSON.stringify(id);
  let n = 0;
  for (const c of view.data.collections()) for (const e of view.data.entries(c)) if (JSON.stringify(e.data).includes(needle)) n++;
  return n;
}

/** A run as the page showed it and as the person left it: words,
 *  bold and italic, and a link by the address the page gave it. */
export interface ShownRun {
  text: string;
  marks?: ("strong" | "em")[];
  href?: string;
}

const runKey = (r: { marks?: readonly string[] }) => ["strong", "em"].filter((m) => r.marks?.includes(m)).join("+");

/** Character-level style, for comparing two spellings of the same runs. */
function styled(runs: { text: string; style: string }[]): string {
  return runs.map((r) => [...r.text].map((ch) => `${ch}\u0000${r.style}`).join("\u0001")).filter(Boolean).join("\u0001");
}

/** Edit mode with formatting: a field of runs, set from what the
 *  page shows. `shown` is the field as the page drew it before the edit; it
 *  must read back as the stored runs, or the page draws it in a way Outboard
 *  can't map, and the edit goes to the content editor instead. A link keeps
 *  its stored target when its address is one the page drew for it. */
export function applyFieldRuns(view: CorpusView, entryId: string, path: string, shown: ShownRun[], next: ShownRun[]): { file: string; text: string; message: string } {
  const at = locate(view, entryId);
  if (!at.entry) throw new HttpError(400, "Edit claims and assets in the content editor.");
  const raw = getField(at.entry, path);
  const value = raw !== null && typeof raw === "object" && !Array.isArray(raw) && Array.isArray((raw as { content?: unknown }).content) ? (raw as { content: unknown }).content : raw;
  const stored: InlineRun[] = typeof value === "string" ? [{ t: value }] : Array.isArray(value) && isRuns(value) ? (value as InlineRun[]) : [];
  if (!Array.isArray(value) && typeof value !== "string") throw new HttpError(422, "This isn’t text that can be formatted here. Open it in the content editor.");
  if (stored.some((r) => r.claimRef)) throw new HttpError(422, "This text cites a claim. Open it in the content editor, or ask @Claude.");
  const linkStyle = (link: boolean, marks?: readonly string[]) => `${runKey({ marks })}${link ? "+link" : ""}`;
  const before = styled(stored.map((r) => ({ text: r.t, style: linkStyle(!!r.marks?.includes("link"), r.marks) })));
  const drawn = styled(shown.map((r) => ({ text: r.text, style: linkStyle(!!r.href, r.marks) })));
  if (before !== drawn) throw new HttpError(409, "The page shows this text differently from how it’s saved. Open it in the content editor to change it.");

  // The page's addresses back to the targets they were drawn from, link by link.
  const groups = <T,>(runs: T[], key: (r: T) => string | undefined) => {
    const out: string[] = [];
    let last: string | undefined;
    for (const r of runs) {
      const k = key(r);
      if (k !== undefined && k !== last) out.push(k);
      last = k;
    }
    return out;
  };
  const targets = groups(stored, (r) => (r.marks?.includes("link") ? (r.target ?? "") : undefined));
  const hrefs = groups(shown, (r) => r.href);
  const back = new Map<string, string>();
  if (targets.length === hrefs.length) hrefs.forEach((h, i) => back.has(h) || back.set(h, targets[i]!));

  const runs: InlineRun[] = [];
  for (const r of next) {
    if (r.text === "") continue;
    const marks: InlineRun["marks"] = [];
    if (r.marks?.includes("em")) marks.push("em");
    if (r.marks?.includes("strong")) marks.push("strong");
    if (r.href) marks.push("link");
    const run: InlineRun = { t: r.text };
    if (marks.length) run.marks = marks;
    if (r.href) run.target = back.get(r.href) ?? r.href;
    const prev = runs[runs.length - 1];
    if (prev && JSON.stringify(prev.marks ?? []) === JSON.stringify(run.marks ?? []) && prev.target === run.target) prev.t += run.t;
    else runs.push(run);
  }
  if (runs.length === 0) throw new HttpError(400, "A field can’t be left empty here. Put the words back, or clear it in the content editor.");
  try {
    const { file, text } = setFieldRuns(at.entry, path, runs);
    return { file, text, message: `Edit ${entryId} · ${path}` };
  } catch (e) {
    if (e instanceof FieldNotPlainError) throw new HttpError(422, "This text can’t keep formatting. Take the bold, italic or link off, or open it in the content editor.");
    throw new HttpError(400, e instanceof Error ? e.message : "That field can’t be edited here.");
  }
}

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg" };

/** Replace an asset's picture: the new file beside the old under a
 *  new name — so no cache anywhere serves the old one at its address — and
 *  the record pointed at it, in one commit. Every page that shows the
 *  asset shows the new picture; its id, alt text and uses stay. */
export function replaceAsset(view: CorpusView, id: string, version: string, upload: { type: string; bytes: Uint8Array; width?: number; height?: number }): { files: { file: string; content: Uint8Array | null }[]; message: string } {
  const before = readText(view, "assets/assets.json");
  if (versionOf(before) !== version) throw new HttpError(409, "Someone changed the assets since you opened this. Load their version, then replace it again.");
  const ext = IMAGE_EXT[upload.type];
  if (!ext) throw new HttpError(415, "Replace it with a PNG, JPEG, WebP, GIF, AVIF or SVG.");
  const doc = JSON.parse(before) as { assets: Record<string, unknown>[] };
  const item = doc.assets.find((a) => a.id === id);
  if (!item) throw new HttpError(404, `No asset ${id}.`);
  const old = typeof item.file === "string" ? item.file : null;
  const stem = (old ?? `uploads/${id.replace(/^asset\./, "").replace(/[^a-z0-9-]+/gi, "-")}`).replace(/\.[^./]+$/, "").replace(/-[0-9a-f]{8}$/, "");
  const hash = createHash("sha1").update(upload.bytes).digest("hex").slice(0, 8);
  const file = `${stem}-${hash}.${ext}`;
  item.file = file;
  delete item.src;
  if (upload.width && upload.height) {
    item.width = Math.round(upload.width);
    item.height = Math.round(upload.height);
  }
  const files: { file: string; content: Uint8Array | null }[] = [
    { file: `assets/${file}`, content: upload.bytes },
    { file: "assets/assets.json", content: new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`) },
  ];
  // The old picture goes, unless another asset still shows it.
  if (old && old !== file && !doc.assets.some((a) => a !== item && a.file === old)) files.push({ file: `assets/${old}`, content: null });
  return { files, message: `Replace ${id}` };
}

/** A new asset from an upload: a share image picked in a page's
 *  settings, say. Its id is made from `hint` (`asset.pricing.share`, then
 *  `-2`…), its file goes under `uploads/` with a content hash in its name,
 *  and the assets file is created when the corpus has none. */
export function addAsset(view: CorpusView, upload: { type: string; bytes: Uint8Array; width?: number; height?: number; alt: string; hint: string }): { id: string; files: { file: string; content: Uint8Array }[]; message: string } {
  const ext = IMAGE_EXT[upload.type];
  if (!ext) throw new HttpError(415, "Upload a PNG, JPEG, WebP, GIF, AVIF or SVG.");
  const text = view.text("assets/assets.json");
  const doc = (text === null ? { $schema: "corpus/assets/v0.1", assets: [] } : JSON.parse(text)) as { assets: Record<string, unknown>[] };
  const segs = upload.hint
    .toLowerCase()
    .split(".")
    .map((s) => s.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean);
  const base = `asset.${(segs.length ? segs : ["upload"]).join(".")}`;
  const taken = new Set(doc.assets.map((a) => a.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  const hash = createHash("sha1").update(upload.bytes).digest("hex").slice(0, 8);
  const file = `uploads/${id.replace(/^asset\./, "").replace(/\./g, "-")}-${hash}.${ext}`;
  const alt = upload.alt.replace(/\s+/g, " ").trim().slice(0, 300);
  doc.assets.push({ id, file, ...(alt ? { alt } : {}), ...(upload.width && upload.height ? { width: Math.round(upload.width), height: Math.round(upload.height) } : {}) });
  return {
    id,
    files: [
      { file: `assets/${file}`, content: upload.bytes },
      { file: "assets/assets.json", content: new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`) },
    ],
    message: `Add ${id}`,
  };
}

/** Edit mode: one field to a plain string, by the annotation path (`<entry>#<path>`). */
export function applyField(view: CorpusView, entryId: string, path: string, value: string): { file: string; text: string; message: string } {
  const at = locate(view, entryId);
  if (!at.entry) throw new HttpError(400, "Edit claims and assets in the content editor.");
  try {
    const { file, text } = setField(at.entry, path, value);
    return { file, text, message: `Edit ${entryId} · ${path}` };
  } catch (e) {
    if (e instanceof FieldNotPlainError) throw new HttpError(422, "This text has formatting or a cited claim. Open it in the content editor, or ask @Claude.");
    throw new HttpError(400, e instanceof Error ? e.message : "That field can’t be edited here.");
  }
}

/** Plain fields of an entry as written, by path: a string, or null where the field holds anything else or nothing. */
export function fieldValues(view: CorpusView, entryId: string, paths: string[]): Record<string, string | null> {
  const at = locate(view, entryId);
  const out: Record<string, string | null> = {};
  for (const p of paths) {
    const v = at.entry ? getField(at.entry, p) : undefined;
    out[p] = typeof v === "string" ? v : null;
  }
  return out;
}

/** Several plain fields of one entry in one change: a button's label, link and style saved together, one commit. */
export function applyFields(view: CorpusView, entryId: string, changes: { path: string; value: string }[]): { file: string; text: string; message: string } {
  const at = locate(view, entryId);
  if (!at.entry) throw new HttpError(400, "Edit claims and assets in the content editor.");
  if (!changes.length) throw new HttpError(400, "Send at least one field.");
  let entry: Entry | GlobalRecord = at.entry;
  if (!("kind" in entry ? entry.kind === "page" : true)) throw new HttpError(400, "Only a page’s or a global’s fields change together here.");
  let out: { file: string; text: string } | null = null;
  try {
    for (const c of changes) {
      out = setField(entry, c.path, c.value);
      // The next field is set on the file as it now reads.
      const parsed = JSON.parse(out.text) as Record<string, unknown>;
      if (!("kind" in entry)) delete parsed.$schema;
      entry = { ...entry, data: parsed, source: out.text } as Entry | GlobalRecord;
    }
  } catch (e) {
    if (e instanceof FieldNotPlainError) throw new HttpError(422, "This has formatting or a cited claim. Open it in the content editor, or ask @Claude.");
    throw new HttpError(400, e instanceof Error ? e.message : "Those fields can’t be edited here.");
  }
  return { file: out!.file, text: out!.text, message: `Edit ${entryId} · ${changes.map((c) => c.path).join(", ")}` };
}

/** The lists Edit mode can reorder on a page: every list of blocks, by its parent's id (`""`: the page's own). */
export function entryOrders(view: CorpusView, entryId: string): { lists: Record<string, string[]>; groups: string[] } {
  const found = view.data.find(entryId);
  if (!found || !("kind" in found) || found.kind !== "page") return { lists: {}, groups: [] };
  // A group is drawn as a list wherever it's drawn; any other list, the page says so (data-outboard-order).
  const groups: string[] = [];
  const visit = (blocks: readonly { id: string; type: string; blocks?: unknown; items?: unknown }[]): void => {
    for (const b of blocks) {
      if (b.type === "group") groups.push(b.id);
      if (Array.isArray(b.blocks)) visit(b.blocks);
      if (Array.isArray(b.items)) visit(b.items);
    }
  };
  visit(found.data.blocks);
  return { lists: blockOrders(found), groups };
}

/** Edit mode: one block moved among its siblings, to just after `after` (null: first) — by ids, so a move made against an older order still lands where it was meant. */
export function applyMove(view: CorpusView, entryId: string, id: string, after: string | null): { file: string; text: string; message: string; order: string[] } {
  const at = locate(view, entryId);
  if (!at.entry || !("kind" in at.entry) || at.entry.kind !== "page") throw new HttpError(400, "Only a page’s blocks can be moved here.");
  const orders = blockOrders(at.entry);
  const list = Object.keys(orders).find((g) => orders[g]!.includes(id));
  if (list === undefined) throw new HttpError(409, "This can’t be moved here: its order isn’t a list in the page’s content. Comment on it and mention @Claude instead.");
  const rest = orders[list]!.filter((i) => i !== id);
  if (after !== null && !rest.includes(after)) throw new HttpError(409, "The list changed since the page loaded. Reload it, then move it again.");
  const to = after === null ? 0 : rest.indexOf(after) + 1;
  try {
    const { file, text } = moveBlock(at.entry, id, to);
    return { file, text, message: `Move ${entryId} · ${id} to place ${to + 1}`, order: [...rest.slice(0, to), id, ...rest.slice(to)] };
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "That can’t be moved here.");
  }
}

/** A block taken out of its list, or one field of it: an agent's quick remove, applied by code — everything else as written. */
export function applyRemove(view: CorpusView, entryId: string, id: string, field?: string): { file: string; text: string; message: string } {
  const at = locate(view, entryId);
  if (!at.entry || !("kind" in at.entry) || at.entry.kind !== "page") throw new HttpError(400, "Only a page’s blocks can be taken out here.");
  try {
    const { file, text } = field === undefined ? removeBlock(at.entry, id) : removeField(at.entry, `${id}.${field}`);
    return { file, text, message: `Remove ${entryId} · ${id}${field === undefined ? "" : `.${field}`}` };
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "That can’t be taken out here.");
  }
}

export { versionOf };
