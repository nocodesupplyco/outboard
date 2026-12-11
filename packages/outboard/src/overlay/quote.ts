// Text quotes (contracts §1): a comment on the exact words someone
// selected. Stored as the W3C Web Annotation TextQuoteSelector — the words,
// with up to 32 characters either side to tell repeats apart — over the
// element's text with whitespace collapsed, so reformatting the markup never
// loses a quote. Pure DOM, like anchor.ts: it runs in jsdom under vitest.

import type { Quote } from "../server/types.js";

const CONTEXT = 32;
export const QUOTE_MAX = 1000;
/** Past this, an element is too large to scan for a quote on every mutation. */
const SCAN_MAX = 200_000;

interface Flat {
  text: string;
  nodes: Text[];
  /** For each character of `text`: the index into `nodes`, and the offset in it. */
  node: number[];
  offset: number[];
}

/** The element's visible text, whitespace collapsed, with where each character came from. */
function flatten(root: Element): Flat {
  const flat: Flat = { text: "", nodes: [], node: [], offset: [] };
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */, {
    acceptNode: (n) => (n.parentElement?.closest("script, style, noscript, template, outboard") ? 2 /* REJECT */ : 1 /* ACCEPT */),
  });
  let out = "";
  let space = true; // no leading space
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const k = flat.nodes.push(n) - 1;
    const data = n.data;
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]!;
      if (/\s/.test(ch)) {
        if (space) continue;
        out += " ";
        space = true;
      } else {
        out += ch;
        space = false;
      }
      flat.node.push(k);
      flat.offset.push(i);
    }
    if (out.length > SCAN_MAX) break;
  }
  flat.text = out;
  return flat;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** The element a selection belongs to: the nearest element holding all of it. */
export function quoteHost(range: Range): Element | null {
  const c = range.commonAncestorContainer;
  const el = c.nodeType === 1 ? (c as Element) : c.parentElement;
  if (!el) return null;
  const tag = el.tagName.toLowerCase();
  return tag === "html" || tag === "body" ? null : el;
}

/** The quote for a selection inside `host`, or null when it holds no words. */
export function quoteOf(range: Range, host: Element): Quote | null {
  const flat = flatten(host);
  let start = -1;
  let end = -1;
  for (let i = 0; i < flat.text.length; i++) {
    const node = flat.nodes[flat.node[i]!]!;
    const off = flat.offset[i]!;
    // A character is selected when its start is at or after the range's start
    // and its end at or before the range's end.
    let inside = false;
    try {
      inside = range.comparePoint(node, off) >= 0 && range.comparePoint(node, off + 1) <= 0;
    } catch {
      inside = false;
    }
    if (inside) {
      if (start === -1) start = i;
      end = i + 1;
    } else if (start !== -1) break;
  }
  if (start === -1) return null;
  while (start < end && flat.text[start] === " ") start++;
  while (end > start && flat.text[end - 1] === " ") end--;
  if (start === end) return null;
  const exact = flat.text.slice(start, Math.min(end, start + QUOTE_MAX));
  const quote: Quote = { exact };
  const prefix = flat.text.slice(Math.max(0, start - CONTEXT), start);
  const suffix = flat.text.slice(start + exact.length, start + exact.length + CONTEXT);
  if (prefix) quote.prefix = prefix;
  if (suffix) quote.suffix = suffix;
  return quote;
}

/** Characters two strings share at the seam: `a`'s end against `b`'s start when `tail`. */
function shared(a: string, b: string, tail: boolean): number {
  let n = 0;
  const max = Math.min(a.length, b.length);
  while (n < max && (tail ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n++;
  return n;
}

/** Find the quote's words again inside `root`: the occurrence whose context
 *  matches best. Null when the words are gone (an edit changed them — often
 *  exactly what the comment asked for). */
export function findQuote(root: Element, quote: Quote): Range | null {
  const exact = collapse(quote.exact);
  if (!exact) return null;
  const flat = flatten(root);
  let best = -1;
  let bestScore = -1;
  for (let i = flat.text.indexOf(exact); i !== -1; i = flat.text.indexOf(exact, i + 1)) {
    const before = flat.text.slice(Math.max(0, i - CONTEXT), i);
    const after = flat.text.slice(i + exact.length, i + exact.length + CONTEXT);
    const score = (quote.prefix ? shared(before, quote.prefix, true) : 0) + (quote.suffix ? shared(after, quote.suffix, false) : 0);
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  if (best === -1) return null;
  const last = best + exact.length - 1;
  const range = root.ownerDocument.createRange();
  range.setStart(flat.nodes[flat.node[best]!]!, flat.offset[best]!);
  range.setEnd(flat.nodes[flat.node[last]!]!, flat.offset[last]! + 1);
  return range;
}

/** `“Plans for every team”`, cut to fit a label. */
export function describeQuote(quote: Quote, max = 40): string {
  const t = collapse(quote.exact);
  return `“${t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t}”`;
}

/** Where a quote's pin sits: the end of its last line. */
export function quoteEnd(range: Range): { x: number; y: number } | null {
  const rects = Array.from(range.getClientRects?.() ?? []).filter((r) => r.width > 0 || r.height > 0);
  const r = rects[rects.length - 1];
  return r ? { x: r.right, y: r.top } : null;
}
