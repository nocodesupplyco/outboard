// Markdown in and out of the editor's blocks. Markdown is how a page
// is stored here, never what the person sees: the editor shows formatted
// text, and typed Markdown is a shortcut (model.ts › inputRule).
//
// The reader knows what the editor shows — headings, paragraphs, lists,
// quotes, code, rules, and bold, italic, code and links inline — and keeps
// everything else as a raw block holding its source verbatim: a table, an
// image, an embed, a bound group, a directive. HTML of the plain kind (a
// CMS's rich text: paragraphs, headings, lists, links) reads as the blocks
// it is and an edited one is written back as HTML (html.ts); any other
// element stays raw, one block an element, a picture drawn as the picture. The writer gives back
// the exact source of every unit the person did not touch (a list is one
// unit), with the gaps between them as they were, so opening and saving a
// page changes only what was edited. What it writes for an edited block
// follows Outboard Data's serializer (`@nocodesupplyco/outboard-data/document` › serialize.ts):
// its escaping (convention 10), list nesting by the parent marker's width,
// numbering from 1, one blank line between blocks.

import { blockHtml, htmlLabel, type LinkAttrs, listHtml, readHtml, splitHtml } from "./html.js";
import { type Block, type Mark, MARK_ORDER, newKey, normalize, type Origin, type Run } from "./model.js";

// ---------------------------------------------------------------- inline

const INLINE_ESCAPE = /[\\`*_[\]]/g;
export const escapeInline = (text: string): string => text.replace(INLINE_ESCAPE, (c) => `\\${c}`);
/** A line of prose that would otherwise read back as something else: a
 *  heading, quote, list item, rule or setext underline, a fence, a table,
 *  HTML, a directive or an image. A number's delimiter takes the backslash
 *  (a backslash before a digit is no escape). */
export function escapeBlockStart(line: string): string {
  const n = /^(\d+)([.)])(\s|$)/.exec(line);
  if (n) return `${n[1]}\\${line.slice(n[1]!.length)}`;
  if (/^#{1,6}(?:\s|$)/.test(line) || /^[>+-](?:\s|$)/.test(line) || /^[-=]+\s*$/.test(line) || /^(?:`{3,}|~{3,}|\||<[a-zA-Z!/?]|:{2,}|!\[)/.test(line)) return `\\${line}`;
  return line;
}

interface Style {
  marks: Mark[];
  href?: string;
}

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|>~<"'&$%^=:;,/?@]/;

/** Inline Markdown to runs. `stop` is the closer being looked for; the
 *  result says where it closed, or -1 when it never did. */
function inlineFrom(src: string, i: number, style: Style, stop: string | null, out: Run[]): number {
  let text = "";
  const flush = () => {
    if (text !== "") out.push({ text, ...(style.marks.length ? { marks: [...style.marks] } : {}), ...(style.href ? { href: style.href } : {}) });
    text = "";
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\\" && i + 1 < src.length && ESCAPABLE.test(src[i + 1]!)) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (stop === "]" && c === "]") {
      flush();
      return i;
    }
    if (c === "*" || c === "_") {
      let n = 0;
      while (src[i + n] === c) n++;
      const prev = i > 0 ? src[i - 1]! : " ";
      const next = src[i + n] ?? " ";
      // Closing: the stop's delimiter, after a non-space.
      if (stop && stop[0] === c && n >= stop.length && !/\s/.test(prev)) {
        flush();
        return i;
      }
      const intraword = c === "_" && /[\p{L}\p{N}]/u.test(prev);
      if (!/\s/.test(next) && !intraword) {
        const len = n >= 2 ? 2 : 1;
        const mark: Mark = len === 2 ? "strong" : "em";
        const inner: Run[] = [];
        const marks = style.marks.includes(mark) ? style.marks : [...style.marks, mark];
        const close = inlineFrom(src, i + len, { ...style, marks }, c.repeat(len), inner);
        if (close >= 0) {
          flush();
          out.push(...inner);
          i = close + len;
          continue;
        }
      }
      text += src.slice(i, i + n);
      i += n;
      continue;
    }
    if (c === "`") {
      let n = 0;
      while (src[i + n] === "`") n++;
      const fence = "`".repeat(n);
      const end = src.indexOf(fence, i + n);
      if (end > 0 && src[end + n] !== "`") {
        flush();
        let code = src.slice(i + n, end);
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ")) code = code.slice(1, -1);
        out.push({ text: code, marks: [...new Set([...style.marks, "code" as Mark])] });
        i = end + n;
        continue;
      }
      text += fence;
      i += n;
      continue;
    }
    if (c === "[" && !style.href) {
      const inner: Run[] = [];
      const close = inlineFrom(src, i + 1, style, "]", inner);
      if (close >= 0 && src[close + 1] === "(") {
        const end = linkEnd(src, close + 2);
        if (end > 0) {
          const href = src.slice(close + 2, end).trim().replace(/^<(.*)>$/, "$1");
          flush();
          out.push(...inner.map((r) => ({ ...r, href })));
          i = end + 1;
          continue;
        }
      }
      text += c;
      i += 1;
      continue;
    }
    if (c === "<" && !style.href) {
      const m = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/.exec(src.slice(i));
      if (m) {
        flush();
        out.push({ text: m[1]!, ...(style.marks.length ? { marks: [...style.marks] } : {}), href: m[1]! });
        i += m[0].length;
        continue;
      }
    }
    text += c;
    i += 1;
  }
  flush();
  return stop ? -1 : i;
}

/** The `)` that ends a link's target, allowing balanced parentheses. */
function linkEnd(src: string, from: number): number {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "\n") return -1;
    if (c === "(") depth++;
    else if (c === ")") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

export function parseInline(src: string): Run[] {
  const out: Run[] = [];
  inlineFrom(src, 0, { marks: [] }, null, out);
  return normalize(out);
}

function wrap(core: string, marks: Set<Mark>): string {
  if (core === "") return core;
  let s = core;
  if (marks.has("em")) s = `*${s}*`;
  if (marks.has("strong")) s = `**${s}**`;
  return s;
}

/** Runs to inline Markdown: link outermost, then strong, then em — the
 *  canonical order — with marks hugging the words, never the spaces. */
export function serializeInline(runs: Run[]): string {
  let out = "";
  let i = 0;
  while (i < runs.length) {
    const href = runs[i]!.href;
    let j = i;
    while (j < runs.length && runs[j]!.href === href) j++;
    const group = runs.slice(i, j);
    const body = group
      .map((r) => {
        const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.text)!;
        const [, lead = "", core = "", trail = ""] = m;
        const marks = new Set(r.marks ?? []);
        const inner = marks.has("code") ? codeSpan(core) : escapeInline(core);
        return lead + wrap(inner, marks) + trail;
      })
      .join("");
    out += href ? `[${body}](${href})` : body;
    i = j;
  }
  return out;
}

function codeSpan(text: string): string {
  if (text === "") return "";
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

// ---------------------------------------------------------------- blocks

export interface Source {
  /** The Markdown the blocks were read from. */
  text: string;
  /** Each unit's span in it, by unit number. */
  units: { from: number; to: number }[];
  /** The body is written in HTML more than in Markdown: what's edited or added is written as HTML too. */
  html?: boolean;
  /** What its HTML links carry besides an address, by address. */
  links?: LinkAttrs;
}

export interface Parsed {
  blocks: Block[];
  source: Source;
}

const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** A button line (Outboard Data's CTA convention): `→ [Label](target)`, its style a trailing `{secondary}`. */
const BUTTON = /^→ \[(.+)\]\((.+)\)(?: \{(secondary|learn|contact)\})?$/;

/** A fenced embed (Outboard Data's ```` ```embed <component> ```` with its props as a JSON object); null when it isn't one the editor can hold. */
export function embedOf(info: string, body: string): { component: string; props: Record<string, unknown> } | null {
  const m = /^embed\s+([A-Za-z][A-Za-z0-9._-]{0,63})$/.exec(info);
  if (!m) return null;
  if (body.trim() === "") return { component: m[1]!, props: {} };
  try {
    const props = JSON.parse(body) as unknown;
    return props && typeof props === "object" && !Array.isArray(props) ? { component: m[1]!, props: props as Record<string, unknown> } : null;
  } catch {
    return null;
  }
}

/** What a raw block is, in a word, for its card. */
function rawLabel(first: string, lang?: string): string {
  if (lang !== undefined) {
    if (lang.startsWith("embed")) return "Embed";
    if (lang === "pages") return "Pages";
  }
  if (/^\s*\|/.test(first)) return "Table";
  if (/^\s*!\[/.test(first)) return "Image";
  if (/^\s*</.test(first)) return "HTML";
  if (/^\s*:{2,}/.test(first)) return "Block";
  return "Markdown";
}

/** A backslash hard break is a line break in the text, like any other
 *  (Outboard Data keeps a paragraph's breaks as newlines). */
const hardBreak = (line: string, more: boolean): string => (more && /(^|[^\\])(\\\\)*\\$/.test(line) ? line.slice(0, -1) : line);

/** Markdown to blocks. Never throws: what it cannot show stays raw. */
export function parseMarkdown(text: string): Parsed {
  const src = text.replace(/\r\n?/g, "\n");
  const lines = src.split("\n");
  // Offsets of each line's start.
  const starts: number[] = [];
  let acc = 0;
  for (const l of lines) {
    starts.push(acc);
    acc += l.length + 1;
  }
  const lineEnd = (n: number) => starts[n]! + lines[n]!.length;
  const blocks: Block[] = [];
  const units: { from: number; to: number }[] = [];
  const unit = (from: number, to: number, made: Omit<Block, "origin" | "key">[]) => {
    const u = units.length;
    units.push({ from: starts[from]!, to: lineEnd(to) });
    made.forEach((b, index) => blocks.push({ key: newKey(), ...b, origin: { unit: u, index, size: made.length } satisfies Origin }));
  };
  const blank = (n: number) => /^\s*$/.test(lines[n] ?? "");
  const links: LinkAttrs = {};
  let fromHtml = 0;
  let n = 0;
  while (n < lines.length) {
    const line = lines[n]!;
    if (blank(n)) {
      n++;
      continue;
    }
    // Fenced code (or a fenced embed, bound group: raw).
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const info = fence[2]!.trim();
      let end = n + 1;
      while (end < lines.length && !new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`).test(lines[end]!)) end++;
      const close = Math.min(end, lines.length - 1);
      const body = lines.slice(n + 1, end).join("\n");
      const embed = end < lines.length ? embedOf(info, body) : null;
      if (embed) unit(n, close, [{ type: "embed", runs: [], ...embed }]);
      else if (end >= lines.length || /^(embed\b|pages$)/.test(info)) unit(n, close, [{ type: "raw", runs: [], text: lines.slice(n, close + 1).join("\n"), label: rawLabel(line, info) }]);
      else unit(n, close, [{ type: "code", runs: [], text: body, ...(info ? { lang: info } : {}) }]);
      n = close + 1;
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      unit(n, n, [{ type: "h", level: h[1]!.length, runs: parseInline(h[2] ?? "") }]);
      n++;
      continue;
    }
    if (RULE.test(line)) {
      unit(n, n, [{ type: "hr", runs: [] }]);
      n++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      let end = n;
      while (end + 1 < lines.length && /^ {0,3}>/.test(lines[end + 1]!)) end++;
      const body = lines.slice(n, end + 1).map((l) => l.replace(/^ {0,3}> ?/, ""));
      // A quote holding other blocks (a list, a heading, a blank line) stays as written.
      if (body.some((l) => l.trim() === "" || LIST_ITEM.test(l) || HEADING.test(l) || /^>/.test(l))) unit(n, end, [{ type: "raw", runs: [], text: lines.slice(n, end + 1).join("\n"), label: "Quote" }]);
      else unit(n, end, [{ type: "quote", runs: parseInline(body.map((l, i) => hardBreak(l.replace(/[ \t]+$/, ""), i < body.length - 1)).join("\n")) }]);
      n = end + 1;
      continue;
    }
    if (LIST_ITEM.exec(line) && !/^ {4,}/.test(line)) {
      const parsed = readList(lines, n);
      if (parsed?.complex) {
        unit(n, parsed.end, [{ type: "raw", runs: [], text: lines.slice(n, parsed.end + 1).join("\n"), label: "List" }]);
        n = parsed.end + 1;
        continue;
      }
      if (parsed) {
        unit(n, parsed.end, parsed.items);
        n = parsed.end + 1;
        continue;
      }
    }
    // A paragraph: lines up to a blank or the start of another construct.
    let end = n;
    while (
      end + 1 < lines.length &&
      !blank(end + 1) &&
      !HEADING.test(lines[end + 1]!) &&
      !FENCE.test(lines[end + 1]!) &&
      !/^ {0,3}>/.test(lines[end + 1]!) &&
      !RULE.test(lines[end + 1]!) &&
      !(/^ {0,3}([-*+]|1[.)]) +\S/.test(lines[end + 1]!))
    )
      end++;
    const para = lines.slice(n, end + 1);
    const first = para[0]!;
    // HTML: each element a unit of its own, read as the blocks it is when
    // it is plain, kept as written when it holds more. An element left
    // open at a blank line goes on through the HTML that follows it.
    if (/^\s*<[a-zA-Z!]/.test(first)) {
      let last = end;
      let split = splitHtml(lines.slice(n, last + 1).join("\n"));
      while (split === "open" && last - n < 400) {
        let k = last + 1;
        while (k < lines.length && blank(k)) k++;
        if (k >= lines.length || !/^\s*</.test(lines[k]!)) break;
        last = k;
        while (last + 1 < lines.length && !blank(last + 1)) last++;
        split = splitHtml(lines.slice(n, last + 1).join("\n"));
      }
      if (split && split !== "open") {
        const text = lines.slice(n, last + 1).join("\n");
        for (const el of split) {
          const html = text.slice(el.from, el.to);
          const made = readHtml(html, links)?.[0]?.blocks ?? [{ type: "raw" as const, runs: [], text: html, label: htmlLabel(html, el.name) }];
          const u = units.length;
          units.push({ from: starts[n]! + el.from, to: starts[n]! + el.to });
          made.forEach((b, index) => blocks.push({ key: newKey(), ...b, origin: { unit: u, index, size: made.length } }));
        }
        fromHtml += split.length;
        n = last + 1;
        continue;
      }
    }
    const raw =
      /^\s*\|/.test(first) || // a table
      /^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(para.join(" ")) || // an image alone
      /^\s*<[a-zA-Z!/]/.test(first) || // HTML
      /^\s*:{2,}/.test(first) || // a directive
      /^ {4,}/.test(first) || // indented code
      (para.length > 1 && /^ {0,3}(=+|-+)\s*$/.test(para[para.length - 1]!)); // a setext heading
    const button = para.length === 1 ? BUTTON.exec(first.trim()) : null;
    if (button) unit(n, end, [{ type: "button", runs: [], text: parseInline(button[1]!).map((r) => r.text).join(""), target: button[2]!, intent: (button[3] as Block["intent"]) ?? "primary-convert" }]);
    else if (raw) unit(n, end, [{ type: "raw", runs: [], text: para.join("\n"), label: rawLabel(first) }]);
    else unit(n, end, [{ type: "p", runs: parseInline(para.map((l, i) => hardBreak(l.replace(/^ {1,3}/, "").replace(/[ \t]+$/, ""), i < para.length - 1)).join("\n")) }]);
    n = end + 1;
  }
  const html = fromHtml > 0 && fromHtml * 2 >= units.length;
  return { blocks, source: { text: src, units, ...(html ? { html } : {}), ...(Object.keys(links).length ? { links } : {}) } };
}

/** A list as flat items with levels; `complex` when it holds what an item
 *  line can't (a paragraph or code inside an item): then it stays raw, whole. */
function readList(lines: string[], start: number): { end: number; items: Omit<Block, "origin" | "key">[]; complex: boolean } | null {
  const items: Omit<Block, "origin" | "key">[] = [];
  // Each open level's content column, and its marker kind.
  const stack: { indent: number; content: number }[] = [];
  let n = start;
  let last = start;
  let complex = false;
  while (n < lines.length) {
    const line = lines[n]!;
    if (/^\s*$/.test(line)) {
      // A blank line: the list goes on only if an item follows.
      let k = n + 1;
      while (k < lines.length && /^\s*$/.test(lines[k]!)) k++;
      const m = k < lines.length ? LIST_ITEM.exec(lines[k]!) : null;
      // An item's own paragraph or code after a blank line: more than an item line holds.
      if (!m && k < lines.length && stack.length > 0 && lines[k]!.search(/\S/) >= stack[stack.length - 1]!.content - 1 && lines[k]!.search(/\S/) > 0) {
        complex = true;
        break;
      }
      if (!m || (stack.length > 0 && m[1]!.length < stack[0]!.indent)) break;
      n = k;
      continue;
    }
    const m = LIST_ITEM.exec(line);
    if (m && !(HEADING.test(line) || RULE.test(line))) {
      const indent = m[1]!.length;
      while (stack.length > 0 && indent < stack[stack.length - 1]!.content) stack.pop();
      if (stack.length === 0 && items.length > 0 && indent > 3) {
        complex = true;
        break;
      }
      const level = stack.length;
      const marker = m[2]!;
      // Another kind of marker at the top starts another list.
      const kind = /\d/.test(marker) ? "number" : "bullet";
      if (level === 0 && items.length > 0 && items.find((it) => it.level === 0)?.list !== kind) break;
      const content = indent + marker.length + Math.max(1, Math.min(4, m[3]!.length));
      stack.push({ indent, content });
      items.push({ type: "li", list: kind, level, runs: parseInline(m[4]!) });
      last = n;
      n++;
      continue;
    }
    // A continuation line, indented under the item: part of its text.
    const top = stack[stack.length - 1];
    if (top && /^\s/.test(line) && line.search(/\S/) >= top.content - 1 && items.length > 0) {
      if (/^\s*([-*+]|\d+[.)]) /.test(line) || FENCE.test(line.trim()) || HEADING.test(line.trim())) {
        complex = true;
        break;
      }
      const it = items[items.length - 1]!;
      it.runs = parseInline(`${serializeInline(it.runs)}\n${line.trim()}`);
      last = n;
      n++;
      continue;
    }
    if (top && !/^\s/.test(line) && !LIST_ITEM.test(line)) {
      // Lazy continuation of a paragraph item.
      if (n === last + 1) {
        const it = items[items.length - 1]!;
        it.runs = parseInline(`${serializeInline(it.runs)}\n${line.trim()}`);
        last = n;
        n++;
        continue;
      }
    }
    break;
  }
  if (complex) return { end: listExtent(lines, start), items: [], complex: true };
  return items.length > 0 ? { end: last, items, complex: false } : null;
}

/** Where a list that holds more than item lines ends: at a blank line
 *  followed by something neither an item nor indented under one. */
function listExtent(lines: string[], start: number): number {
  let last = start;
  let n = start + 1;
  while (n < lines.length) {
    if (/^\s*$/.test(lines[n]!)) {
      let k = n + 1;
      while (k < lines.length && /^\s*$/.test(lines[k]!)) k++;
      if (k < lines.length && (LIST_ITEM.test(lines[k]!) || /^\s/.test(lines[k]!))) {
        n = k;
        continue;
      }
      break;
    }
    if (!/^\s/.test(lines[n]!) && !LIST_ITEM.test(lines[n]!) && /^\s*$/.test(lines[n - 1]!)) break;
    last = n;
    n++;
  }
  return last;
}

/** A block's text as lines, each trimmed: Markdown reads no meaning into
 *  leading or trailing spaces, so a split at a space writes cleanly. */
const lines = (text: string): string[] => text.split("\n").map((l) => l.trim());

/** One block as Markdown, as Outboard Data's serializer writes it. `number`
 *  is a list item's place among its siblings; `indent` its leading spaces. */
function blockMarkdown(b: Block, indent = "", number = 1): string {
  switch (b.type) {
    case "h":
      // A closing `#` would read as the heading's optional closing sequence.
      return `${"#".repeat(Math.min(6, Math.max(1, b.level ?? 2)))} ${serializeInline(b.runs).replace(/\n/g, " ").trim().replace(/(^|\s)(#+)$/, (_, sp: string, h: string) => `${sp}\\${h}`)}`;
    case "p":
      return lines(serializeInline(b.runs)).map(escapeBlockStart).join("\n");
    case "quote":
      return lines(serializeInline(b.runs))
        .map((l) => `> ${escapeBlockStart(l)}`.trimEnd())
        .join("\n");
    case "li": {
      const marker = b.list === "number" ? `${number}. ` : "- ";
      const pad = indent + " ".repeat(marker.length);
      return `${indent}${marker}${lines(serializeInline(b.runs))
        .map((l, i) => (i === 0 ? escapeBlockStart(l) : `${pad}${escapeBlockStart(l)}`))
        .join("\n")}`;
    }
    case "code": {
      const text = b.text ?? "";
      const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
      const fence = "`".repeat(longest + 1);
      return `${fence}${b.lang ?? ""}\n${text}\n${fence}`;
    }
    case "hr":
      return "---";
    case "raw":
      return b.text ?? "";
    case "embed": {
      // As Outboard Data's serializer writes it: props as indented JSON, none written as nothing.
      const props = b.props && Object.keys(b.props).length ? `${JSON.stringify(b.props, null, 2)}\n` : "";
      return `\`\`\`embed ${b.component ?? "embed"}\n${props}\`\`\``;
    }
    case "button": {
      const label = serializeInline([{ text: (b.text ?? "").replace(/\s+/g, " ").trim() || "Button" }]);
      const target = (b.target ?? "").trim().replace(/\s+/g, "%20") || "#";
      return `→ [${label}](${target})${b.intent && b.intent !== "primary-convert" ? ` {${b.intent}}` : ""}`;
    }
  }
}

/** Consecutive list items as one list: nesting by the parent marker's
 *  width, each level numbered from 1. */
function listMarkdown(items: Block[]): string {
  const lines: string[] = [];
  const stack: { level: number; indent: string; count: number; width: number; list: string }[] = [];
  for (const it of items) {
    const level = it.level ?? 0;
    while (stack.length > 0 && stack[stack.length - 1]!.level > level) stack.pop();
    let top = stack[stack.length - 1];
    if (!top || top.level < level) {
      const parent = top;
      const indent = parent ? parent.indent + " ".repeat(parent.width) : "";
      top = { level, indent, count: 0, width: 2, list: it.list ?? "bullet" };
      stack.push(top);
    }
    if (top.list !== (it.list ?? "bullet")) {
      top.list = it.list ?? "bullet";
      top.count = 0;
    }
    top.count += 1;
    const marker = it.list === "number" ? `${top.count}. ` : "- ";
    top.width = marker.length;
    lines.push(blockMarkdown(it, top.indent, top.count));
  }
  return lines.join("\n");
}

/** The kind of the last top-level item in a run of list items. */
function lastTop(items: Block[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) if ((items[i]!.level ?? 0) === 0) return items[i]!.list;
  return undefined;
}

/** Blocks back to Markdown: every untouched unit exactly as it was read,
 *  with the gap before it; everything else written fresh. */
export function serializeMarkdown(blocks: Block[], source?: Source): string {
  // Group into units: a run of list items is one unit, anything else alone.
  const groups: Block[][] = [];
  for (const b of blocks) {
    const last = groups[groups.length - 1];
    if (b.type === "li" && last && last[0]!.type === "li" && !((b.level ?? 0) === 0 && b.list !== lastTop(last))) last.push(b);
    else groups.push([b]);
  }
  const intact = (g: Block[]): number | null => {
    if (!source) return null;
    const o = g[0]!.origin;
    if (!o || o.index !== 0 || o.size !== g.length) return null;
    return g.every((b, i) => b.origin?.unit === o.unit && b.origin.index === i) ? o.unit : null;
  };
  let out = "";
  let prev: number | null = null;
  for (const g of groups) {
    const u = intact(g);
    let text: string;
    if (u !== null) text = source!.text.slice(source!.units[u]!.from, source!.units[u]!.to);
    else if (g[0]!.type === "li") text = source?.html ? listHtml(g, source.links) : listMarkdown(g);
    else {
      text = (source?.html ? blockHtml(g[0]!, source.links) : null) ?? blockMarkdown(g[0]!);
      // An empty paragraph or quote has nothing to write.
      if ((g[0]!.type === "p" || g[0]!.type === "quote") && blockMarkdown({ ...g[0]!, type: "p" }).trim() === "") {
        prev = null;
        continue;
      }
    }
    if (out === "" && u === 0) out = source!.text.slice(0, source!.units[0]!.from);
    else if (out !== "") out += u !== null && prev !== null && u === prev + 1 ? source!.text.slice(source!.units[prev]!.to, source!.units[u]!.from) : "\n\n";
    out += text;
    prev = u;
  }
  if (out === "") return "";
  // Keep the source's own ending when nothing at the end changed.
  if (source && prev !== null && prev === source.units.length - 1) return out + source.text.slice(source.units[prev]!.to);
  return `${out}\n`;
}

/** The same Markdown back when nothing changed: the round trip's test. */
export function roundTrip(text: string): string {
  const p = parseMarkdown(text);
  return serializeMarkdown(p.blocks, p.source);
}

export { MARK_ORDER };
