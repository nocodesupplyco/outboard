// An entry's fields as the content editor shows them, and a save back to its
// record (contracts §6): each field edits as what it is — a date,
// a switch, a number, a choice, a list of tags, a reference to another
// entry — from its collection's declared type, else guessed from its value.
// A field the collection declares but the entry lacks shows empty, and is
// written only once it has a value. Shared by a corpus's entries and a
// site's own Markdown.

import { HttpError } from "./service.js";
import type { EntryField, FieldKind, FieldSpecLike, ListItemKind } from "./types.js";

/** Keys that hold ids, references or machinery rather than words. */
export const FIXED_KEY = /^(?:id|\$schema|type|role|intent|target|href|src|file|assetRef|claimRef|lang|kind|slug|layout|variant|segment)$/;
const LONG_KEY = /^(?:summary|description|excerpt|body|content|text|bio|answer|quote|lede|intro|subtitle)$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function labelOf(path: string): string {
  return path
    .split(".")
    .map((seg) => (/^\d+$/.test(seg) ? String(Number(seg) + 1) : seg.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]/g, " ")))
    .map((seg, i) => (i === 0 ? seg.charAt(0).toUpperCase() + seg.slice(1) : seg))
    .join(" › ");
}

export const isRuns = (v: unknown): v is { t: string; marks?: unknown[]; claimRef?: string; target?: string }[] => Array.isArray(v) && v.length > 0 && v.every((r) => typeof r === "object" && r !== null && typeof (r as { t?: unknown }).t === "string");

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const scalar = (v: unknown): v is string | number | boolean => typeof v === "string" || typeof v === "number" || typeof v === "boolean";

export interface FieldOptions {
  /** How the site's references name an entry: its id (a corpus) or its slug (a site's own Markdown). */
  refs?: "id" | "slug";
}

/** A list item's kind for a declared `of` (and its options). */
function itemKind(spec: FieldSpecLike): ListItemKind {
  const of = spec.of ?? "string";
  if (of === "string") return spec.options ? "choice" : "text";
  if (of === "boolean") return "text";
  return of;
}

/** What a declared field shows when the value fits its type; null when it doesn't (it then edits as it is). */
function declared(path: string, key: string, spec: FieldSpecLike, value: unknown, opts: FieldOptions): EntryField | null {
  const label = spec.label ?? labelOf(path);
  const extra = { ...(spec.required ? { required: true } : {}), ...(spec.description ? { description: spec.description } : {}), ...(value === undefined ? { missing: true as const } : {}) };
  const base = (kind: FieldKind, text: string): EntryField => ({ path, label, value: text, editable: true, kind, ...extra });
  const absent = value === undefined || value === null;
  switch (spec.type) {
    case "string":
      if (!absent && typeof value !== "string") return null;
      if (spec.options) return { ...base("choice", (value as string | undefined) ?? ""), options: spec.options };
      return { ...base("text", (value as string | undefined) ?? ""), ...(LONG_KEY.test(key) || ((value as string | undefined)?.length ?? 0) > 80 ? { long: true } : {}) };
    case "number":
      return absent || typeof value === "number" ? base("number", absent ? "" : String(value)) : null;
    case "boolean":
      return absent || typeof value === "boolean" ? base("boolean", value === true ? "true" : "false") : null;
    case "date":
      return absent || (typeof value === "string" && DATE.test(value)) ? base("date", (value as string | undefined) ?? "") : null;
    case "entry":
      if (!absent && typeof value !== "string") return null;
      return { ...base("entry", (value as string | undefined) ?? ""), ...(spec.collection ? { collection: spec.collection } : {}), refs: opts.refs ?? "id" };
    case "asset":
      return absent || typeof value === "string" ? base("asset", (value as string | undefined) ?? "") : null;
    case "claim": {
      const ref = absent ? "" : typeof value === "string" ? value.replace(/^@/, "") : isRecord(value) && typeof value.claimRef === "string" ? value.claimRef : null;
      return ref === null ? null : base("claim", ref);
    }
    case "list": {
      if (!absent && !(Array.isArray(value) && value.every(scalar))) return null;
      const items = absent ? [] : (value as (string | number | boolean)[]).map(String);
      const of = itemKind(spec);
      return { ...base("list", items.join(", ")), items, of, ...(spec.options ? { options: spec.options } : {}), ...(spec.collection ? { collection: spec.collection } : {}), ...(of === "entry" ? { refs: opts.refs ?? "id" } : {}) };
    }
    case "object":
      return null;
  }
}

/** Every field of a record: declared ones first, in their order, then the rest as written. */
export function typedFields(data: Record<string, unknown>, specs: Record<string, FieldSpecLike> | undefined, opts: FieldOptions = {}, prefix = ""): EntryField[] {
  const out: EntryField[] = [];
  const keys = [...Object.keys(specs ?? {}).filter((k) => !prefix && specs![k]!.type !== "object"), ...Object.keys(data)];
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key) || key === "$schema") continue;
    seen.add(key);
    const value = data[key];
    const path = prefix ? `${prefix}.${key}` : key;
    const spec = prefix ? undefined : specs?.[key];
    const shown = spec ? declared(path, key, spec, value, opts) : null;
    if (shown) out.push(shown);
    else if (value !== undefined) out.push(...guessed(path, key, value, opts));
  }
  return out;
}

/** A field nobody declared, edited as its value suggests. */
function guessed(path: string, key: string, value: unknown, opts: FieldOptions): EntryField[] {
  const label = labelOf(path);
  const fixed = FIXED_KEY.test(key);
  if (typeof value === "string") {
    if (!fixed && DATE.test(value)) return [{ path, label, value, editable: true, kind: "date" }];
    return [{ path, label, value, editable: !fixed, ...(LONG_KEY.test(key) || value.length > 80 ? { long: true } : {}) }];
  }
  if (typeof value === "number") return [{ path, label, value: String(value), editable: !fixed, kind: "number" }];
  if (typeof value === "boolean") return [{ path, label, value: String(value), editable: !fixed, kind: "boolean" }];
  if (isRuns(value)) {
    const plain = value.every((r) => !r.marks?.length && !r.claimRef && !r.target);
    return [{ path, label, value: value.map((r) => r.t).join(""), editable: plain, long: true }];
  }
  if (Array.isArray(value)) {
    // A list of words (tags, say) is one field you add to and take from.
    if (value.every((v) => typeof v === "string")) return [{ path, label, value: value.join(", "), editable: !fixed, kind: "list", items: value as string[], of: "text" }];
    return value.flatMap((v, i) => (isRecord(v) ? typedFields(v, undefined, opts, `${path}.${i}`) : typeof v === "string" ? [{ path: `${path}.${i}`, label: labelOf(`${path}.${i}`), value: v, editable: true }] : []));
  }
  if (isRecord(value)) {
    if (typeof value.claimRef === "string") return [{ path, label, value: `cites ${value.claimRef}`, editable: false }];
    return typedFields(value, undefined, opts, path);
  }
  return [];
}

/** `path` in a copy of `data` set to `value` (undefined takes the key out); runs stay runs. */
function putPath(data: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const root = structuredClone(data);
  const segs = path.split(".");
  let node: Record<string, unknown> | unknown[] = root;
  for (const seg of segs.slice(0, -1)) {
    const next = (node as Record<string, unknown>)[seg];
    if (typeof next !== "object" || next === null) throw new HttpError(400, `No field ${path}.`);
    node = next as Record<string, unknown>;
  }
  const last = segs[segs.length - 1]!;
  const holder = node as Record<string, unknown>;
  const current = holder[last];
  if (isRuns(current) && typeof value === "string") {
    if (current.some((r) => r.marks?.length || r.claimRef || r.target)) throw new HttpError(422, `${labelOf(path)} has formatting or a cited claim; ask @Claude to change it.`);
    holder[last] = [{ t: value }];
  } else if (value === undefined) {
    if (Array.isArray(holder)) throw new HttpError(422, `${labelOf(path)} can’t be left empty.`);
    delete holder[last];
  } else holder[last] = value;
  return root;
}

/** A field's text as the record stores it: a number, true or false, a reference, a list. Undefined: take the key out. */
function stored(was: EntryField, next: EntryField, before: unknown): unknown {
  const text = next.value.trim();
  const need = () => {
    if (was.required) throw new HttpError(422, `${was.label} is required.`);
    return undefined;
  };
  switch (was.kind) {
    case "number": {
      if (text === "") return need();
      const n = Number(text);
      if (!Number.isFinite(n)) throw new HttpError(422, `${was.label} should be a number.`);
      return n;
    }
    case "boolean":
      return text === "true";
    case "date":
      if (text === "") return need();
      if (!DATE.test(text)) throw new HttpError(422, `${was.label} should be a date like 2026-09-12.`);
      return text;
    case "choice":
      if (text === "") return need();
      if (was.options && !was.options.includes(text)) throw new HttpError(422, `${was.label} can be ${was.options.join(", ")}.`);
      return text;
    case "entry":
    case "asset":
      return text === "" ? need() : text;
    case "claim":
      if (text === "") return need();
      // As the record wrote it: `{ claimRef }`, else `@claim.x` in text.
      return isRecord(before) ? { ...before, claimRef: text } : `@${text.replace(/^@/, "")}`;
    case "list": {
      const items = (next.items ?? next.value.split(",")).map((i) => i.trim()).filter(Boolean);
      if (items.length === 0 && was.required) throw new HttpError(422, `${was.label} is required.`);
      if (was.options) for (const i of items) if (!was.options.includes(i)) throw new HttpError(422, `${was.label} can hold ${was.options.join(", ")}, not “${i}”.`);
      if (was.of === "number") {
        const nums = items.map(Number);
        if (nums.some((n) => !Number.isFinite(n))) throw new HttpError(422, `${was.label} should hold numbers.`);
        return nums;
      }
      return items;
    }
    default:
      // Text: an empty optional field the entry never had stays out.
      if (next.value === "" && was.missing) return undefined;
      if (next.value === "" && was.required) throw new HttpError(422, `${was.label} is required.`);
      return next.value;
  }
}

const sameField = (a: EntryField, b: EntryField) => a.value === b.value && JSON.stringify(a.items ?? null) === JSON.stringify(b.items ?? null);

/** The record with `next`'s changes made; `original` is the record's fields as `typedFields` gave them. */
export function applyTypedFields(data: Record<string, unknown>, original: EntryField[], next: EntryField[]): { data: Record<string, unknown>; changed: string[] } {
  let record = data;
  const changed: string[] = [];
  for (const f of next) {
    const was = original.find((o) => o.path === f.path);
    if (!was || sameField(was, f)) continue;
    if (!was.editable) throw new HttpError(422, `${was.label} can’t be edited as text.`);
    if (was.missing && f.value.trim() === "" && !(f.items && f.items.length)) continue;
    const before = f.path.split(".").reduce<unknown>((n, seg) => (isRecord(n) || Array.isArray(n) ? (n as Record<string, unknown>)[seg] : undefined), record);
    record = putPath(record, f.path, stored(was, f, before));
    changed.push(f.path);
  }
  return { data: record, changed };
}

/** Each free list of words (tags, say) with what the collection's other
 *  entries hold under the same key, most used first: so a tag is picked,
 *  not typed again a little differently. */
export function withSuggestions(fields: EntryField[], siblings: Record<string, unknown>[]): EntryField[] {
  return fields.map((f) => {
    if (f.kind !== "list" || f.of !== "text" || f.options || f.path.includes(".")) return f;
    const counts = new Map<string, number>();
    for (const s of siblings) {
      const v = s[f.path];
      if (Array.isArray(v)) for (const item of v) if (typeof item === "string" && item.trim()) counts.set(item, (counts.get(item) ?? 0) + 1);
    }
    if (counts.size === 0) return f;
    return { ...f, suggest: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 50).map(([k]) => k) };
  });
}
