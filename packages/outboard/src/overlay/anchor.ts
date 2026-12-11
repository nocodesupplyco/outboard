// Anchors (contracts §1): how a pin finds its element again. Pure DOM —
// no React, no globals beyond the document passed in — so it runs in jsdom
// under vitest. Capture records a unique CSS selector, a text fingerprint,
// the nearest source annotation and corpus field, and the click offset as
// fractions of the element's box; resolving tries the selector first and
// falls back to the text, then the source location.

import type { Anchor } from "../server/types.js";

/** Attributes stable enough to anchor on, most specific first. */
const STABLE_ATTRS = ["data-outboard-field", "data-block", "data-testid"];
const TEXT_MAX = 120;

/** CSS.escape where it exists; a faithful fallback (jsdom has none). */
export function cssEscape(value: string): string {
  const css = (globalThis as { CSS?: { escape?: (v: string) => string } }).CSS;
  if (css?.escape) return css.escape(value);
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value.charAt(i);
    const code = value.charCodeAt(i);
    if (code === 0) out += "\uFFFD";
    else if ((code >= 0x1 && code <= 0x1f) || code === 0x7f || (i === 0 && code >= 0x30 && code <= 0x39) || (i === 1 && code >= 0x30 && code <= 0x39 && value.charCodeAt(0) === 0x2d)) out += `\\${code.toString(16)} `;
    else if (i === 0 && ch === "-" && value.length === 1) out += `\\${ch}`;
    else if (code >= 0x80 || ch === "-" || ch === "_" || /[a-zA-Z0-9]/.test(ch)) out += ch;
    else out += `\\${ch}`;
  }
  return out;
}

function unique(doc: Document | Element, selector: string, el: Element): boolean {
  try {
    const found = (doc as ParentNode).querySelectorAll(selector);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

/** Ids a framework generated (`astro-x7f2`, `r:1:`, `:r3:`, long digit runs) move between builds. */
function stableId(id: string): boolean {
  return id !== "" && !/^(?:astro-|ember|react-|radix-|headlessui-|:r)|^\d|[0-9]{4,}|:/.test(id);
}

function segment(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (!parent) return tag;
  let index = 0;
  let count = 0;
  for (const sib of Array.from(parent.children)) {
    if (sib.tagName === el.tagName) {
      count++;
      if (sib === el) index = count;
    }
  }
  return count > 1 ? `${tag}:nth-of-type(${index})` : tag;
}

/** A unique selector for `el` that survives small edits: an id or a stable
 *  attribute on it, else a child-combinator path of tags (with :nth-of-type
 *  where siblings share a tag) up to the nearest ancestor with a stable key,
 *  or to <body>. Classes are skipped: builds hash and reorder them. The path is
 *  never trimmed to "whatever is unique today" — a short selector that is
 *  unique now is the one most likely to match something else tomorrow. */
export function buildSelector(el: Element): string {
  const doc = el.ownerDocument;
  const tag = el.tagName.toLowerCase();
  if (tag === "html" || tag === "body" || tag === "head") return tag;
  const own = ownKey(el);
  if (own && unique(doc, own, el)) return own;

  const parts: string[] = [segment(el)];
  let node: Element | null = el.parentElement;
  while (node) {
    const name = node.tagName.toLowerCase();
    if (name === "body" || name === "html") {
      parts.unshift("body");
      break;
    }
    const key = ownKey(node);
    if (key && unique(doc, key, node)) {
      parts.unshift(key);
      break;
    }
    parts.unshift(segment(node));
    node = node.parentElement;
  }
  return parts.join(" > ");
}

function ownKey(el: Element): string | null {
  const id = el.getAttribute("id");
  if (id && stableId(id)) return `#${cssEscape(id)}`;
  for (const attr of STABLE_ATTRS) {
    const v = el.getAttribute(attr);
    if (v) return `${el.tagName.toLowerCase()}[${attr}="${v.replace(/["\\]/g, "\\$&")}"]`;
  }
  return null;
}

/** The text a person sees in the element, flattened and cut to 120 characters. */
export function fingerprint(el: Element): string {
  const flat = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  if (flat) return flat.slice(0, TEXT_MAX);
  const alt = el.getAttribute("alt") ?? el.getAttribute("aria-label") ?? el.getAttribute("title") ?? "";
  return alt.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
}

/** `42:7` or `src/x.astro:42:7` → line and column. */
function parseLoc(loc: string | null): { line?: number; column?: number } {
  if (!loc) return {};
  const m = /(\d+)(?::(\d+))?$/.exec(loc);
  if (!m) return {};
  return { line: Number(m[1]), ...(m[2] ? { column: Number(m[2]) } : {}) };
}

/** The nearest source annotation: `data-outboard-src="file:line:col"` (what
 *  @nocodesupplyco/outboard/astro stamps in dev; the file may itself hold colons, so it
 *  parses from the right), else Astro's `data-astro-source-file` / `-loc`. */
export function sourceOf(el: Element): Anchor["source"] | undefined {
  const marked = el.closest("[data-outboard-src]");
  if (marked) {
    const raw = marked.getAttribute("data-outboard-src")!;
    const m = /^(.+?)(?::(\d+))?(?::(\d+))?$/.exec(raw);
    const file = m?.[1] ?? raw;
    return { file, ...(m?.[2] ? { line: Number(m[2]) } : {}), ...(m?.[3] ? { column: Number(m[3]) } : {}) };
  }
  const astro = el.closest("[data-astro-source-file]");
  if (!astro) return undefined;
  return { file: astro.getAttribute("data-astro-source-file")!, ...parseLoc(astro.getAttribute("data-astro-source-loc")) };
}

/** The nearest corpus field: `data-outboard-field="<entry>#<path>"`. */
export function fieldOf(el: Element): Anchor["field"] | undefined {
  const host = el.closest("[data-outboard-field]");
  const raw = host?.getAttribute("data-outboard-field");
  if (!raw) return undefined;
  const hash = raw.indexOf("#");
  if (hash <= 0 || hash === raw.length - 1) return undefined;
  return { entry: raw.slice(0, hash), path: raw.slice(hash + 1) };
}

/** The content block an element is or sits in (`data-block="<id>"`), with
 *  the entry its own fields name: what a pin on a card's frame is about
 *  when it shows no field itself. */
export function blockOf(el: Element): Anchor["block"] | undefined {
  const host = el.closest("[data-block]");
  const id = host?.getAttribute("data-block");
  if (!host || !id) return undefined;
  const entry = fieldOf(host.querySelector("[data-outboard-field]") ?? host)?.entry;
  return entry ? { entry, id } : undefined;
}

/** Everything a pin needs, from the element and the point inside it. */
export function captureAnchor(el: Element, clientX: number, clientY: number): Anchor {
  const r = el.getBoundingClientRect();
  const fx = r.width > 0 ? (clientX - r.left) / r.width : 0.5;
  const fy = r.height > 0 ? (clientY - r.top) / r.height : 0.5;
  const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
  const anchor: Anchor = { selector: buildSelector(el), offset: { x: round(fx), y: round(fy) } };
  const text = fingerprint(el);
  if (text) anchor.text = text;
  const source = sourceOf(el);
  if (source) anchor.source = source;
  const field = fieldOf(el);
  if (field) anchor.field = field;
  else {
    const block = blockOf(el);
    if (block) anchor.block = block;
  }
  anchor.tag = el.tagName.toLowerCase();
  const classes = Array.from(el.classList).filter((c) => !/^astro-[a-z0-9]+$/i.test(c)).slice(0, 12);
  if (classes.length > 0) anchor.classes = classes;
  return anchor;
}

/** A box on the page in its viewport's pixels. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The smallest element holding the whole box (a pixel's slack), from
 *  `start` outward; <body> when nothing smaller does. */
export function containingElement(start: Element, box: Box): Element {
  let el: Element = start.closest("svg") ?? start;
  for (;;) {
    const r = el.getBoundingClientRect();
    if (r.left <= box.left + 1 && r.top <= box.top + 1 && r.right >= box.right - 1 && r.bottom >= box.bottom - 1) return el;
    const parent = el.parentElement;
    if (!parent || parent.tagName.toLowerCase() === "html") return el.ownerDocument.body ?? el;
    el = parent;
  }
}

/** A comment on part of `el`: the box as fractions of its box, the
 *  pin at the box's top-right corner. */
export function captureArea(el: Element, box: Box): Anchor {
  const anchor = captureAnchor(el, box.right, box.top);
  const r = el.getBoundingClientRect();
  const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
  const x = r.width > 0 ? round((box.left - r.left) / r.width) : 0;
  const y = r.height > 0 ? round((box.top - r.top) / r.height) : 0;
  const w = r.width > 0 ? Math.min(round((box.right - box.left) / r.width), round(1 - x)) : 1;
  const h = r.height > 0 ? Math.min(round((box.bottom - box.top) / r.height), round(1 - y)) : 1;
  anchor.area = { x, y, w, h };
  return anchor;
}

/** Where an anchor's area sits now, given its element's box. */
export function areaBox(area: NonNullable<Anchor["area"]>, r: { left: number; top: number; width: number; height: number }): Box {
  const left = r.left + r.width * area.x;
  const top = r.top + r.height * area.y;
  return { left, top, right: left + r.width * area.w, bottom: top + r.height * area.h };
}

export type ResolvedBy = "selector" | "text" | "source";

function safeAll(doc: Document, selector: string): Element[] {
  try {
    return Array.from(doc.querySelectorAll(selector));
  } catch {
    return [];
  }
}

/** Find the anchor's element. The selector wins while its text still matches
 *  (or no other element carries the text — an edit changed it in place); a
 *  unique text match on the same tag comes next, then the source location.
 *  Null means the pin is orphaned: not on this page any more. */
export function resolveAnchor(anchor: Anchor, doc: Document): { el: Element; by: ResolvedBy } | null {
  const bySelector = safeAll(doc, anchor.selector);
  const sel = bySelector.length === 1 ? bySelector[0]! : null;
  const text = anchor.text;
  if (sel && (!text || fingerprint(sel) === text)) return { el: sel, by: "selector" };

  if (text) {
    const pool = safeAll(doc, anchor.tag ?? "body *");
    const matches = pool.filter((e) => fingerprint(e) === text);
    if (matches.length === 1) return { el: matches[0]!, by: "text" };
    if (matches.length > 1 && sel) {
      const near = matches.find((m) => m === sel || sel.contains(m) || m.contains(sel));
      if (near) return { el: near, by: "text" };
    }
  }

  // The element is where it was, its words changed: still the right element.
  if (sel) return { el: sel, by: "selector" };

  // Last, the source location: the annotated element, or the one element of
  // the anchor's tag inside it (the annotation may sit on an ancestor).
  if (anchor.source?.file && anchor.source.line !== undefined) {
    const file = anchor.source.file.replace(/["\\]/g, "\\$&");
    const loc = `${anchor.source.line}${anchor.source.column !== undefined ? `:${anchor.source.column}` : ""}`;
    const hits = [...safeAll(doc, `[data-outboard-src="${file}:${loc}"]`), ...safeAll(doc, `[data-astro-source-file="${file}"][data-astro-source-loc="${loc}"]`)];
    if (hits.length === 1) {
      const host = hits[0]!;
      const tag = anchor.tag;
      if (!tag || host.tagName.toLowerCase() === tag) return { el: host, by: "source" };
      const inner = safeAll(doc, tag).filter((e) => host.contains(e));
      if (inner.length === 1) return { el: inner[0]!, by: "source" };
    }
  }
  return null;
}
/** A short human label for an element: `h2 · “Plans for every team”`. */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const text = fingerprint(el);
  const short = text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text;
  return short ? `${tag} · “${short}”` : tag;
}

/** The label for a comment on part of an element. */
export function describeArea(el: Element, drawn = false): string {
  return `${drawn ? "Drawing on" : "Area in"} ${describeElement(el)}`;
}

export function describeAnchor(anchor: Anchor): string {
  if (anchor.quote) {
    const q = anchor.quote.exact.replace(/\s+/g, " ").trim();
    return `${anchor.tag ?? "text"} · “${q.length > 40 ? `${q.slice(0, 39).trimEnd()}…` : q}”`;
  }
  const tag = anchor.tag ?? "element";
  const text = anchor.text ?? "";
  const short = text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text;
  const element = short ? `${tag} · “${short}”` : tag;
  return anchor.area ? `${anchor.ink ? "Drawing on" : "Area in"} ${element}` : element;
}
