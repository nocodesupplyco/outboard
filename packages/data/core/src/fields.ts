import { type Block, ContentDocSchema, type InlineRun } from "@nocodesupplyco/outboard-schema";
import { isCollection, isScalar, parseDocument, stringify as stringifyYaml } from "yaml";
import { markdownParts, parseMarkdownEntry } from "./markdown.js";
import type { Entry, GlobalRecord } from "./read.js";

/**
 * Field writes: one field read or set by the path Outboard's
 * annotation names (`data-outboard-field="<entry>#<path>"`, annotate.ts), and
 * a whole entry's file from new data. Pure — each returns the file's new
 * text and the caller writes it.
 *
 * A write edits the file it was read from (`source`) in place: a JSON value
 * is replaced where it sits, a frontmatter key through the `yaml` Document
 * API, so formatting, comments and key order survive and a commit shows
 * only the change. Each in-place edit is checked by parsing it back; when
 * it does not hold (a key that is not there yet, an entry with no
 * `source`), the file is rebuilt — 2-space JSON with a trailing newline,
 * `$schema` first for a global.
 */

/** Setting a field to a string would lose what it holds: marks, a link,
 *  a cited claim, or structure. */
export class FieldNotPlainError extends Error {}

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields => v !== null && typeof v === "object" && !Array.isArray(v);
const isClaimRef = (v: unknown): boolean => isObject(v) && typeof v.claimRef === "string" && Object.keys(v).length === 1;
const isRun = (v: unknown): v is InlineRun => isObject(v) && typeof v.t === "string" && Object.keys(v).every((k) => k === "t" || k === "marks" || k === "claimRef" || k === "target");
const isPlainRun = (run: InlineRun): boolean => (run.marks ?? []).length === 0 && run.claimRef === undefined && run.target === undefined;
const isGlobal = (entry: Entry | GlobalRecord): entry is GlobalRecord => !("kind" in entry);

/** A path's key and index segments from the root of the entry's data
 *  (a page's ContentDoc, the frontmatter, the JSON) — or null. */
function segmentsOf(entry: Entry | GlobalRecord, path: string): string[] | null {
  const parts = path.split(".");
  if (isGlobal(entry) || entry.kind !== "page" || parts[0] === "meta") return parts;
  // A page: the longest prefix that is a block id (ids hold dots, and
  // blocks nest), then the field inside that block.
  const located = new Map<string, string[]>();
  const visit = (blocks: readonly Block[], at: string[]): void =>
    blocks.forEach((block, i) => {
      const here = [...at, String(i)];
      located.set(block.id, here);
      if (block.type === "section" || block.type === "item") visit(block.blocks, [...here, "blocks"]);
      if (block.type === "group") visit(block.items, [...here, "items"]);
    });
  visit(entry.data.blocks, ["blocks"]);
  for (let n = parts.length; n > 0; n--) {
    const block = located.get(parts.slice(0, n).join("."));
    if (block !== undefined) return [...block, ...parts.slice(n)];
  }
  return null;
}

function walk(value: unknown, segments: readonly string[]): unknown {
  let at = value;
  for (const segment of segments) {
    if (Array.isArray(at)) at = /^\d+$/.test(segment) ? at[Number(segment)] : undefined;
    else if (isObject(at)) at = Object.hasOwn(at, segment) ? at[segment] : undefined;
    else return undefined;
  }
  return at;
}

/** Read one field by the annotation path Outboard uses (data-outboard-field =
 *  "<entry>#<path>"): for a page, a block id then the field inside it
 *  (`b.hero.title`, `b.plan-team.attrs.price` — the longest prefix that is
 *  a block id wins) or `meta.title` / `meta.description`; for a Markdown
 *  entry, a frontmatter key path or `body`; for a JSON entry or a global,
 *  a key path. Numeric segments index arrays. Undefined when there is none. */
export function getField(entry: Entry | GlobalRecord, path: string): unknown {
  if (!isGlobal(entry) && entry.kind === "markdown" && path === "body") return entry.body;
  const segments = segmentsOf(entry, path);
  return segments === null ? undefined : walk(entry.data, segments);
}

/** What `value` becomes in place of `existing`, or a FieldNotPlainError.
 *  Inline runs are a page's alone. */
function nextValue(existing: unknown, value: string, where: string, page: boolean): unknown {
  if (existing === undefined || existing === null || typeof existing === "string") return value;
  // A number or a boolean stays one when the text still reads as one.
  if (typeof existing === "number") return /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof existing === "boolean") return value === "true" ? true : value === "false" ? false : value;
  if (isClaimRef(existing)) throw new FieldNotPlainError(`${where} cites a claim; edit the claim, or the field in full`);
  if (page && Array.isArray(existing) && existing.every(isRun)) {
    if (!existing.every(isPlainRun)) throw new FieldNotPlainError(`${where} holds marked text, a link or a cited claim; a plain string would lose it`);
    return [{ t: value }];
  }
  throw new FieldNotPlainError(`${where} holds structured content, not text`);
}

/** Set one field to a plain string, returning the entry's new file text.
 *  A field of inline runs takes a string only when every run is plain (no
 *  marks, claim or target) — it becomes `[{ t: value }]`; a field that cites
 *  a claim, or holds structure, throws FieldNotPlainError. A page must still
 *  parse as a page after the change, or this throws. */
export function setField(entry: Entry | GlobalRecord, path: string, value: string): { file: string; text: string } {
  const where = `${entry.id}#${path}`;
  if (!isGlobal(entry) && entry.kind === "markdown") return { file: entry.file, text: setMarkdownField(entry, path, value, where) };
  const segments = segmentsOf(entry, path);
  if (segments === null || segments.length === 0) throw new Error(`${where} names no field`);
  const parent = walk(entry.data, segments.slice(0, -1));
  if (!isObject(parent) && !Array.isArray(parent)) throw new Error(`${where} names no field`);
  const existing = walk(parent, segments.slice(-1));
  const next = nextValue(existing, value, where, !isGlobal(entry) && entry.kind === "page");

  // The file's object: the entry's data, plus `$schema` for a global.
  const file: unknown = structuredClone(isGlobal(entry) ? { $schema: globalSchema(entry), ...entry.data } : entry.data);
  const leaf = segments[segments.length - 1]!;
  const holder = walk(file, segments.slice(0, -1)) as Fields | unknown[];
  if (Array.isArray(holder)) holder[Number(leaf)] = next;
  else holder[leaf] = next;
  if (!isGlobal(entry) && entry.kind === "page") {
    const parsed = ContentDocSchema.safeParse(file);
    if (!parsed.success) throw new Error(`${where}: the page would not parse — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }

  // In place: one plain run keeps its run and swaps its text; anything
  // else swaps the value whole.
  const run = Array.isArray(existing) && existing.length === 1 && Object.keys(existing[0] as object).length === 1;
  const text =
    (entry.source !== undefined && run ? spliceJson(entry.source, [...segments, "0", "t"], value, file) : null) ??
    (entry.source !== undefined ? spliceJson(entry.source, segments, next, file) : null) ??
    jsonText(file);
  return { file: entry.file, text };
}

/** Set one field of a page to inline runs (on-page formatting),
 *  returning the entry's new file text. The field must hold runs already —
 *  a text block's content, a list entry (either form), a quote — or be a
 *  plain string the runs fit without marks; anything else throws
 *  FieldNotPlainError. A page must still parse after the change. */
export function setFieldRuns(entry: Entry | GlobalRecord, path: string, runs: InlineRun[]): { file: string; text: string } {
  const where = `${entry.id}#${path}`;
  const plain = runs.every(isPlainRun);
  if (isGlobal(entry) || entry.kind !== "page") {
    if (!plain) throw new FieldNotPlainError(`${where} takes plain text only`);
    return setField(entry, path, runs.map((r) => r.t).join(""));
  }
  let segments = segmentsOf(entry, path);
  if (segments === null || segments.length === 0) throw new Error(`${where} names no field`);
  let existing = walk(entry.data, segments);
  // A list entry with children keeps its runs under `content`.
  if (isObject(existing) && Array.isArray(existing.content)) {
    segments = [...segments, "content"];
    existing = existing.content;
  }
  if (typeof existing === "string" || existing === undefined) {
    if (!plain) throw new FieldNotPlainError(`${where} is plain text; it can’t keep formatting`);
    return setField(entry, path, runs.map((r) => r.t).join(""));
  }
  if (!Array.isArray(existing) || !existing.every(isRun)) throw new FieldNotPlainError(`${where} holds structured content, not text`);
  const file = structuredClone(entry.data) as unknown;
  const leaf = segments[segments.length - 1]!;
  const holder = walk(file, segments.slice(0, -1)) as Fields | unknown[];
  if (Array.isArray(holder)) holder[Number(leaf)] = runs;
  else holder[leaf] = runs;
  const parsed = ContentDocSchema.safeParse(file);
  if (!parsed.success) throw new Error(`${where}: the page would not parse — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const text = (entry.source !== undefined ? spliceJson(entry.source, segments, runs, file) : null) ?? jsonText(file);
  return { file: entry.file, text };
}

/** Every list of blocks on a page, in order, by its parent's id — a
 *  section's or an item's blocks, a group's items — and `""` for the
 *  page's own: what Outboard's Edit mode can reorder. A bound
 *  group's items are left out: its query orders them. A page entry only. */
export function blockOrders(entry: Entry | GlobalRecord): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (isGlobal(entry) || entry.kind !== "page") return out;
  const visit = (parent: string, blocks: readonly Block[]): void => {
    out[parent] = blocks.map((b) => b.id);
    for (const block of blocks) {
      if (block.type === "section" || block.type === "item") visit(block.id, block.blocks);
      if (block.type === "group" && !block.binding) visit(block.id, block.items);
    }
  };
  visit("", entry.data.blocks);
  return out;
}

/** Move one block to `to` among its siblings (its index once moved),
 *  returning the page's new file text. Ids stay as they are: only the order changes, and in place — each block's own text is
 *  kept as written and only their order in the file moves. Throws when
 *  `id` names no block, its group is bound (a query orders it), or `to` is
 *  out of range. */
export function moveBlock(entry: Entry | GlobalRecord, id: string, to: number): { file: string; text: string } {
  const where = `${entry.id}#${id}`;
  if (isGlobal(entry) || entry.kind !== "page") throw new Error(`${where}: only a page's blocks move`);
  const segments = segmentsOf(entry, id);
  const list = segments && segments.length >= 2 && /^(blocks|items)$/.test(segments[segments.length - 2]!) ? segments.slice(0, -1) : null;
  const siblings = list ? walk(entry.data, list) : undefined;
  if (!list || !Array.isArray(siblings) || (walk(siblings, [segments![segments!.length - 1]!]) as { id?: unknown } | undefined)?.id !== id) throw new Error(`${where} names no block`);
  if (walk(entry.data, [...list.slice(0, -1), "binding"]) !== undefined) throw new Error(`${where}: its group is bound, so its query orders it`);
  const from = Number(segments![segments!.length - 1]);
  if (!Number.isInteger(to) || to < 0 || to >= siblings.length) throw new Error(`${where}: there is no place ${to + 1} of ${siblings.length}`);
  const file = structuredClone(entry.data) as unknown;
  const arr = walk(file, list) as unknown[];
  const [moved] = arr.splice(from, 1);
  arr.splice(to, 0, moved);
  const parsed = ContentDocSchema.safeParse(file);
  if (!parsed.success) throw new Error(`${where}: the page would not parse — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  if (from === to) return { file: entry.file, text: entry.source ?? jsonText(file) };
  return { file: entry.file, text: (entry.source !== undefined ? reorderJson(entry.source, list, from, to, file) : null) ?? jsonText(file) };
}

/** Take one block out of its list, returning the page's new file text:
 *  an agent's quick "remove this", applied by code. Every other
 *  block keeps its id and its text as written. Throws when `id`
 *  names no block, its group is bound (a query fills it), or the page
 *  would not parse without it. */
export function removeBlock(entry: Entry | GlobalRecord, id: string): { file: string; text: string } {
  const where = `${entry.id}#${id}`;
  if (isGlobal(entry) || entry.kind !== "page") throw new Error(`${where}: only a page's blocks can be taken out`);
  const segments = segmentsOf(entry, id);
  const list = segments && segments.length >= 2 && /^(blocks|items)$/.test(segments[segments.length - 2]!) ? segments.slice(0, -1) : null;
  const siblings = list ? walk(entry.data, list) : undefined;
  if (!list || !Array.isArray(siblings) || (walk(siblings, [segments![segments!.length - 1]!]) as { id?: unknown } | undefined)?.id !== id) throw new Error(`${where} names no block`);
  if (walk(entry.data, [...list.slice(0, -1), "binding"]) !== undefined) throw new Error(`${where}: its group is bound, so its query fills it`);
  const at = Number(segments![segments!.length - 1]);
  const file = structuredClone(entry.data) as unknown;
  (walk(file, list) as unknown[]).splice(at, 1);
  const parsed = ContentDocSchema.safeParse(file);
  if (!parsed.success) throw new Error(`${where}: the page would not parse without it — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { file: entry.file, text: (entry.source !== undefined ? dropJson(entry.source, list, at, file) : null) ?? jsonText(file) };
}

/** One block of a page put in place of itself as edited: an
 *  agent's quick change to a card's words, a button's intent, a list's
 *  items. The block keeps its id and its type; blocks inside it keep
 *  theirs, are left out, or are new with ids the page doesn't use. Everything outside the block stays as written. Throws when `id`
 *  names no block, the edit breaks one of those, or the page would not
 *  parse with it. */
export function replaceBlock(entry: Entry | GlobalRecord, id: string, next: unknown): { file: string; text: string } {
  const where = `${entry.id}#${id}`;
  if (isGlobal(entry) || entry.kind !== "page") throw new Error(`${where}: only a page's blocks can be edited this way`);
  const segments = segmentsOf(entry, id);
  const old = segments ? walk(entry.data, segments) : undefined;
  if (!segments || segments.length < 2 || !/^(blocks|items)$/.test(segments[segments.length - 2]!) || !isObject(old) || old.id !== id) throw new Error(`${where} names no block`);
  if (!isObject(next) || next.id !== id || next.type !== old.type) throw new Error(`${where}: an edited block keeps its id and its type`);
  const file = structuredClone(entry.data) as unknown;
  const list = walk(file, segments.slice(0, -1)) as unknown[];
  list[Number(segments[segments.length - 1])] = structuredClone(next);
  const parsed = ContentDocSchema.safeParse(file);
  if (!parsed.success) throw new Error(`${where}: the page would not parse with it — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const seen = new Set<string>();
  const visit = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (seen.has(block.id)) throw new Error(`${where}: the id ${block.id} would be on the page twice`);
      seen.add(block.id);
      if (block.type === "section" || block.type === "item") visit(block.blocks);
      if (block.type === "group") visit(block.items);
    }
  };
  visit(parsed.data.blocks);
  if (stableJson(old) === stableJson(next)) return { file: entry.file, text: entry.source ?? jsonText(file) };
  return { file: entry.file, text: (entry.source !== undefined ? spliceJson(entry.source, segments, next, file) : null) ?? jsonText(file) };
}

/** One field of a page's block taken out: an agent's quick
 *  "remove this line", applied by code — a section's subtitle, a card's
 *  eyebrow. `path` is the field's annotation path, a block id then one key
 *  on that block, or `attrs` and one attribute (a card's badge). Everything else stays as written. Throws when
 *  the path names no such field, the field is what makes the block (its
 *  id, type, blocks, items or binding), or the page would not parse
 *  without it (a text's own content: take the block out instead). */
export function removeField(entry: Entry | GlobalRecord, path: string): { file: string; text: string } {
  const where = `${entry.id}#${path}`;
  if (isGlobal(entry) || entry.kind !== "page") throw new Error(`${where}: only a page block's field can be taken out`);
  const segments = segmentsOf(entry, path);
  const key = segments?.[segments.length - 1];
  // One key directly on a block, or one of its attributes (`attrs.badge`):
  // the segment before the block's index is its list.
  const attr = !!segments && segments.length >= 4 && segments[segments.length - 2] === "attrs";
  const blockAt = segments ? segments.slice(0, attr ? -2 : -1) : [];
  const block = segments && key !== undefined ? walk(entry.data, blockAt) : undefined;
  const holder = attr && isObject(block) ? block.attrs : block;
  if (!segments || key === undefined || blockAt.length < 2 || !/^(blocks|items)$/.test(blockAt[blockAt.length - 2]!) || !isObject(block) || typeof block.id !== "string" || !isObject(holder) || !Object.hasOwn(holder, key))
    throw new Error(`${where} names no field of a block`);
  if (!attr && /^(id|type|blocks|items|binding|attrs)$/.test(key)) throw new Error(`${where}: a block can't be without its ${key}`);
  const file = structuredClone(entry.data) as unknown;
  delete (walk(file, segments.slice(0, -1)) as Record<string, unknown>)[key];
  const parsed = ContentDocSchema.safeParse(file);
  if (!parsed.success) throw new Error(`${where}: the page would not parse without it — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { file: entry.file, text: (entry.source !== undefined ? dropKeyJson(entry.source, segments, file) : null) ?? jsonText(file) };
}

/** `source` without the member at `segments` (its key, its value and one
 *  comma), the rest as written — if the result parses back as `expected`. */
function dropKeyJson(source: string, segments: readonly string[], expected: unknown): string | null {
  const span = jsonSpan(source, segments);
  if (span === null) return null;
  const key = /"(?:[^"\\]|\\.)*"\s*:\s*$/.exec(source.slice(0, span[0]));
  if (!key) return null;
  let from = key.index;
  let to = span[1];
  const comma = /^\s*,/.exec(source.slice(to));
  if (comma) {
    // Not the last member: its comma goes, and its line with it.
    to += comma[0].length;
    from = source.slice(0, from).replace(/[ \t]*$/, "").length;
    const line = /^[ \t]*\r?\n/.exec(source.slice(to));
    if (line && /(^|\n)$/.test(source.slice(0, from))) to += line[0].length;
  } else {
    // The last: the comma before it goes.
    const before = /,\s*$/.exec(source.slice(0, from));
    if (before) from = before.index;
  }
  const text = source.slice(0, from) + source.slice(to);
  try {
    return stableJson(JSON.parse(text)) === stableJson(expected) ? text : null;
  } catch {
    return null;
  }
}

/** `source` without the array element at `segments[at]` and the separator
 *  before it (after it, for the first), the rest as written — if the
 *  result parses back as `expected`. */
function dropJson(source: string, segments: readonly string[], at: number, expected: unknown): string | null {
  const span = jsonSpan(source, [...segments, String(at)]);
  if (span === null) return null;
  const before = at > 0 ? jsonSpan(source, [...segments, String(at - 1)]) : null;
  const after = jsonSpan(source, [...segments, String(at + 1)]);
  const [from, to] = before ? [before[1], span[1]] : after ? [span[0], after[0]] : span;
  const text = source.slice(0, from) + source.slice(to);
  try {
    return stableJson(JSON.parse(text)) === stableJson(expected) ? text : null;
  } catch {
    return null;
  }
}

/** `source` with the array at `segments` reordered (one element from
 *  `from` to `to`), each element's text as written and the separators
 *  where they were — if the result parses back as `expected`. */
function reorderJson(source: string, segments: readonly string[], from: number, to: number, expected: unknown): string | null {
  const spans: [number, number][] = [];
  for (let n = 0; ; n++) {
    const span = jsonSpan(source, [...segments, String(n)]);
    if (span === null) break;
    spans.push(span);
  }
  if (spans.length < 2) return null;
  const parts = spans.map(([a, b]) => source.slice(a, b));
  const [moved] = parts.splice(from, 1);
  parts.splice(to, 0, moved!);
  let text = source.slice(0, spans[0]![0]);
  parts.forEach((part, i) => {
    text += part;
    text += i < spans.length - 1 ? source.slice(spans[i]![1], spans[i + 1]![0]) : source.slice(spans[i]![1]);
  });
  try {
    return stableJson(JSON.parse(text)) === stableJson(expected) ? text : null;
  } catch {
    return null;
  }
}

/** The whole entry's file text from new data: a page's ContentDoc, a
 *  Markdown entry's `{ data, body }`, a JSON entry's or a global's data
 *  (`$schema` is the file's, and first). Frontmatter keys whose value did
 *  not change keep their YAML as written, comments included. */
export function entryFileText(entry: Entry | GlobalRecord, next: unknown): string {
  if (isGlobal(entry)) {
    const { $schema: _schema, ...data } = next as Fields;
    return jsonText({ $schema: globalSchema(entry), ...data });
  }
  if (entry.kind !== "markdown") return jsonText(next);
  const { data, body } = next as { data: Fields; body: string };
  const source = entry.source ?? "";
  const parts = markdownParts(source);
  // What the frontmatter says as written; with no source, nothing yet.
  const base: Fields = entry.source === undefined ? {} : entry.data;
  const doc = parseDocument(parts.yaml === null ? "" : source.slice(parts.yaml.from, parts.yaml.to));
  for (const key of Object.keys(base)) if (!Object.hasOwn(data, key)) doc.delete(key);
  for (const [key, value] of Object.entries(data)) if (stableJson(value) !== stableJson(base[key])) doc.set(key, inStyle(doc, key, value));
  const empty = Object.keys(data).length === 0;
  const text = withFrontmatter(source, parts, empty ? null : yamlText(doc), body);
  return holds(text, data, body) ? text : withFrontmatter("", markdownParts(""), empty ? null : stringifyYaml(data, { lineWidth: 0, flowCollectionPadding: false }), body);
}

function setMarkdownField(entry: Extract<Entry, { kind: "markdown" }>, path: string, value: string, where: string): string {
  const source = entry.source ?? entryFileText({ ...entry, source: undefined }, { data: entry.data, body: entry.body });
  const parts = markdownParts(source);
  if (path === "body") return source.slice(0, parts.body) + value;
  const segments = path.split(".");
  const parent = walk(entry.data, segments.slice(0, -1));
  if (segments.length > 1 && !isObject(parent) && !Array.isArray(parent)) throw new Error(`${where} names no field`);
  const existing = walk(entry.data, segments);
  const next = nextValue(existing, value, where, false);
  const data = structuredClone(entry.data);
  const holder = walk(data, segments.slice(0, -1)) as Fields | unknown[];
  if (Array.isArray(holder)) holder[Number(segments[segments.length - 1])] = next;
  else holder[segments[segments.length - 1]!] = next;

  const doc = parseDocument(parts.yaml === null ? "" : source.slice(parts.yaml.from, parts.yaml.to));
  // Index into a sequence by number, a mapping by key — as the data has it.
  const yamlPath = segments.map((s, i) => (Array.isArray(walk(entry.data, segments.slice(0, i))) ? Number(s) : s));
  const node: unknown = doc.getIn(yamlPath, true);
  // A scalar keeps its node, so its quoting style and comments stay.
  if (isScalar(node)) node.value = next;
  else doc.setIn(yamlPath, next);
  const text = withFrontmatter(source, parts, yamlText(doc), entry.body);
  return holds(text, data, entry.body) ? text : entryFileText({ ...entry, source: undefined }, { data, body: entry.body });
}

/** A new value for `key`, written as its old one was: `tags: [a, b]` stays on one line, a quoted title stays quoted. */
function inStyle(doc: ReturnType<typeof parseDocument>, key: string, value: unknown): unknown {
  const old: unknown = doc.get(key, true);
  // A scalar keeps its node, so its quoting and its comment stay.
  if (isScalar(old) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) {
    old.value = value;
    return old;
  }
  const node = doc.createNode(value);
  if (isCollection(old) && isCollection(node) && old.flow) node.flow = true;
  return node;
}

function yamlText(doc: ReturnType<typeof parseDocument>): string {
  // No folding: a long line someone wrote stays one line; `[a, b]` stays as
  // most people write it, not `[ a, b ]`.
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

/** The Markdown file with its frontmatter YAML (and body) replaced, the
 *  fences as they were; a new frontmatter block when there was none, and
 *  none when there are no fields left (`yaml` null). */
function withFrontmatter(source: string, parts: ReturnType<typeof markdownParts>, yaml: string | null, body: string): string {
  if (yaml === null) return body;
  if (parts.yaml === null) return `---\n${yaml}---\n${body}`;
  // The fence's own newline closes a YAML that had text; an empty one needs its own.
  const piece = parts.yaml.from === parts.yaml.to ? yaml : yaml.replace(/\n$/, "");
  return source.slice(0, parts.yaml.from) + piece + source.slice(parts.yaml.to, parts.body) + body;
}

/** Whether a Markdown file reads back as this data and body. */
function holds(text: string, data: Fields, body: string): boolean {
  try {
    const parsed = parseMarkdownEntry(text);
    return parsed.body === body && stableJson(parsed.data) === stableJson(data);
  } catch {
    return false;
  }
}

function globalSchema(entry: GlobalRecord): string {
  return entry.file.startsWith("nav/") ? "corpus/nav/v0.1" : "corpus/global/v0.1";
}

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v)) ?? "undefined";
}

/** `source` with the value at `segments` replaced by `next` (indented to
 *  sit where the old one did), if the result parses back as `expected`. */
function spliceJson(source: string, segments: readonly string[], next: unknown, expected: unknown): string | null {
  const span = jsonSpan(source, segments);
  if (span === null) return null;
  const lineStart = source.lastIndexOf("\n", span[0] - 1) + 1;
  const indent = /^[ \t]*/.exec(source.slice(lineStart))![0];
  const text = source.slice(0, span[0]) + JSON.stringify(next, null, 2).replace(/\n/g, `\n${indent}`) + source.slice(span[1]);
  try {
    return stableJson(JSON.parse(text)) === stableJson(expected) ? text : null;
  } catch {
    return null;
  }
}

/** Where the value at `segments` sits in JSON text, [start, end) — a small
 *  scanner, so a write touches that value and nothing else. Null when the
 *  path is not there; malformed text is caught by the caller's check. */
function jsonSpan(text: string, segments: readonly string[]): [number, number] | null {
  let i = 0;
  const ws = (): void => {
    while (i < text.length && " \t\n\r".includes(text[i]!)) i++;
  };
  const str = (): void => {
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
  };
  const skip = (): void => {
    ws();
    const open = text[i];
    if (open === '"') return str();
    if (open === "{" || open === "[") {
      i++;
      ws();
      if (text[i] === (open === "{" ? "}" : "]")) {
        i++;
        return;
      }
      for (;;) {
        if (open === "{") {
          ws();
          str();
          ws();
          i++; // the colon
        }
        skip();
        ws();
        if (text[i++] !== ",") return;
      }
    }
    while (i < text.length && !",]} \t\n\r".includes(text[i]!)) i++;
  };
  for (const segment of segments) {
    ws();
    if (text[i] === "{") {
      i++;
      for (;;) {
        ws();
        if (text[i] !== '"') return null;
        const start = i;
        str();
        const key = JSON.parse(text.slice(start, i)) as string;
        ws();
        i++; // the colon
        if (key === segment) break;
        skip();
        ws();
        if (text[i++] !== ",") return null;
      }
    } else if (text[i] === "[" && /^\d+$/.test(segment)) {
      i++;
      ws();
      if (text[i] === "]") return null;
      for (let n = 0; n < Number(segment); n++) {
        skip();
        ws();
        if (text[i++] !== ",") return null;
      }
    } else {
      return null;
    }
  }
  ws();
  const start = i;
  skip();
  return [start, i];
}
