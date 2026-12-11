// Paste that keeps formatting (from the first editor's converter): HTML from a
// Google Doc, a Word document or a web page becomes Markdown with every
// convention the editor reads — headings levelled so the highest is a
// section (`##`), bold and italic from tags or styles (Google Docs writes
// both as styled spans inside a `<b style="font-weight:normal">` wrapper),
// links with Google's redirector unwrapped, lists nested (including Google
// Docs' sibling lists named `lst-kix_<id>-<level>`), a table as a pipe
// table, a quote, code, a rule — and then blocks. Plain text written in
// Markdown pastes formatted; other plain text pastes a paragraph per line.

import { escapeBlockStart, escapeInline, parseMarkdown } from "./markdown.js";
import { type Block, newKey } from "./model.js";

interface Run {
  text: string;
  strong: boolean;
  em: boolean;
  code: boolean;
  href: string | null;
}

const BLOCK_TAGS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "TABLE", "THEAD", "TBODY", "TR", "HR", "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "NAV", "ASIDE", "FIGURE", "FIGCAPTION", "DL", "DT", "DD", "ADDRESS", "DETAILS", "SUMMARY"]);

function styleOf(el: Element): string {
  return (el.getAttribute("style") ?? "").toLowerCase();
}

function isBold(el: Element): boolean {
  const style = styleOf(el);
  const weight = /font-weight\s*:\s*([^;]+)/.exec(style)?.[1]?.trim();
  if (weight !== undefined) return weight === "bold" || weight === "bolder" || Number(weight) >= 600;
  return el.tagName === "B" || el.tagName === "STRONG";
}

function isItalic(el: Element): boolean {
  const style = styleOf(el);
  const face = /font-style\s*:\s*([^;]+)/.exec(style)?.[1]?.trim();
  if (face !== undefined) return face === "italic" || face === "oblique";
  return el.tagName === "I" || el.tagName === "EM";
}

function linkOf(el: Element): string | null {
  if (el.tagName !== "A") return null;
  const href = el.getAttribute("href")?.trim() ?? "";
  // Google Docs wraps links in a redirector; the real target is its `q`.
  const google = /^https?:\/\/www\.google\.com\/url\?/.test(href) ? new URL(href).searchParams.get("q") : null;
  const target = google ?? href;
  return /^(https?:|mailto:)/.test(target) ? target : null;
}

/** The inline runs under a node, marks resolved from tags and styles. */
function runsOf(node: Node, marks: { strong: boolean; em: boolean; code: boolean; href: string | null }, out: Run[], counts: { images: number }): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      const text = (child.textContent ?? "").replace(/\s+/g, " ");
      if (text !== "") out.push({ text, ...marks });
    } else if (child.nodeType === 1) {
      const el = child as Element;
      if (el.tagName === "BR") out.push({ text: "\n", ...marks });
      else if (el.tagName === "IMG") counts.images += 1;
      else if (el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
      else
        runsOf(
          el,
          {
            strong: marks.strong || isBold(el),
            em: marks.em || isItalic(el),
            code: marks.code || el.tagName === "CODE",
            href: marks.href ?? linkOf(el),
          },
          out,
          counts,
        );
    }
  }
}

/** Runs to markdown: adjacent runs with the same marks merge, marks hug
 *  the words (never the spaces), the serializer's escaping applies. */
function inline(runs: Run[]): string {
  const merged: Run[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.strong === run.strong && last.em === run.em && last.code === run.code && last.href === run.href) last.text += run.text;
    else merged.push({ ...run });
  }
  let out = "";
  for (const run of merged) {
    if (run.text === "\n") {
      out += "\n";
      continue;
    }
    const lead = /^\s*/.exec(run.text)![0];
    const trail = /\s*$/.exec(run.text)![0];
    const core = run.text.slice(lead.length, run.text.length - trail.length);
    if (core === "") {
      out += run.text;
      continue;
    }
    let s = run.code ? `\`${core.replace(/`/g, "")}\`` : escapeInline(core);
    if (run.em) s = `*${s}*`;
    if (run.strong) s = `**${s}**`;
    if (run.href) s = `[${s}](${run.href})`;
    out += lead + s + trail;
  }
  return out
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, "").replace(/^[ \t]+/g, ""))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

// ── Blocks ───────────────────────────────────────────────────────────

interface Chunk {
  kind: "heading" | "paragraph" | "list" | "quote" | "code" | "table" | "rule";
  text: string;
  level?: number;
  /** A Google Docs list's id: its pieces share one and are one list. */
  listId?: string;
}

function hasBlockChildren(el: Element): boolean {
  return Array.from(el.children).some((child) => BLOCK_TAGS.has(child.tagName));
}

/** Google Docs writes nesting as an indent on the list, not as nested
 *  lists: `lst-kix_<id>-2` names the list and the level, or a margin of
 *  36pt per level. */
function docsId(list: Element): string | undefined {
  return /lst-kix_([^\s-]+)/.exec(list.getAttribute("class") ?? "")?.[1];
}

function docsLevel(list: Element): number {
  const cls = /lst-kix_[^\s]*-(\d+)/.exec(list.getAttribute("class") ?? "");
  if (cls) return Number(cls[1]);
  const li = list.querySelector("li");
  const margin = /(?:margin|padding)-left\s*:\s*([\d.]+)(pt|px)/.exec(styleOf(li ?? list));
  if (!margin) return 0;
  const value = Number(margin[1]);
  return Math.max(0, Math.round((margin[2] === "pt" ? value : value * 0.75) / 36) - (margin[2] === "pt" ? 1 : 1));
}

function listLines(list: Element, indent: string, counts: { images: number }, out: string[]): void {
  const ordered = list.tagName === "OL";
  let n = 0;
  for (const li of Array.from(list.children)) {
    if (li.tagName !== "LI") continue;
    n += 1;
    const marker = ordered ? `${n}. ` : "- ";
    const runs: Run[] = [];
    const nested: Element[] = [];
    // The entry's own inline content, with nested lists set aside.
    const own = li.cloneNode(true) as Element;
    for (const sub of Array.from(own.querySelectorAll("ul, ol"))) sub.remove();
    for (const sub of Array.from(li.children)) if (sub.tagName === "UL" || sub.tagName === "OL") nested.push(sub);
    runsOf(own, { strong: false, em: false, code: false, href: null }, runs, counts);
    const text = inline(runs).replace(/\n+/g, " ");
    out.push(`${indent}${marker}${text}`);
    for (const sub of nested) listLines(sub, indent + " ".repeat(marker.length), counts, out);
  }
}

function tableChunk(table: Element, counts: { images: number }): Chunk | null {
  const rows = Array.from(table.querySelectorAll("tr")).map((tr) =>
    Array.from(tr.children)
      .filter((cell) => cell.tagName === "TD" || cell.tagName === "TH")
      .map((cell) => {
        const runs: Run[] = [];
        runsOf(cell, { strong: false, em: false, code: false, href: null }, runs, counts);
        return inline(runs).replace(/\n+/g, " ").replace(/\|/g, "\\|");
      }),
  );
  if (rows.length === 0) return null;
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array.from({ length: width - r.length }, () => "")];
  const line = (r: string[]) => `| ${pad(r).join(" | ")} |`;
  const [head, ...body] = rows;
  return { kind: "table", text: [line(head!), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...body.map(line)].join("\n") };
}

function blocks(node: Node, chunks: Chunk[], counts: { images: number }, context: { quote: number }): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      // Loose text between blocks is a paragraph of its own.
      const text = (child.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text !== "") chunks.push({ kind: "paragraph", text: escapeInline(text) });
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    const tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "META" || tag === "TITLE") continue;
    if (/^H[1-6]$/.test(tag)) {
      const runs: Run[] = [];
      runsOf(el, { strong: false, em: false, code: false, href: null }, runs, counts);
      const text = inline(runs).replace(/\n+/g, " ");
      if (text !== "") chunks.push({ kind: "heading", level: Number(tag[1]), text });
    } else if (tag === "UL" || tag === "OL") {
      const lines: string[] = [];
      const level = docsLevel(el);
      listLines(el, "  ".repeat(level), counts, lines);
      if (lines.length === 0) continue;
      // A Google Docs list continues the previous one when it is indented,
      // or when it is the same list back at a shallower level.
      const id = docsId(el);
      const last = chunks[chunks.length - 1];
      if (last && last.kind === "list" && (level > 0 || (id !== undefined && last.listId === id))) last.text += `\n${lines.join("\n")}`;
      else chunks.push({ kind: "list", text: lines.join("\n"), ...(id !== undefined ? { listId: id } : {}) });
    } else if (tag === "BLOCKQUOTE") {
      const inner: Chunk[] = [];
      blocks(el, inner, counts, { quote: context.quote + 1 });
      const text = inner
        .map((c) => c.text)
        .join("\n\n")
        .split("\n")
        .map((line) => `> ${line}`.replace(/\s+$/, ""))
        .join("\n");
      if (text !== "") chunks.push({ kind: "quote", text });
    } else if (tag === "PRE") {
      const code = (el.textContent ?? "").replace(/\s+$/, "");
      chunks.push({ kind: "code", text: `\`\`\`\n${code}\n\`\`\`` });
    } else if (tag === "TABLE") {
      const chunk = tableChunk(el, counts);
      if (chunk) chunks.push(chunk);
    } else if (tag === "HR") {
      chunks.push({ kind: "rule", text: "---" });
    } else if (tag === "IMG") {
      counts.images += 1;
    } else if (hasBlockChildren(el)) {
      blocks(el, chunks, counts, context);
    } else {
      const runs: Run[] = [];
      runsOf(el, { strong: false, em: false, code: false, href: null }, runs, counts);
      const text = inline(runs);
      if (text !== "") chunks.push({ kind: "paragraph", text: text.split("\n").map(escapeBlockStart).join("\n") });
    }
  }
}

/** Whether the HTML carries structure worth converting: a heading, a
 *  list, a table, a quote, code, a mark or a link, or more than one
 *  paragraph. A single run of plain text pastes as typed. */
export function worthConverting(root: ParentNode): boolean {
  if (root.querySelector("h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, pre, a[href], hr")) return true;
  const styled = Array.from(root.querySelectorAll("b, strong, i, em, span, code")).some((el) => isBold(el) || isItalic(el) || el.tagName === "CODE");
  if (styled) return true;
  return root.querySelectorAll("p, div, li").length > 1;
}

/** The HTML's body as the buffer's markdown, or null when it is plain. */
export function htmlToMarkdown(root: ParentNode): Converted | null {
  if (!worthConverting(root)) return null;
  const chunks: Chunk[] = [];
  const counts = { images: 0 };
  blocks(root, chunks, counts, { quote: 0 });
  const levels = chunks.filter((c) => c.kind === "heading").map((c) => c.level!);
  const top = levels.length > 0 ? Math.min(...levels) : 2;
  const parts = chunks.map((c) => (c.kind === "heading" ? `${"#".repeat(Math.min(6, c.level! - top + 2))} ${c.text}` : c.text));
  const markdown = parts.join("\n\n").trim();
  return markdown === "" ? null : { markdown, images: counts.images };
}

export interface Converted {
  markdown: string;
  /** Pictures left out, for the notice. */
  images: number;
}

// ── Plain text ───────────────────────────────────────────────────────

const MARKDOWN_LINE = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?|```|!\[|\|)/;
const MARKDOWN_INLINE = /\*\*[^*\s][^*]*\*\*|\[[^\]]+\]\([^)\s]+\)|(^|\s)_[^_\s][^_]*_(\s|$)|`[^`]+`/;

/** Whether plain text was written in Markdown. */
export function looksLikeMarkdown(text: string): boolean {
  const lines = text.split("\n");
  return lines.some((l) => MARKDOWN_LINE.test(l.trim())) || MARKDOWN_INLINE.test(text);
}

const fresh = (blocks: Block[]): Block[] => blocks.map(({ origin: _o, ...b }) => ({ ...b, key: newKey() }));

/** What a paste puts in: blocks, and how many pictures it left out. */
export function pastedBlocks(html: string, plain: string, doc?: Document): { blocks: Block[]; images: number } {
  if (html && typeof DOMParser !== "undefined") {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const converted = htmlToMarkdown(parsed.body);
    if (converted) return { blocks: fresh(parseMarkdown(converted.markdown).blocks), images: converted.images };
  }
  void doc;
  const text = plain.replace(/\r\n?/g, "\n");
  if (text === "") return { blocks: [], images: 0 };
  if (looksLikeMarkdown(text)) return { blocks: fresh(parseMarkdown(text).blocks), images: 0 };
  if (!text.includes("\n")) return { blocks: [{ key: newKey(), type: "p", runs: [{ text }] }], images: 0 };
  // Plain lines: a paragraph per line, blank lines dropped.
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return { blocks: lines.map((l) => ({ key: newKey(), type: "p" as const, runs: [{ text: l }] })), images: 0 };
}

export { escapeBlockStart, escapeInline };
