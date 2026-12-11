// A saved change, shown at once. Edit mode changes the words where
// they stand; a save from the content editor does the same for everything
// the page marks as showing it — a claim's value and statement wherever the
// page shows them (`data-claim`), an entry's field wherever it is rendered
// (`data-outboard-field`) — so nobody refreshes to see what they just did. What
// can't be swapped word for word (a page's body, a field shown with
// formatting) says so, and the page reloads into its build once that is live.
// A sentence citing a claim gets the claim's new figure, as the save
// carried it into the sentence's own words. A page's body swaps block
// by block when only words changed — formatting included — and waits for its
// build when blocks were added, removed or retyped.

import type { EntryDoc, EntryField } from "../server/types.js";
import { carryClaim } from "../server/claim-words.js";
import { page } from "./page.js";
import { parseMarkdown } from "./editor/markdown.js";
import type { Block, Run } from "./editor/model.js";

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** What an element reads as, a line break as a space. */
const words = (el: Element) => norm(Array.from(el.childNodes).map((n) => (n.nodeType === 1 && (n as Element).tagName === "BR" ? " " : (n.textContent ?? ""))).join(""));
/** A plain field's words drawn in place: a newline is a soft return, a `<br>`. */
function setWords(el: Element, value: string): void {
  const doc = el.ownerDocument;
  el.replaceChildren(...value.split("\n").flatMap((line, i) => (i > 0 ? [doc.createElement("br"), doc.createTextNode(line)] : [doc.createTextNode(line)])));
}
/** Whether an element shows its source's line breaks (a code block). Read
 *  before it is made editable: the browser draws an editable element `pre-wrap`. */
export const keepsBreaks = (el: HTMLElement) => /^(pre|pre-wrap|pre-line|break-spaces)$/.test(el.ownerDocument.defaultView?.getComputedStyle(el).whiteSpace ?? "");

/**
 * The words a plain field shows, with its line breaks: a `<br>` —
 * a soft return, Shift+Return — is a newline, the way a run holds one;
 * other whitespace collapses as the browser draws it, and each line is
 * trimmed, so only the breaks a reader sees are kept. An element that
 * shows its source's whitespace (a code block) is read as written.
 * Not `innerText`, which also applies `text-transform`.
 */
export function fieldWords(el: HTMLElement, pre = keepsBreaks(el)): string {
  let out = "";
  const walk = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) out += pre ? (c.nodeValue ?? "") : (c.nodeValue ?? "").replace(/\s+/g, " ");
      else if (c.nodeType === 1) {
        if ((c as Element).tagName === "BR") out += (c as Element).hasAttribute("data-filler") ? "" : "\n";
        else walk(c);
      }
    }
  };
  walk(el);
  out = out.replace(/\u00a0/g, " ");
  if (pre) return out.replace(/^\n+|\s+$/g, "");
  return out
    .split("\n")
    .map((line) => line.replace(/ +/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
}

/** Only words and line breaks inside: what a plain field draws. */
const bare = (el: Element) => Array.from(el.children).every((c) => c.tagName === "BR");
/** `[name="value"]`, the value quoted for a selector. */
const attr = (name: string, value: string) => `[${name}="${value.replace(/["\\]/g, "\\$&")}"]`;

function fieldEls(doc: Document, entryId: string, path: string): Element[] {
  return Array.from(doc.querySelectorAll(attr("data-outboard-field", `${entryId}#${path}`)));
}

/** Every other element showing the same field as `el`, given its words before and after (Edit mode); `html` when the field kept formatting. */
export function echoField(field: string | null, before: string, after: string, html = false): void {
  if (!field) return;
  const doc = page().doc;
  for (const el of Array.from(doc.querySelectorAll(attr("data-outboard-field", field)))) {
    if (words(el) !== norm(before)) continue;
    if (html) el.innerHTML = after;
    else setWords(el, after);
  }
}

/**
 * Show a saved entry's change on this page now. True when everything the
 * page shows of it is up to date; false when only its build can show it.
 */
export function showSaved(id: string, before: EntryDoc, after: EntryDoc): boolean {
  const doc = page().doc;
  if (before.kind === "claim" && after.kind === "claim") {
    // Its value and statement where the page shows them, and its figure in
    // the sentences citing it, as the save carried it.
    for (const root of Array.from(doc.querySelectorAll(attr("data-claim", id)))) {
      for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
        if (el.children.length > 0) continue;
        const next = carryClaim(el.textContent ?? "", before, after);
        if (next !== null) el.textContent = next;
      }
    }
    return true;
  }
  if ((before.kind === "json" || before.kind === "markdown") && after.kind === before.kind) {
    if (before.kind === "markdown" && after.kind === "markdown" && before.body !== after.body) return false;
    const was = new Map<string, EntryField>(before.fields.map((f) => [f.path, f]));
    const now = new Set(after.fields.map((f) => f.path));
    let complete = true;
    for (const f of after.fields) {
      const old = was.get(f.path);
      for (const el of fieldEls(doc, id, f.path)) {
        // A field taken out and put back.
        if (!isGone(el)) continue;
        bringBack(el);
        if (!old && bare(el)) setWords(el, f.value);
      }
      if (!old || old.value === f.value) continue;
      for (const el of fieldEls(doc, id, f.path)) {
        // Already showing it (Edit mode, or an earlier swap): nothing to do.
        if (words(el) === norm(f.value) && el.querySelectorAll("br").length === (f.value.match(/\n/g) ?? []).length) continue;
        if (words(el) === norm(old.value) && bare(el)) setWords(el, f.value);
        else complete = false;
      }
    }
    // A field taken out: the page no longer shows it.
    for (const old of before.fields) {
      if (now.has(old.path)) continue;
      for (const el of fieldEls(doc, id, old.path)) {
        if (isGone(el)) continue;
        if (norm(el.textContent) === norm(old.value) && el.children.length === 0 && !el.contains(el.ownerDocument.activeElement)) takeOut(el);
        else complete = false;
      }
    }
    return complete;
  }
  if (before.kind === "page" && after.kind === "page") {
    const used = new Set<Element>();
    let complete = true;
    for (const [was, now] of [
      [before.title, after.title],
      [before.description, after.description],
    ] as const) {
      if (was === now) continue;
      const els = entryEls(doc, id).filter((el) => el.children.length === 0 && norm(el.textContent) === norm(was));
      if (els.length === 0 && !entryEls(doc, id).some((el) => norm(el.textContent) === norm(now))) complete = false;
      for (const el of els) el.textContent = now;
    }
    return swapBody(doc, id, before.body, after.body, used) && complete;
  }
  // An asset is a file: its build shows it.
  return false;
}

/** Whether a page entry's change is only blocks taken out or put in another
 *  order: every block it has now it had before, word for word, and
 *  everything else about it is as it was. What an agent's quick
 *  change does, and the page already shows. */
export function onlyRearranged(before: EntryDoc, after: EntryDoc): boolean {
  if (before.kind !== "page" || after.kind !== "page" || JSON.stringify({ ...before, body: "" }) !== JSON.stringify({ ...after, body: "" })) return false;
  const had = new Map<string, number>();
  // A block's `key` and `origin` are its place in the parse, not its content.
  const same = (b: Block) => JSON.stringify({ ...b, key: "", origin: null });
  for (const b of parseMarkdown(before.body).blocks) {
    const key = same(b);
    had.set(key, (had.get(key) ?? 0) + 1);
  }
  for (const b of parseMarkdown(after.body).blocks) {
    const key = same(b);
    const n = had.get(key) ?? 0;
    if (n === 0) return false;
    had.set(key, n - 1);
  }
  return true;
}

/** A field taken out leaves no element in its build: hidden until then,
 *  its own inline display kept to give back if the field returns. */
function takeOut(el: Element): void {
  const style = (el as HTMLElement).style;
  if (!style) return;
  el.setAttribute("data-outboard-gone", style.getPropertyValue("display"));
  style.setProperty("display", "none", "important");
}

function bringBack(el: Element): void {
  const style = (el as HTMLElement).style;
  const own = el.getAttribute("data-outboard-gone") ?? "";
  el.removeAttribute("data-outboard-gone");
  if (own) style.setProperty("display", own);
  else style.removeProperty("display");
}

const isGone = (el: Element) => el.hasAttribute("data-outboard-gone");

/** Every element showing a field of the entry. */
function entryEls(doc: Document, id: string): Element[] {
  return Array.from(doc.querySelectorAll(`[data-outboard-field^="${id.replace(/["\\]/g, "\\$&")}#"]`));
}

const plain = (b: Block): string => b.runs.map((r) => r.text).join("");
const sameRuns = (a: Run[], b: Run[]) => JSON.stringify(a) === JSON.stringify(b);

/** A body's blocks swapped where only their words changed. False when the
 *  page can't show it word for word: blocks added, removed or retyped, a
 *  raw block or code changed, or a block the page doesn't mark. */
function swapBody(doc: Document, id: string, before: string, after: string, used: Set<Element>): boolean {
  if (before === after) return true;
  const a = parseMarkdown(before).blocks;
  const b = parseMarkdown(after).blocks;
  if (a.length !== b.length) return false;
  const swaps: [Element, Run[]][] = [];
  const els = entryEls(doc, id);
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.type !== y.type || (x.level ?? 0) !== (y.level ?? 0) || x.list !== y.list) return false;
    if (x.type === "raw" || x.type === "code" || x.type === "hr" || x.type === "button" || x.type === "embed") {
      if ((x.text ?? "") !== (y.text ?? "") || x.target !== y.target || x.intent !== y.intent || x.component !== y.component || JSON.stringify(x.props ?? null) !== JSON.stringify(y.props ?? null)) return false;
      continue;
    }
    if (sameRuns(x.runs, y.runs)) continue;
    const want = norm(plain(x));
    const hits = els.filter((el) => !used.has(el) && norm(el.textContent) === want);
    if (hits.length === 0) {
      // Already showing the new words (Edit mode, or an earlier swap).
      const now = norm(plain(y));
      const there = els.find((el) => !used.has(el) && norm(el.textContent) === now);
      if (!there) return false;
      used.add(there);
      continue;
    }
    for (const el of hits) {
      used.add(el);
      swaps.push([el, y.runs]);
    }
  }
  // All or nothing: a page half swapped would read as wrong.
  for (const [el, runs] of swaps) el.replaceChildren(...runsToNodes(doc, runs));
  return true;
}

/** Runs as the site's own inline elements: a link outermost, then strong, em, code. */
function runsToNodes(doc: Document, runs: Run[]): Node[] {
  const out: Node[] = [];
  for (const r of runs) {
    let node: Node = doc.createTextNode(r.text);
    const marks = new Set(r.marks ?? []);
    for (const [mark, tag] of [["code", "code"], ["em", "em"], ["strong", "strong"]] as const) {
      if (!marks.has(mark)) continue;
      const el = doc.createElement(tag);
      el.appendChild(node);
      node = el;
    }
    if (r.href) {
      const link = doc.createElement("a");
      link.href = r.href;
      link.appendChild(node);
      node = link;
    }
    out.push(node);
  }
  return out;
}
