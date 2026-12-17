// HTML in a Markdown body, in and out of the editor's blocks. A body moved
// over from a CMS is often its rich text as HTML — `<p>`, `<h2>`, `<em>`,
// links — one element after another, which Markdown allows and renders as
// written. The reader takes the plain ones as the blocks they are, so they
// edit as formatted text like any other; an element carrying more than the
// editor holds (a class, an image, a figure, an embed) is left for the
// caller to keep as a raw block. The writer gives an edited block back as
// HTML, so a body written in HTML stays in HTML.

import { type Block, type Mark, normalize, type Run } from "./model.js";

type Made = Omit<Block, "origin" | "key">;

/** One element of a body's HTML: its span in the text, and its blocks (a list is several). */
export interface HtmlUnit {
  from: number;
  to: number;
  blocks: Made[];
}

/** What a link carried besides its address (`target`, `rel`), by address, to write back with it. */
export type LinkAttrs = Record<string, string>;

const TAG = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

interface Tag {
  close: boolean;
  name: string;
  attrs: string;
  length: number;
}

function tagAt(src: string, i: number): Tag | null {
  const m = TAG.exec(src.slice(i, i + 2048));
  return m ? { close: m[1] === "/", name: m[2]!.toLowerCase(), attrs: m[3]!.trim(), length: m[0].length } : null;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  rarr: "→",
  larr: "←",
  middot: "·",
  bull: "•",
  zwj: "\u200d",
  zwnj: "\u200c",
};

/** Text with its entities read; null when it holds one this doesn't know. */
function decode(text: string): string | null {
  let unknown = false;
  const out = text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
    } else if (name in ENTITIES) return ENTITIES[name]!;
    unknown = true;
    return whole;
  });
  return unknown ? null : out;
}

const encode = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, "&nbsp;");
const encodeAttr = (text: string): string => encode(text).replace(/"/g, "&quot;");

const MARKS: Record<string, Mark> = { em: "em", i: "em", strong: "strong", b: "strong", code: "code" };

interface Style {
  marks: Mark[];
  href?: string;
}

/** Inline HTML from `i` up to the tag that ends it: `</close>`, or where
 *  `lists` is set a nested list's opening tag. Returns that tag's place;
 *  -1 for anything the editor's runs can't hold. */
function inlineFrom(src: string, i: number, close: string, style: Style, out: Run[], links: LinkAttrs, lists: boolean): number {
  const push = (text: string) => {
    if (text !== "") out.push({ text, ...(style.marks.length ? { marks: [...style.marks] } : {}), ...(style.href ? { href: style.href } : {}) });
  };
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) return -1;
    if (lt > i) {
      const text = decode(src.slice(i, lt));
      if (text === null) return -1;
      push(text.replace(/[ \t\n]+/g, " "));
    }
    const tag = tagAt(src, lt);
    if (!tag) return -1;
    if (tag.close) return tag.name === close ? lt : -1;
    if (lists && (tag.name === "ul" || tag.name === "ol")) return lt;
    if (tag.name === "br") {
      if (tag.attrs) return -1;
      push("\n");
      i = lt + tag.length;
      continue;
    }
    let inner: Style;
    if (tag.name in MARKS) {
      if (tag.attrs) return -1;
      const mark = MARKS[tag.name]!;
      inner = { ...style, marks: style.marks.includes(mark) ? style.marks : [...style.marks, mark] };
    } else if (tag.name === "a") {
      if (style.href) return -1;
      let href: string | null = null;
      const rest: string[] = [];
      for (const m of tag.attrs.matchAll(ATTR)) {
        const name = m[1]!.toLowerCase();
        if (name === "href") href = decode(m[2] ?? m[3] ?? m[4] ?? "");
        else if (name === "target" || name === "rel") rest.push(m[0]);
        else return -1;
      }
      if (!href) return -1;
      if (rest.length) links[href] = rest.join(" ");
      inner = { ...style, href };
    } else return -1;
    const end = inlineFrom(src, lt + tag.length, tag.name, inner, out, links, false);
    if (end < 0) return -1;
    i = end + tagAt(src, end)!.length;
  }
  return -1;
}

/** Runs as a block holds them: no space at either end, or around a line break. */
function tidy(runs: Run[]): Run[] {
  const out = normalize(runs).map((r) => ({ ...r }));
  for (let i = 0; i < out.length; i++) {
    const r = out[i]!;
    if (i === 0 || out[i - 1]!.text.endsWith("\n")) r.text = r.text.replace(/^ +/, "");
    if (i === out.length - 1 || out[i + 1]!.text.startsWith("\n")) r.text = r.text.replace(/ +$/, "");
    r.text = r.text.replace(/ *\n */g, "\n");
  }
  return normalize(out);
}

const space = (src: string, i: number): number => {
  while (i < src.length && /\s/.test(src[i]!)) i++;
  return i;
};

/** A list from its opening tag at `i`: its items, flat, with levels. Returns where it ends, or -1. */
function listFrom(src: string, i: number, level: number, items: Made[], links: LinkAttrs): number {
  const open = tagAt(src, i);
  if (!open || open.close || open.attrs || (open.name !== "ul" && open.name !== "ol") || level > 8) return -1;
  const list = open.name === "ol" ? "number" : "bullet";
  i = space(src, i + open.length);
  for (;;) {
    const tag = tagAt(src, i);
    if (!tag) return -1;
    if (tag.close) return tag.name === open.name ? i + tag.length : -1;
    if (tag.name !== "li" || tag.attrs) return -1;
    const runs: Run[] = [];
    let at = inlineFrom(src, i + tag.length, "li", { marks: [] }, runs, links, true);
    if (at < 0) return -1;
    items.push({ type: "li", list, level, runs: tidy(runs) });
    // Lists nested in the item, then its end.
    for (;;) {
      const next = tagAt(src, at);
      if (!next) return -1;
      if (next.close) {
        if (next.name !== "li") return -1;
        at += next.length;
        break;
      }
      at = listFrom(src, at, level + 1, items, links);
      if (at < 0) return -1;
      at = space(src, at);
    }
    i = space(src, at);
  }
}

/** A run of HTML as the editor's blocks, an element a unit: paragraphs,
 *  headings, quotes, lists and rules holding bold, italic, code, links and
 *  line breaks, with no attribute but a link's own. Null when any of it is
 *  more than that: then it stays as written. */
export function readHtml(src: string, links: LinkAttrs = {}): HtmlUnit[] | null {
  const units: HtmlUnit[] = [];
  const found: LinkAttrs = {};
  let i = space(src, 0);
  while (i < src.length) {
    const tag = tagAt(src, i);
    if (!tag || tag.close || tag.attrs) return null;
    const from = i;
    const heading = /^h([1-6])$/.exec(tag.name);
    if (tag.name === "hr") {
      i += tag.length;
      units.push({ from, to: i, blocks: [{ type: "hr", runs: [] }] });
    } else if (tag.name === "ul" || tag.name === "ol") {
      const items: Made[] = [];
      i = listFrom(src, i, 0, items, found);
      if (i < 0 || items.length === 0) return null;
      units.push({ from, to: i, blocks: items });
    } else if (tag.name === "p" || heading || tag.name === "blockquote") {
      let start = i + tag.length;
      // A quote's one paragraph is the quote.
      let wrapped = false;
      if (tag.name === "blockquote") {
        const p = tagAt(src, space(src, start));
        if (p && !p.close && p.name === "p" && !p.attrs) {
          wrapped = true;
          start = space(src, start) + p.length;
        }
      }
      const runs: Run[] = [];
      let end = inlineFrom(src, start, wrapped ? "p" : tag.name, { marks: [] }, runs, found, false);
      if (end < 0) return null;
      if (wrapped) {
        end = space(src, end + tagAt(src, end)!.length);
        const close = tagAt(src, end);
        if (!close || !close.close || close.name !== "blockquote") return null;
      }
      i = end + tagAt(src, end)!.length;
      const tidied = tidy(runs);
      units.push({ from, to: i, blocks: [heading ? { type: "h", level: Number(heading[1]), runs: tidied } : { type: tag.name === "p" ? "p" : "quote", runs: tidied }] });
    } else return null;
    i = space(src, i);
  }
  if (units.length === 0) return null;
  Object.assign(links, found);
  return units;
}

/** Runs as inline HTML: a link outermost, then strong, em, code. */
export function inlineHtml(runs: Run[], links: LinkAttrs = {}): string {
  let out = "";
  let i = 0;
  while (i < runs.length) {
    const href = runs[i]!.href;
    let j = i;
    while (j < runs.length && runs[j]!.href === href) j++;
    const body = runs
      .slice(i, j)
      .map((r) => {
        let s = encode(r.text).replace(/\n/g, "<br>");
        const marks = new Set(r.marks ?? []);
        if (marks.has("code")) s = `<code>${s}</code>`;
        if (marks.has("em")) s = `<em>${s}</em>`;
        if (marks.has("strong")) s = `<strong>${s}</strong>`;
        return s;
      })
      .join("");
    out += href ? `<a href="${encodeAttr(href)}"${links[href] ? ` ${links[href]}` : ""}>${body}</a>` : body;
    i = j;
  }
  return out;
}

/** A paragraph, heading, quote or rule as HTML; null for a block HTML has no plain element for here. */
export function blockHtml(b: Block, links: LinkAttrs = {}): string | null {
  const inner = inlineHtml(b.runs, links).trim();
  switch (b.type) {
    case "p":
      return `<p>${inner}</p>`;
    case "h": {
      const n = Math.min(6, Math.max(1, b.level ?? 2));
      return `<h${n}>${inner.replace(/<br>/g, " ")}</h${n}>`;
    }
    case "quote":
      return `<blockquote>${inner}</blockquote>`;
    case "hr":
      return "<hr>";
    default:
      return null;
  }
}

/** Consecutive list items as one list, nested by level; no blank line in it, so Markdown reads it as one piece of HTML. */
export function listHtml(items: Block[], links: LinkAttrs = {}): string {
  let i = 0;
  const kindOf = (b: Block) => (b.list === "number" ? "ol" : "ul");
  const level = (b: Block) => b.level ?? 0;
  const list = (at: number): string => {
    const out: string[] = [];
    while (i < items.length && level(items[i]!) >= at) {
      const kind = kindOf(items[i]!);
      out.push(`<${kind}>`);
      while (i < items.length && (level(items[i]!) > at || (level(items[i]!) === at && kindOf(items[i]!) === kind))) {
        const it = items[i++]!;
        let li = `<li>${inlineHtml(it.runs, links).trim()}`;
        if (i < items.length && level(items[i]!) > at) li += `\n${list(at + 1)}\n`;
        out.push(`${li}</li>`);
      }
      out.push(`</${kind}>`);
    }
    return out.join("\n");
  };
  return list(0);
}

// ------------------------------------------------- elements, whatever they hold

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** One top-level element (or comment) of a run of HTML: its span and its tag's name. */
export interface HtmlElement {
  from: number;
  to: number;
  name: string;
}

/** A run of HTML as its top-level elements, whatever they hold. `"open"`
 *  when it ends inside one (Markdown ends a piece of HTML at a blank line;
 *  the element may go on after it); null when it isn't elements one after
 *  another: words between them, or a closing tag with nothing to close. */
export function splitHtml(src: string): HtmlElement[] | "open" | null {
  const out: HtmlElement[] = [];
  let i = space(src, 0);
  while (i < src.length) {
    const from = i;
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      if (end < 0) return "open";
      i = end + 3;
      out.push({ from, to: i, name: "!" });
      i = space(src, i);
      continue;
    }
    const first = tagAt(src, i);
    if (!first || first.close) return null;
    i += first.length;
    if (!VOID.has(first.name) && !src.slice(from, i).endsWith("/>")) {
      const stack = [first.name];
      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        // A script's or a style's text is not markup.
        if (top === "script" || top === "style") {
          const end = src.toLowerCase().indexOf(`</${top}`, i);
          if (end < 0) return "open";
          i = end;
        }
        const lt = src.indexOf("<", i);
        if (lt < 0) return "open";
        if (src.startsWith("<!--", lt)) {
          const end = src.indexOf("-->", lt + 4);
          if (end < 0) return "open";
          i = end + 3;
          continue;
        }
        const tag = tagAt(src, lt);
        if (!tag) {
          i = lt + 1;
          continue;
        }
        i = lt + tag.length;
        if (tag.close) {
          // A closing tag ends its element and any left open inside it (`<li>`, `<p>`); one that matches nothing is passed over.
          const at = stack.lastIndexOf(tag.name);
          if (at >= 0) stack.length = at;
        } else if (!VOID.has(tag.name) && !src.slice(lt, i).endsWith("/>")) stack.push(tag.name);
      }
    }
    out.push({ from, to: i, name: first.name });
    i = space(src, i);
  }
  return out.length ? out : null;
}

/** What an element of HTML the editor keeps as written is, in a word, for its card. */
export function htmlLabel(html: string, name: string): string {
  if (htmlImage(html)) return "Image";
  if (name === "table") return "Table";
  if (name === "iframe" || name === "video" || name === "audio" || /<(iframe|video|audio)\b/i.test(html)) return "Embed";
  return "HTML";
}

/** The one picture an element of HTML is: an `<img>` alone or in its
 *  wrappers (a figure, a link, a CMS's own divs), with a caption or
 *  without. Null when it holds anything else to read. */
export function htmlImage(html: string): { src: string; alt: string; caption: string } | null {
  if (!/^\s*<(img|figure|picture|a|div|p)\b/i.test(html)) return null;
  const imgs = html.match(/<img\b/gi);
  if (!imgs || imgs.length !== 1 || /<(iframe|video|audio|svg|script|style|table|form)\b/i.test(html)) return null;
  let caption = "";
  const rest = html.replace(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i, (_, inner: string) => {
    caption = inner;
    return "";
  });
  const words = (text: string) => (decode(text.replace(/<[^>]*>/g, " ")) ?? "").replace(/[\s\u200b-\u200d\ufeff]+/g, " ").trim();
  if (words(rest) !== "") return null;
  const tag = tagAt(html, html.search(/<img\b/i));
  if (!tag) return null;
  let src = "";
  let alt = "";
  for (const m of tag.attrs.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    const value = decode(m[2] ?? m[3] ?? m[4] ?? "") ?? "";
    if (name === "src") src = value.trim();
    else if (name === "alt") alt = value.trim();
  }
  // Webflow's placeholder for "alt text comes from the asset": not words to show.
  if (alt === "__wf_reserved_inherit") alt = "";
  return src ? { src, alt, caption: words(caption) } : null;
}

/** The words an element of HTML holds, for its card; empty when it holds none (a rule, an empty wrapper). */
export function htmlWords(html: string): string {
  const text = html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ");
  return (decode(text) ?? text).replace(/[\s\u200b-\u200d\ufeff]+/g, " ").trim();
}
