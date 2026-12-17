// The editor's DOM: blocks drawn as elements inside one
// contenteditable root, read back after the browser types into them, and
// positions mapped both ways. The root is drawn by hand, never by React:
// a keystroke touches one block's element, so typing costs what the browser
// costs. Each block's element carries its key; a redraw replaces only the
// elements whose block changed.

import { htmlImage, htmlWords } from "./html.js";
import { type Block, type Mark, MARK_ORDER, normalize, type Pos, type Run, type Sel } from "./model.js";
import { mentionSegments } from "../mentions.js";
import { siteBlocks } from "../site-extend.js";

const TAG: Record<Block["type"], string> = { p: "p", h: "h2", li: "div", quote: "blockquote", code: "pre", hr: "div", raw: "div", button: "div", embed: "div" };

export const KEY_ATTR = "data-key";

/** Where an image's source is served: an asset id (`asset.about.office`) to
 *  its URL, or null when unknown. */
export type AssetUrl = (id: string) => string | null;

const IMAGE = /^\s*!\[((?:\\.|[^\]])*)\]\(\s*<?([^\s)>]+)>?(?:\s+["'(].*["')])?\s*\)\s*$/;

/** An image block's alt text and URL, when its source is one image alone. */
export function imageOf(text: string, assetUrl?: AssetUrl): { alt: string; src: string } | null {
  // A picture written in HTML (an `<img>`, a figure): its caption, else its alt text, beneath it.
  if (/^\s*</.test(text)) {
    const html = htmlImage(text);
    return html ? { alt: html.caption || html.alt, src: html.src } : null;
  }
  const m = IMAGE.exec(text);
  if (!m) return null;
  const alt = m[1]!.replace(/\\(.)/g, "$1");
  const ref = m[2]!;
  const src = /^asset\./.test(ref) ? (assetUrl?.(ref) ?? null) : ref;
  return src ? { alt, src } : null;
}

/** A block as an element. `num` is a numbered item's number. */
export function renderBlock(doc: Document, b: Block, num = 1, assetUrl?: AssetUrl, mentions?: Mentions): HTMLElement {
  const tag = b.type === "h" ? `h${Math.min(6, Math.max(1, b.level ?? 2))}` : TAG[b.type];
  const el = doc.createElement(tag);
  el.setAttribute(KEY_ATTR, b.key);
  el.className = `kb kb-${b.type}`;
  switch (b.type) {
    case "li":
      el.dataset.list = b.list ?? "bullet";
      el.dataset.level = String(b.level ?? 0);
      el.style.setProperty("--level", String(b.level ?? 0));
      if (b.list === "number") el.dataset.num = `${num}.`;
      renderRuns(doc, el, b.runs, mentions);
      break;
    case "code": {
      const code = doc.createElement("code");
      code.textContent = b.text ?? "";
      if ((b.text ?? "") === "" || (b.text ?? "").endsWith("\n")) code.appendChild(doc.createElement("br"));
      el.appendChild(code);
      if (b.lang) el.dataset.lang = b.lang;
      break;
    }
    case "hr":
      el.contentEditable = "false";
      el.setAttribute("role", "separator");
      el.appendChild(doc.createElement("hr"));
      break;
    case "button": {
      // A button is a block of its own: its label, link and style
      // change in the bar a click on it opens, never as text in the page.
      el.contentEditable = "false";
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `Button: ${b.text || "no label"}, ${b.target ? `goes to ${b.target}` : "no link yet"}. Click to change it.`);
      const chip = doc.createElement("span");
      chip.className = "kb-button__chip";
      chip.dataset.intent = b.intent ?? "primary-convert";
      chip.textContent = b.text || "Button";
      const to = doc.createElement("span");
      to.className = "kb-button__to";
      to.textContent = b.target || "No link yet";
      el.append(chip, to);
      break;
    }
    case "embed": {
      // One of the site's components: its name, and what its fields hold, as a card; a click picks it and opens its fields.
      el.contentEditable = "false";
      const def = siteBlocks.get(b.component ?? "");
      const name = def?.label ?? b.component ?? "Embed";
      const shown = embedSummary(b, def?.fields);
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `${name}${shown ? `: ${shown}` : ""}. ${def ? "Click to change it." : "The site’s code doesn’t describe it, so it is kept as written."}`);
      const label = doc.createElement("span");
      label.className = "kb-raw__label";
      label.textContent = name;
      el.append(label);
      if (shown) {
        const detail = doc.createElement("span");
        detail.className = "kb-embed__detail";
        detail.textContent = shown;
        el.append(detail);
      }
      break;
    }
    case "raw": {
      el.contentEditable = "false";
      // An image shows as the image, its alt text beneath it.
      const image = b.label === "Image" ? imageOf(b.text ?? "", assetUrl) : null;
      if (image) {
        el.classList.add("kb-image");
        el.setAttribute("role", "img");
        el.setAttribute("aria-label", image.alt || "Image");
        const img = doc.createElement("img");
        img.src = image.src;
        img.alt = "";
        img.decoding = "async";
        img.loading = "lazy";
        img.draggable = false;
        el.appendChild(img);
        if (image.alt) {
          const cap = doc.createElement("span");
          cap.className = "kb-image__alt";
          cap.textContent = image.alt;
          el.appendChild(cap);
        }
        break;
      }
      el.setAttribute("aria-label", `${b.label ?? "Markdown"}, kept as written`);
      const label = doc.createElement("span");
      label.className = "kb-raw__label";
      label.textContent = b.label ?? "Markdown";
      const pre = doc.createElement("pre");
      pre.className = "kb-raw__src";
      // HTML kept as written says what it holds in words, when it holds any; its source otherwise.
      const words = /^\s*</.test(b.text ?? "") && b.label !== "Table" ? htmlWords(b.text ?? "") : "";
      if (words) pre.classList.add("kb-raw__src--words");
      pre.textContent = words || (b.text ?? "");
      el.append(label, pre);
      break;
    }
    default:
      renderRuns(doc, el, b.runs, mentions);
  }
  return el;
}

/** What an embed's card says of it: its fields' values in order (the props, without a site's description of them). */
export function embedSummary(b: Block, fields?: { key: string; label: string; type?: string; options?: (string | { value: string; label: string })[] }[]): string {
  const props = b.props ?? {};
  const keys = fields?.length ? fields.map((f) => f.key) : Object.keys(props);
  const parts: string[] = [];
  for (const k of keys) {
    const v = props[k];
    if (v === undefined || v === null || v === "") continue;
    const f = fields?.find((x) => x.key === k);
    if (typeof v === "boolean") {
      if (v) parts.push(f?.label ?? k);
    } else if (typeof v === "string" || typeof v === "number") {
      // A choice shows as its label, as the field's menu does.
      const chosen = f?.options?.find((o) => (typeof o === "string" ? o : o.value) === v);
      parts.push(chosen && typeof chosen === "object" ? chosen.label : String(v));
    }
  }
  return parts.join(" · ").slice(0, 160);
}

/** The handles a field knows (lower case), so `@handle` draws as a chip. */
export type Mentions = ReadonlySet<string>;

export const MENTION_ATTR = "data-mention";

/** Where each known mention sits in a block's text, as [from, to) offsets.
 *  Code is never a mention. */
export function mentionRanges(runs: Run[], mentions?: Mentions): [number, number][] {
  if (!mentions || mentions.size === 0) return [];
  const out: [number, number][] = [];
  let at = 0;
  for (const seg of mentionSegments(runs.map((r) => (r.marks?.includes("code") ? "\u0000".repeat(r.text.length) : r.text)).join(""), mentions)) {
    if (seg.mention) out.push([at, at + seg.text.length]);
    at += seg.text.length;
  }
  return out;
}

/** Whether the chips drawn in a block are the mentions its text holds now:
 *  typing can finish a mention or break one, and then it draws again. */
export function mentionsDrawn(el: Element, runs: Run[], mentions?: Mentions): boolean {
  const want = mentionRanges(runs, mentions);
  const text = runs.map((r) => r.text).join("");
  const have = Array.from(el.querySelectorAll(`[${MENTION_ATTR}]`)).map((n) => n.textContent ?? "");
  return have.length === want.length && want.every(([a, z], i) => have[i] === text.slice(a, z));
}

/** Runs as inline elements: a link outermost, then strong, em, code. A
 *  known `@handle` is a chip inside them. */
export function renderRuns(doc: Document, el: HTMLElement, runs: Run[], mentions?: Mentions): void {
  el.textContent = "";
  const chips = mentionRanges(runs, mentions);
  const starts: number[] = [];
  runs.reduce((at, r) => (starts.push(at), at + r.text.length), 0);
  let i = 0;
  while (i < runs.length) {
    const href = runs[i]!.href;
    let j = i;
    while (j < runs.length && runs[j]!.href === href) j++;
    let parent: HTMLElement = el;
    if (href) {
      const a = doc.createElement("a");
      a.href = href;
      a.setAttribute("data-href", href);
      el.appendChild(a);
      parent = a;
    }
    for (let k = i; k < j; k++) {
      const r = runs[k]!;
      let node: Node = chips.length ? withChips(doc, r.text, starts[k]!, chips) : textWithBreaks(doc, r.text);
      const marks = new Set(r.marks ?? []);
      if (marks.has("code")) node = wrapIn(doc, "code", node);
      if (marks.has("em")) node = wrapIn(doc, "em", node);
      if (marks.has("strong")) node = wrapIn(doc, "strong", node);
      parent.appendChild(node);
    }
    i = j;
  }
  // An empty block, or one ending in a line break, needs a break to hold the line.
  const text = runs.map((r) => r.text).join("");
  if (text === "" || text.endsWith("\n")) el.appendChild(doc.createElement("br")).setAttribute("data-filler", "");
}

/** A run's text with the parts inside a mention wrapped as chips. */
function withChips(doc: Document, text: string, from: number, chips: [number, number][]): Node {
  const frag = doc.createDocumentFragment();
  let o = 0;
  for (const [a, z] of chips) {
    const s = Math.max(a - from, o);
    const e = Math.min(z - from, text.length);
    if (e <= s) continue;
    if (s > o) frag.appendChild(textWithBreaks(doc, text.slice(o, s)));
    const chip = doc.createElement("span");
    chip.className = "kbe-mention";
    chip.setAttribute(MENTION_ATTR, "");
    chip.textContent = text.slice(s, e);
    frag.appendChild(chip);
    o = e;
  }
  if (o < text.length) frag.appendChild(textWithBreaks(doc, text.slice(o)));
  return frag;
}

function wrapIn(doc: Document, tag: string, child: Node): HTMLElement {
  const el = doc.createElement(tag);
  el.appendChild(child);
  return el;
}

function textWithBreaks(doc: Document, text: string): Node {
  if (!text.includes("\n")) return doc.createTextNode(text);
  const frag = doc.createDocumentFragment();
  text.split("\n").forEach((part, i) => {
    if (i > 0) frag.appendChild(doc.createElement("br"));
    if (part !== "") frag.appendChild(doc.createTextNode(part));
  });
  return frag;
}

const MARK_OF: Record<string, Mark> = { STRONG: "strong", B: "strong", EM: "em", I: "em", CODE: "code" };

/** A block's runs as the browser left them: strong, em, code and links
 *  survive; any other element the browser made is read for its text. */
export function readRuns(el: Element): Run[] {
  const out: Run[] = [];
  const walk = (node: Node, marks: Mark[], href: string | undefined) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        const t = (child.nodeValue ?? "").replace(/ /g, " ").replace(/​/g, "");
        if (t !== "") out.push({ text: t, ...(marks.length ? { marks: [...marks] } : {}), ...(href ? { href } : {}) });
      } else if (child.nodeType === 1) {
        const c = child as HTMLElement;
        if (c.tagName === "BR") {
          if (!c.hasAttribute("data-filler") && !isTrailingBreak(c, el)) out.push({ text: "\n", ...(href ? { href } : {}) });
          continue;
        }
        const m = MARK_OF[c.tagName];
        const style = c.getAttribute("style") ?? "";
        const next = new Set(marks);
        if (m) next.add(m);
        if (/font-weight\s*:\s*(bold|[6-9]00)/.test(style)) next.add("strong");
        if (/font-style\s*:\s*italic/.test(style)) next.add("em");
        const link = c.tagName === "A" ? (c.getAttribute("data-href") ?? c.getAttribute("href") ?? undefined) : href;
        walk(c, MARK_ORDER.filter((x) => next.has(x)), link);
      }
    }
  };
  walk(el, [], undefined);
  return normalize(out);
}

/** A break that is the last thing in the block holds the line; it is not text. */
function isTrailingBreak(br: Element, root: Element): boolean {
  let n: Node | null = br;
  while (n && n !== root) {
    if (n.nextSibling) {
      // Only empty text after it still counts as trailing.
      let s: Node | null = n.nextSibling;
      while (s && s.nodeType === 3 && (s.nodeValue ?? "") === "") s = s.nextSibling;
      if (s) return false;
    }
    n = n.parentNode;
  }
  return true;
}

export function readCode(el: Element): string {
  const text = (el as HTMLElement).innerText ?? el.textContent ?? "";
  return text.replace(/ /g, " ").replace(/\n$/, "");
}

// ---------------------------------------------------------------- positions

/** The text offset of a DOM point inside a block's element. */
export function offsetIn(blockEl: Element, node: Node, offset: number): number {
  // A point on the block's own element (a triple-click's end, a caret after a break): the children before it.
  if (node === blockEl) {
    let n = 0;
    const kids = Array.from(blockEl.childNodes);
    for (let i = 0; i < Math.min(offset, kids.length); i++) n += lengthOf(kids[i]!, blockEl);
    return n;
  }
  let count = 0;
  let done = false;
  const visit = (n: Node): void => {
    if (done) return;
    if (n === node && n.nodeType === 3) {
      count += Math.min(offset, (n.nodeValue ?? "").length);
      done = true;
      return;
    }
    if (n === node) {
      // An element point: the children before `offset`.
      const kids = Array.from(n.childNodes);
      for (let i = 0; i < Math.min(offset, kids.length); i++) count += lengthOf(kids[i]!, blockEl);
      done = true;
      return;
    }
    if (n.nodeType === 3) count += (n.nodeValue ?? "").replace(/​/g, "").length;
    else if (n.nodeType === 1) {
      const el = n as Element;
      if (el.tagName === "BR") {
        if (!el.hasAttribute("data-filler") && !isTrailingBreak(el, blockEl)) count += 1;
      } else for (const c of Array.from(el.childNodes)) visit(c);
    }
  };
  for (const c of Array.from(blockEl.childNodes)) visit(c);
  return count;
}

function lengthOf(n: Node, root: Element): number {
  if (n.nodeType === 3) return (n.nodeValue ?? "").replace(/​/g, "").length;
  if (n.nodeType !== 1) return 0;
  const el = n as Element;
  if (el.tagName === "BR") return el.hasAttribute("data-filler") || isTrailingBreak(el, root) ? 0 : 1;
  let s = 0;
  for (const c of Array.from(el.childNodes)) s += lengthOf(c, root);
  return s;
}

/** The DOM point for a text offset inside a block's element. */
export function pointIn(blockEl: Element, o: number): { node: Node; offset: number } {
  let left = o;
  let found: { node: Node; offset: number } | null = null;
  const visit = (n: Node): void => {
    if (found) return;
    if (n.nodeType === 3) {
      const len = (n.nodeValue ?? "").length;
      if (left <= len) {
        found = { node: n, offset: left };
        return;
      }
      left -= len;
    } else if (n.nodeType === 1) {
      const el = n as Element;
      if (el.tagName === "BR") {
        if (el.hasAttribute("data-filler") || isTrailingBreak(el, blockEl)) return;
        if (left === 0) {
          const parent = el.parentNode!;
          found = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, el) };
          return;
        }
        left -= 1;
        if (left === 0) {
          const parent = el.parentNode!;
          found = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, el) + 1 };
        }
        return;
      }
      for (const c of Array.from(el.childNodes)) visit(c);
    }
  };
  const target = blockEl.tagName === "PRE" ? (blockEl.firstElementChild ?? blockEl) : blockEl;
  for (const c of Array.from(target.childNodes)) visit(c);
  if (found) return found;
  // Past the end: after the last text, before any filler.
  const kids = Array.from(target.childNodes);
  const filler = kids.findIndex((k) => k.nodeType === 1 && (k as Element).tagName === "BR" && ((k as Element).hasAttribute("data-filler") || isTrailingBreak(k as Element, blockEl)));
  return { node: target, offset: filler >= 0 ? filler : kids.length };
}

/** The selection as the browser holds it, inside a shadow root: the
 *  composed range where the browser offers one (Safari, Chrome, Firefox
 *  today), else the shadow root's own (older Chrome), else the window's. */
export function domRange(root: Node): { sc: Node; so: number; ec: Node; eo: number; backward: boolean } | null {
  const doc = root.ownerDocument!;
  const win = doc.defaultView!;
  const shadow = root.getRootNode() as ShadowRoot | Document;
  const sel = win.getSelection();
  if (!sel || sel.rangeCount === 0) {
    const own = (shadow as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.();
    if (!own || own.rangeCount === 0) return null;
    return fromSelection(own);
  }
  const composed = (sel as Selection & { getComposedRanges?: (o: unknown) => StaticRange[] }).getComposedRanges;
  if (composed && shadow instanceof win.ShadowRoot) {
    let ranges: StaticRange[];
    try {
      ranges = composed.call(sel, { shadowRoots: [shadow] });
    } catch {
      ranges = composed.call(sel, shadow) as StaticRange[];
    }
    const r = ranges[0];
    if (r && root.contains(r.startContainer)) {
      const backward = sel.anchorNode === r.endContainer && sel.anchorOffset === r.endOffset && !r.collapsed;
      return { sc: r.startContainer, so: r.startOffset, ec: r.endContainer, eo: r.endOffset, backward };
    }
  }
  const own = (shadow as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.();
  if (own && own.rangeCount > 0 && root.contains(own.anchorNode)) return fromSelection(own);
  if (root.contains(sel.anchorNode)) return fromSelection(sel);
  return null;
}

function fromSelection(sel: Selection) {
  const r = sel.getRangeAt(0);
  const backward = sel.anchorNode === r.endContainer && sel.anchorOffset === r.endOffset && !r.collapsed;
  return { sc: r.startContainer, so: r.startOffset, ec: r.endContainer, eo: r.endOffset, backward };
}

export function setDomSelection(root: Node, a: { node: Node; offset: number }, f: { node: Node; offset: number }): void {
  const win = root.ownerDocument!.defaultView!;
  const sel = win.getSelection();
  if (!sel) return;
  try {
    sel.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
  } catch {
    /* a node gone mid-redraw: the next redraw places it */
  }
}

export type { Pos, Sel };
