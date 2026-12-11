import { reconcile } from "@nocodesupplyco/outboard-reconciler";
import { type Block, type ContentDoc, ContentDocSchema, type GroupBlock, type ItemBlock } from "@nocodesupplyco/outboard-schema";
import { carryAnnotations, indexBlocks } from "./carry.js";
import { type BoundItems, deriveDocument } from "./derive.js";
import { markdownSerialize } from "./serialize.js";

/**
 * A page entry as a document, and back — one loop,
 * ported for Outboard's fallback editor:
 *
 *   serialize  ContentDoc → { title, description, body } (serialize.ts)
 *   derive     the body → a fresh ContentDoc with placeholder ids (derive.ts)
 *   reconcile  the stored ids of record carried onto it (@nocodesupplyco/outboard-reconciler)
 *   carry      the annotations Markdown cannot hold, copied back (carry.ts)
 *   check      the result parsed against the content schema
 *
 * Pure: no I/O, no clock. What the document cannot hold — an untitled
 * section, a group of one item, an empty paragraph — `pageToDocument`
 * finds by running the loop on the unedited document and reports as
 * `unsupported`, so a page with none round-trips exactly.
 */

export interface PageDocument {
  title: string;
  description: string;
  body: string;
}

/** A page entry as a document. `unsupported` names the stored blocks a
 *  save of this document would not give back as they are — a UI should
 *  refuse to edit such a page as a document. */
export function pageToDocument(doc: ContentDoc): PageDocument & { unsupported: string[] } {
  const document: PageDocument = { title: doc.meta.title, description: doc.meta.description ?? "", body: markdownSerialize(doc) };
  return { ...document, unsupported: unsupported(doc, loop(doc, document).doc) };
}

/** The edited document back to a page: derive, reconcile stored ids,
 *  carry what Markdown can't hold, check the schema. Pure. `errors` means
 *  the page must not be saved; `notes` are what changed beyond the text
 *  (a claim binding dropped, a heading level read differently). */
export function documentToPage(stored: ContentDoc, draft: PageDocument): { doc: ContentDoc; errors: string[]; notes: string[] } {
  return loop(stored, draft);
}

function loop(stored: ContentDoc, edited: PageDocument): { doc: ContentDoc; errors: string[]; notes: string[] } {
  // A form posts a textarea with CRLF line ends; the document is LF.
  const draft = { ...edited, body: edited.body.replace(/\r\n?/g, "\n") };
  const derived = deriveDocument(stored, draft, { bound: boundFrom(stored) });
  const carried = carryAnnotations(stored, reconcile(stored, derived.doc).doc);
  const doc = orderLike(carried.doc, stored);
  const parsed = ContentDocSchema.safeParse(doc);
  const errors = parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`);
  const notes: string[] = [];
  for (const note of [...derived.notes, ...carried.notes]) {
    if (note.severity !== "warning") continue;
    const text = note.from === undefined ? note.message : `line ${draft.body.slice(0, note.from).split("\n").length}: ${note.message}`;
    (BLOCKING.has(note.code) ? errors : notes).push(text);
  }
  return { doc, errors, notes };
}

/** A ```pages fence that does not parse, or names a binding the stored page
 *  does not hold, would lose or stale a bound group: refuse the save. */
const BLOCKING = new Set(["binding/json", "binding/shape", "binding/unmaterialized"]);

/** A bound group's items come back from the stored group with the same
 *  binding (serialize.ts convention 14), ids moved under the fresh group id
 *  the way the engine materializes them, so the reconciler pairs them. */
function boundFrom(stored: ContentDoc): BoundItems {
  const groups = [...indexBlocks(stored.blocks).values()].filter((b): b is GroupBlock => b.type === "group" && b.binding !== undefined);
  const used = new Set<GroupBlock>();
  return (binding, id) => {
    const key = stableJson(binding);
    const group = groups.find((g) => !used.has(g) && stableJson(g.binding) === key);
    if (group === undefined) return undefined;
    used.add(group);
    const move = (blockId: string) => (blockId.startsWith(`${group.id}.`) ? `${id}${blockId.slice(group.id.length)}` : blockId);
    const rename = <B extends Block>(block: B): B => {
      const out = { ...block, id: move(block.id) };
      if (out.type === "section" || out.type === "item") return { ...out, blocks: out.blocks.map(rename) };
      if (out.type === "group") return { ...out, items: out.items.map(rename) };
      return out;
    };
    return structuredClone(group.items).map((item: ItemBlock) => rename(item));
  };
}

/** The stored blocks the round trip loses or changes: gone, or back with
 *  other fields or other children. A container is judged on its own
 *  fields and its children's ids, so a changed leaf names only itself. */
function unsupported(stored: ContentDoc, back: ContentDoc): string[] {
  const own = (block: Block): unknown =>
    block.type === "section" || block.type === "item" ? { ...block, blocks: block.blocks.map((b) => b.id) } : block.type === "group" ? { ...block, items: block.items.map((b) => b.id) } : block;
  const backById = indexBlocks(back.blocks);
  const out: string[] = [];
  for (const [id, block] of indexBlocks(stored.blocks)) {
    const other = backById.get(id);
    if (other === undefined || stableJson(own(block)) !== stableJson(own(other))) out.push(id);
  }
  return out;
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v,
  );
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** `value` with its keys in `template`'s order wherever they share them —
 *  derive and carry build blocks in their own order, and a save should
 *  rewrite only what changed, not the file's key order. Blocks pair by id,
 *  everything else by key and index. */
function orderLike<T>(value: T, template: unknown): T {
  if (Array.isArray(value)) {
    if (!Array.isArray(template)) return value;
    const byId = new Map<string, unknown>();
    for (const t of template) if (isObject(t) && typeof t.id === "string") byId.set(t.id, t);
    return value.map((v: unknown, i) => orderLike(v, isObject(v) && typeof v.id === "string" ? byId.get(v.id) : template[i])) as T;
  }
  if (!isObject(value) || !isObject(template)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(template)) if (key in value) out[key] = orderLike(value[key], template[key]);
  for (const [key, v] of Object.entries(value)) if (!(key in out)) out[key] = v;
  return out as T;
}
