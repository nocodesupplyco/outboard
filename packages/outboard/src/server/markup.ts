// HTML as text: the one tag walker behind source annotation —
// `data-outboard-src="<file>:<line>:<column>"` on every element of a template
// (Astro) or a static page as it is served — and behind Edit mode on
// a site without a corpus, which changes the words of one element in the
// page's own file. It never parses a document: it walks start tags, skips
// comments and the bodies of script and style, and leaves every other byte
// as it was. No `node:` imports: the Astro integration and the server share it.

import { decodeEntities } from "./site.js";

/** Elements whose position carries no meaning for an edit. */
const SKIP = new Set([
  "html", "head", "body", "meta", "link", "title", "base", "script", "style",
  "slot", "template", "noscript", "br", "wbr", "path", "g", "defs", "stop",
  "lineargradient", "radialgradient", "clippath", "mask", "use", "symbol",
]);
const RAW = new Set(["script", "style", "textarea", "title"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

export const SOURCE_ATTR = "data-outboard-src";

export interface WalkOptions {
  /** A template — Astro, or JSX in a component file: a `---` frontmatter
   *  block first (Astro), `{…}` expressions inside tags, and words with a
   *  brace never treated as plain words. */
  astro?: boolean;
}

interface StartTag {
  /** Lower-cased. */
  tag: string;
  /** The offset of `<`. */
  at: number;
  /** The offset just after the tag's name. */
  afterName: number;
  /** The offset of the closing `>`. */
  end: number;
  selfClosing: boolean;
}

/** Line and column (1-based) of every offset, computed once. */
export function lineIndex(source: string): (offset: number) => [number, number] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return [lo + 1, offset - starts[lo]! + 1];
  };
}

/** Where an Astro template starts: after the closing `---` of the frontmatter, if any. */
function templateStart(source: string): number {
  const open = /^\s*---[^\S\n]*\r?\n/.exec(source);
  if (!open) return 0;
  const close = /\r?\n---[^\S\n]*(\r?\n|$)/g;
  close.lastIndex = open[0].length - 1;
  const m = close.exec(source);
  return m ? m.index + m[0].length : 0;
}

/** The end of a start tag beginning at `i` (the index after its name): the index of `>`. */
function tagEnd(source: string, i: number, braces: boolean): number {
  let quote: string | null = null;
  let depth = 0;
  for (; i < source.length; i++) {
    const c = source[i]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || (braces && c === "`")) {
      quote = c;
    } else if (braces && c === "{") {
      depth++;
    } else if (braces && c === "}") {
      depth = Math.max(0, depth - 1);
    } else if (c === ">" && depth === 0) {
      return i;
    }
  }
  return -1;
}

/** Every start tag, in order, with the bodies of raw elements stepped over. */
function* startTags(source: string, options: WalkOptions): Generator<StartTag> {
  let i = options.astro ? templateStart(source) : 0;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) return;
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    // Astro components are capitalised and render their own elements; plain HTML is any case.
    const name = (options.astro ? /^<([a-z][a-z0-9-]*)/ : /^<([a-zA-Z][a-zA-Z0-9-]*)/).exec(source.slice(lt, lt + 64));
    if (!name) {
      i = lt + 1;
      continue;
    }
    const tag = name[1]!.toLowerCase();
    const afterName = lt + name[0].length;
    const end = tagEnd(source, afterName, !!options.astro);
    if (end === -1) return;
    const selfClosing = source[end - 1] === "/";
    yield { tag, at: lt, afterName, end, selfClosing };
    i = end + 1;
    if (RAW.has(tag) && !selfClosing) {
      const close = source.toLowerCase().indexOf(`</${tag}`, i);
      i = close === -1 ? source.length : close;
    }
  }
}

/** `data-outboard-src="<file>:<line>:<column>"` right after each element's name;
 *  nothing else changes. Idempotent. */
export function annotateSource(source: string, file: string, options: WalkOptions = {}): string {
  const at = lineIndex(source);
  let out = "";
  let i = 0;
  for (const t of startTags(source, options)) {
    if (SKIP.has(t.tag) || source.slice(t.at, t.end + 1).includes(`${SOURCE_ATTR}=`)) continue;
    const [line, column] = at(t.at);
    const attr = file.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    out += `${source.slice(i, t.afterName)} ${SOURCE_ATTR}="${attr}:${line}:${column}"`;
    i = t.afterName;
  }
  return out + source.slice(i);
}

/** An element whose content is text only: where those words sit in the file. */
export interface TextElement {
  tag: string;
  line: number;
  column: number;
  /** The content's range, between the start tag and the end tag. */
  from: number;
  to: number;
  /** The words as a reader sees them: entities decoded, whitespace collapsed. */
  text: string;
  /** The same, a `<br>` kept as a newline. */
  lines: string;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** Every element whose content is only text (a `<br>` allowed), in order; never a `<pre>` or anything in one. */
export function textElements(source: string, options: WalkOptions = {}): TextElement[] {
  const at = lineIndex(source);
  const out: TextElement[] = [];
  // The end of the <pre> being walked: its whitespace is its content, which an edit of its words would flatten.
  let preEnd = 0;
  for (const t of startTags(source, options)) {
    if (t.at < preEnd) continue;
    if (t.tag === "pre") {
      const close = t.selfClosing ? -1 : source.toLowerCase().indexOf("</pre", t.end);
      preEnd = close === -1 ? (t.selfClosing ? 0 : source.length) : close;
      continue;
    }
    if (t.selfClosing || VOID.has(t.tag) || RAW.has(t.tag) || SKIP.has(t.tag)) continue;
    const from = t.end + 1;
    let to = source.indexOf("<", from);
    // A <br> inside the words keeps them one element's.
    while (to !== -1 && /^<br\s*\/?>/i.test(source.slice(to, to + 6))) to = source.indexOf("<", to + 1);
    if (to === -1 || !source.slice(to, to + t.tag.length + 2).toLowerCase().startsWith(`</${t.tag}`)) continue;
    const raw = source.slice(from, to);
    if (options.astro && /[{}]/.test(raw)) continue;
    const text = collapse(decodeEntities(raw.replace(/<br\s*\/?>/gi, " ")));
    if (!text) continue;
    const lines = raw.split(/<br\s*\/?>/i).map((l) => collapse(decodeEntities(l))).filter(Boolean).join("\n");
    const [line, column] = at(t.at);
    out.push({ tag: t.tag, line, column, from, to, text, lines });
  }
  return out;
}

export type FindResult = { found: TextElement } | { error: "missing" | "ambiguous" };

/** The element showing `words`: the one at `line:column` when that still
 *  shows them, else the only one in the file that does — or, of several,
 *  the only one with the tag the page showed them in. */
export function findText(source: string, words: string, place?: { line: number; column: number }, options: WalkOptions = {}, tag?: string): FindResult {
  const want = collapse(words);
  let all = textElements(source, options).filter((e) => e.text === want);
  const exact = place ? all.find((e) => e.line === place.line && e.column === place.column) : undefined;
  if (exact) return { found: exact };
  if (all.length > 1 && tag) {
    const tagged = all.filter((e) => e.tag === tag);
    if (tagged.length > 0) all = tagged;
  }
  if (all.length === 1) return { found: all[0]! };
  return { error: all.length === 0 ? "missing" : "ambiguous" };
}

/** The file with one element's words replaced: the content's leading and
 *  trailing whitespace kept, the new words escaped as HTML text — and, in a
 *  template (Astro, JSX), braces too, which would open an expression there.
 *  A newline in the words is a soft return: a `<br>`, written as the
 *  element already writes one. */
export function replaceText(source: string, el: TextElement, words: string, options: WalkOptions = {}): string {
  const raw = source.slice(el.from, el.to);
  const lead = /^\s*/.exec(raw)![0];
  const trail = /\s*$/.exec(raw)![0];
  const br = /<br\s*\/?>/i.exec(raw)?.[0] ?? (options.astro ? "<br />" : "<br>");
  let escaped = words.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  if (options.astro) escaped = escaped.replace(/\{/g, "&#123;").replace(/\}/g, "&#125;");
  escaped = escaped.split("\n").join(br);
  return source.slice(0, el.from) + lead + escaped + trail + source.slice(el.to);
}

/** `file:line:column` from `data-outboard-src`, read from the right (a file name may hold colons). */
export function parseSource(raw: string): { file: string; line: number; column: number } | null {
  const m = /^(.+):(\d+):(\d+)$/.exec(raw);
  return m ? { file: m[1]!, line: Number(m[2]), column: Number(m[3]) } : null;
}

// ---------------------------------------------------------------------------
// A page's words, for the release view: on a site without a corpus a
// page's HTML is its content, so its changes read as words — "Heading: old →
// new" — and as code only when its markup changed too.

const BLOCKS: Record<string, string> = {
  h1: "Heading", h2: "Heading", h3: "Heading", h4: "Heading", h5: "Heading", h6: "Heading",
  p: "Paragraph", li: "List item", blockquote: "Quote", figcaption: "Caption", caption: "Caption",
  td: "Table cell", th: "Table heading", dt: "Term", dd: "Description", summary: "Summary", legend: "Label", option: "Option",
  // Words of their own only outside a paragraph or a list item.
  a: "Link", button: "Button", label: "Label",
};
const INLINE = new Set(["a", "button", "label"]);
/** Formatting inside words: never words of its own. */
const FORMAT = new Set(["strong", "em", "b", "i", "u", "s", "small", "span", "code", "mark", "abbr", "time", "sup", "sub", "q", "cite", "kbd", "var", "data", "bdi", "bdo", "font"]);

export interface PageBlock {
  label: string;
  text: string;
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? "") : null;
};

/** The page's words in reading order: its title and description, then each
 *  block (a heading, a paragraph, a list item, a button …) that holds no
 *  other block — and words in a plain container (a `div` of text) as "Text". */
export function pageBlocks(source: string): PageBlock[] {
  const out: PageBlock[] = [];
  const stack: { tag: string; text: string[]; nested: boolean }[] = [];
  const finish = () => {
    const el = stack.pop()!;
    const text = collapse(el.text.join(""));
    const parent = stack[stack.length - 1];
    const inBlock = stack.some((s) => BLOCKS[s.tag] !== undefined && !INLINE.has(s.tag));
    const block = BLOCKS[el.tag] !== undefined ? !(INLINE.has(el.tag) && inBlock) : !FORMAT.has(el.tag) && !inBlock;
    if (block && !el.nested && text) out.push({ label: BLOCKS[el.tag] ?? "Text", text });
    if (parent) {
      parent.text.push(el.text.join(""));
      if ((block && text) || el.nested) parent.nested = true;
    }
  };
  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    const text = source.slice(i, lt === -1 ? source.length : lt);
    if (text && stack.length > 0) stack[stack.length - 1]!.text.push(decodeEntities(text));
    if (lt === -1) break;
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    const close = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/.exec(source.slice(lt, lt + 64));
    if (close) {
      const tag = close[1]!.toLowerCase();
      const at = stack.map((s) => s.tag).lastIndexOf(tag);
      if (at !== -1) while (stack.length > at) finish();
      i = lt + close[0].length;
      continue;
    }
    const name = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(source.slice(lt, lt + 64));
    if (!name) {
      if (stack.length > 0) stack[stack.length - 1]!.text.push("<");
      i = lt + 1;
      continue;
    }
    const tag = name[1]!.toLowerCase();
    const end = tagEnd(source, lt + name[0].length, false);
    if (end === -1) break;
    const startTag = source.slice(lt, end + 1);
    i = end + 1;
    if (tag === "meta" && (attr(startTag, "name") ?? "").toLowerCase() === "description") {
      const content = collapse(decodeEntities(attr(startTag, "content") ?? ""));
      if (content) out.push({ label: "Page description", text: content });
      continue;
    }
    if (RAW.has(tag)) {
      const stop = source.toLowerCase().indexOf(`</${tag}`, i);
      const body = source.slice(i, stop === -1 ? source.length : stop);
      if (tag === "title" && collapse(decodeEntities(body))) out.push({ label: "Page title", text: collapse(decodeEntities(body)) });
      i = stop === -1 ? source.length : source.indexOf(">", stop) + 1 || source.length;
      continue;
    }
    if (VOID.has(tag) || startTag.endsWith("/>")) {
      if (tag === "br" && stack.length > 0) stack[stack.length - 1]!.text.push(" ");
      continue;
    }
    stack.push({ tag, text: [], nested: false });
  }
  while (stack.length > 0) finish();
  return out;
}

/** The page with its words taken out: what changed when this differs is markup. */
function skeleton(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) break;
    const name = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(source.slice(lt, lt + 64));
    const closing = /^<\/[a-zA-Z][^>]*>/.exec(source.slice(lt, lt + 64));
    if (closing) {
      out += closing[0].toLowerCase();
      i = lt + closing[0].length;
      continue;
    }
    if (!name) {
      i = lt + 1;
      continue;
    }
    const tag = name[1]!.toLowerCase();
    const end = tagEnd(source, lt + name[0].length, false);
    if (end === -1) break;
    let startTag = source.slice(lt, end + 1);
    if (tag === "meta" && (attr(startTag, "name") ?? "").toLowerCase() === "description") startTag = startTag.replace(/\scontent\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, "");
    out += startTag.replace(/\s+/g, " ");
    i = end + 1;
    if (tag === "script" || tag === "style") {
      const stop = source.toLowerCase().indexOf(`</${tag}`, i);
      out += source.slice(i, stop === -1 ? source.length : stop);
      i = stop === -1 ? source.length : stop;
    }
  }
  return out;
}

/** How a page's words changed, block by block, and whether its markup did too. */
export function pageWordChanges(before: string | null, after: string | null, max = 20): { items: { label: string; change: "added" | "removed" | "changed"; before?: string; after?: string }[]; markup: boolean } {
  const a = before === null ? [] : pageBlocks(before);
  const b = after === null ? [] : pageBlocks(after);
  const markup = before === null || after === null || skeleton(before) !== skeleton(after);
  // The longest common run of unchanged blocks; what lies between is changed.
  const key = (x: PageBlock) => `${x.label}\0${x.text}`;
  const n = Math.min(a.length, 600);
  const m = Math.min(b.length, 600);
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let x = n - 1; x >= 0; x--) for (let y = m - 1; y >= 0; y--) lcs[x]![y] = key(a[x]!) === key(b[y]!) ? lcs[x + 1]![y + 1]! + 1 : Math.max(lcs[x + 1]![y]!, lcs[x]![y + 1]!);
  const items: { label: string; change: "added" | "removed" | "changed"; before?: string; after?: string }[] = [];
  let removed: PageBlock[] = [];
  let added: PageBlock[] = [];
  const flush = () => {
    // A block removed and one of the same kind added in its place is one change.
    while (removed.length > 0 || added.length > 0) {
      const r = removed[0];
      const k = r ? added.findIndex((x) => x.label === r.label) : -1;
      if (r && k !== -1) {
        for (const x of added.splice(0, k)) items.push({ label: x.label, change: "added", after: x.text });
        items.push({ label: r.label, change: "changed", before: r.text, after: added.shift()!.text });
        removed.shift();
      } else if (r) {
        items.push({ label: r.label, change: "removed", before: r.text });
        removed.shift();
      } else {
        for (const x of added) items.push({ label: x.label, change: "added", after: x.text });
        added = [];
      }
    }
    removed = [];
  };
  let x = 0;
  let y = 0;
  while (x < n || y < m) {
    if (x < n && y < m && key(a[x]!) === key(b[y]!)) {
      flush();
      x++;
      y++;
    } else if (y < m && (x === n || lcs[x]![y + 1]! >= lcs[x + 1]![y]!)) added.push(b[y++]!);
    else removed.push(a[x++]!);
  }
  flush();
  return { items: items.slice(0, max), markup };
}
