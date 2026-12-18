// Edit mode: change the words on the page where they are.
// Every rendered corpus text carries `data-outboard-field="<entry>#<path>"`;
// while editing, the field under the pointer gets the overlay's ring (the
// site's own styles are never touched — on touch, where nothing hovers,
// fields carry a dashed outline instead). A click, or Tab to a field and
// Return, makes it editable in place; Return or Save keeps it (one commit as
// the person on the active release), Escape or Cancel puts the words back.
// A save that fails leaves the words typed and says why until dismissed.
// A page's prose (a text block, a list entry, a quote) keeps its formatting
// as it's edited: selecting words shows the same toolbar as the content
// editor's — bold, italic, a link — and a save sends the runs.
// A button or link (a field's `label` drawn as a link) opens with the
// content editor's button bar under it: its label, its link — typed,
// or a page picked by name — and, on a page, its style, saved as one change.
// Text that cites a claim, and images, open in the content editor instead;
// anything else on the page is the site's code — comment on it and mention
// @Claude.
//
// A site without a corpus keeps its words in its pages (static
// mode edits the source file and line): there every element whose
// content is words alone is editable, and a save changes that element in the
// page's own file — found by the source position the page was served with,
// or by its words when they appear once.

import { u } from "./scale.js";
import { memo, useEffect, useId, useRef, useState } from "react";
import { announce, discardDraft, flash, getApi, notify, setMode, typingAt } from "./actions.js";
import { typistIn } from "./peers.js";
import { echoField, fieldWords, keepsBreaks } from "./inplace.js";
import { openContent } from "./content.js";
import { host, isCompact, useCoarse, useViewport } from "./layers.js";
import { domRange, offsetIn, pointIn, readRuns, renderRuns, setDomSelection } from "./editor/dom.js";
import { type Block, hasMark, linkAt, normalize, type Run, type Sel, setLink, sliceRuns, styleAt, toggleMark } from "./editor/model.js";
import { LinkForm, MarkButtons, normalizeHref, useRoving } from "./editor/FormatBar.js";
import { LinkField } from "./editor/PagePicker.js";
import { BUTTON_STYLES, type ButtonIntent } from "./editor/model.js";
import { Menu, type MenuItem } from "./ui/primitives.js";
import { ChevronDown, ChevronLeft, ChevronRight, CommentAdd, SuggestIcon } from "./ui/icons.js";
import { commentOn, suggestOn } from "./pagelayer.js";
import { onPageChange, onTop, page, pagePath } from "./page.js";
import { parseInline, serializeInline } from "./editor/markdown.js";
import { bindSuggestEdit, endSuggestions, openSuggestions } from "./suggest.js";
import { store, useApp } from "./store.js";
import { cursorDecl, cursorScope, setCursor, watchAlt } from "./cursors.js";

// Only what the page needs to be usable: a text cursor (the bigger I-beam
// over the mode's arrow), and on touch (or with Increase Contrast) an
// outline, since nothing can hover there.
const styleFor = (sel: string) => `${sel}{cursor:text}
${cursorScope("edit")} :is(${sel}),${cursorScope("edit")} :is(${sel}) *{${cursorDecl("beam")}}
${sel}[contenteditable]{outline:none}
@media (hover:none),(prefers-contrast:more){${sel}{outline:${u(1)}px dashed rgba(150,98,28,.75);outline-offset:${u(3)}px}}
a,img{-webkit-user-drag:none}`;

/** Elements never edited as words, whatever they hold. */
const NOT_WORDS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TITLE", "OPTION", "TEXTAREA", "INPUT", "SELECT", "IFRAME", "CANVAS", "VIDEO", "AUDIO", "IMG", "svg"]);
/** Words alone: no element inside but a line break, and something to read.
 *  Never a `pre` or anything in one, whose whitespace a save would flatten: the server's textElements says the same. */
const wordsOnly = (el: Element) => !NOT_WORDS.has(el.tagName) && !el.closest("svg, pre") && Array.from(el.children).every((c) => c.tagName === "BR") && (el.textContent ?? "").trim() !== "";

function parseField(raw: string | null): { entry: string; path: string } | null {
  if (!raw) return null;
  const hash = raw.indexOf("#");
  return hash > 0 && hash < raw.length - 1 ? { entry: raw.slice(0, hash), path: raw.slice(hash + 1) } : null;
}

/** Text an element shows, as one line of plain words. */
const plain = (el: HTMLElement) => (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();

/** Shift+Return in a plain field: a `<br>` at the caret, and a filler after
 *  it at the end so the caret shows on the new line. The browser's
 *  own, in a plain-text field, is a newline only `pre` draws. */
function insertBreak(el: HTMLElement): void {
  const doc = el.ownerDocument;
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.commonAncestorContainer)) return;
  r.deleteContents();
  for (const f of Array.from(el.querySelectorAll("br[data-filler]"))) f.remove();
  const br = doc.createElement("br");
  r.insertNode(br);
  // Nothing to read after it: the line it opens needs something to hold the caret.
  let next: Node | null = br.nextSibling;
  while (next && next.nodeType === 3 && (next.nodeValue ?? "").trim() === "") next = next.nextSibling;
  if (!next) {
    const filler = doc.createElement("br");
    filler.setAttribute("data-filler", "");
    br.after(filler);
  }
  const at = doc.createRange();
  at.setStartAfter(br);
  at.collapse(true);
  sel.removeAllRanges();
  sel.addRange(at);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }));
}

/** A page's fields that hold runs: a text block's or a quote's content, a list entry. */
const RUNS_FIELD = /(?:^|\.)(?:content|items\.\d+)$/;
/** What a field of runs draws inside it: marks, links, line breaks. */
const RUN_TAGS = new Set(["STRONG", "B", "EM", "I", "A", "BR"]);
const canFormat = (entry: string, path: string, el: HTMLElement) => entry.startsWith("pages/") && RUNS_FIELD.test(path) && Array.from(el.querySelectorAll("*")).every((c) => RUN_TAGS.has(c.tagName) && !c.hasAttribute("data-claim"));

/** The runs an element shows, whitespace as the browser collapses it, its ends trimmed. */
function shownRuns(el: HTMLElement): Run[] {
  const copy = el.cloneNode(true) as HTMLElement;
  const walker = copy.ownerDocument.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) n.nodeValue = (n.nodeValue ?? "").replace(/[ \t\r\n]+/g, " ");
  const runs = readRuns(copy).map((r) => ({ ...r }));
  // A line break takes the spaces beside it, as the browser draws them.
  runs.forEach((r, i) => {
    r.text = r.text.replace(/ *\n */g, "\n");
    const prev = runs[i - 1];
    if (prev?.text.endsWith("\n")) r.text = r.text.replace(/^ +/, "");
    if (prev && r.text.startsWith("\n")) prev.text = prev.text.replace(/ +$/, "");
  });
  if (runs[0]) runs[0].text = runs[0].text.replace(/^ +/, "");
  const last = runs[runs.length - 1];
  if (last) last.text = last.text.replace(/ +$/, "");
  return runs.filter((r) => r.text !== "").map(({ text, marks, href }) => ({ text, ...(marks?.length ? { marks: marks.filter((m) => m !== "code") } : {}), ...(href ? { href } : {}) }));
}

/** The selection bar on the page: where, and what the selection carries. */
interface Fmt {
  top: number;
  bottom: number;
  center: number;
  marks: { strong: boolean; em: boolean; link: boolean };
  href: string | null;
}

/** A button or link on the page: the block its label belongs to, and its link and style as written (null until read, or where it has none). */
interface LinkParts {
  /** The path its label, link and style hang off: `b.cta` for `b.cta.label`. */
  base: string;
  target: string | null;
  intent: string | null;
  /** Whether a style is offered: a page's button, not a global's link. */
  styled: boolean;
}

/** A link field as last read, by entry and path, so a button opened again fills at once. */
const linkCache = new Map<string, { target: string | null; intent: string | null }>();

type Editing =
  | { el: HTMLElement; before: string; html: string; pre: boolean; kind: "field"; entry: string; path: string; rich?: { shown: Run[]; html: string }; link?: LinkParts }
  /** A site without a corpus: words in the page's file, at `src` when served with it. */
  | { el: HTMLElement; before: string; html: string; pre: boolean; kind: "text"; src?: string };

/** Page events drive the editing; the bar's buttons call into it. */
interface Controller {
  save(): void;
  cancel(): void;
  /** A button's label typed in its bar: the page shows it at once. */
  label(text: string): void;
  toggle(mark: "strong" | "em"): void;
  /** The selection now, for a link typed in the bar. */
  selection(): Sel | null;
  link(href: string | null, sel: Sel): void;
  /** Back to the words, the selection as it was. */
  refocus(sel?: Sel): void;
  /** Open the comment box to ask for other words: for the whole field, or the selected part of a field that keeps formatting. */
  suggest(selection?: boolean): void;
  /** Back to the words with the caret after them. */
  toEnd(): void;
  /** Show a suggestion in the field (null: the words as they were when it was asked for). */
  preview(text: string | null): void;
  /** Put the words back and pin a comment on them instead. */
  comment(): void;
}

function EditLayerView() {
  const mode = useApp((s) => s.mode);
  const compact = isCompact(useViewport());
  const [ctx, setCtx] = useState(0);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  // Cancel and Save wait for something to keep or put back.
  const [dirty, setDirty] = useState(false);
  const [fmt, setFmt] = useState<Fmt | null>(null);
  const [linking, setLinking] = useState<{ sel: Sel; href: string; existing: boolean } | null>(null);
  // A button's bar: what it shows now, its link and style as edited.
  const [btn, setBtn] = useState<{ text: string; target: string; intent: string; ready: boolean } | null>(null);
  const btnRef = useRef(btn);
  btnRef.current = btn;
  const styleBtn = useRef<HTMLButtonElement>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const barId = useId();
  const linkingRef = useRef(linking);
  linkingRef.current = linking;
  const coarse = useCoarse();
  const fmtRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const control = useRef<Controller | null>(null);
  const placeRef = useRef<() => void>(() => {});
  useEffect(() => onPageChange(() => setCtx((v) => v + 1)), []);
  // The bar mounts after editing starts: place it on its first frame.
  useEffect(() => {
    if (editing) placeRef.current();
  }, [editing, btn?.ready]);

  useEffect(() => {
    if (mode !== "editing") return;
    const { doc, win } = page();
    // Corpus fields, or on a site without a corpus every element of words alone, marked while editing.
    const textMode = !store.get().session?.corpus;
    const SEL = textMode ? "[data-outboard-text]" : "[data-outboard-field]";
    const marked: HTMLElement[] = [];
    if (textMode) {
      for (const el of Array.from((doc.body ?? doc.documentElement).querySelectorAll<HTMLElement>("*"))) {
        if (el === host() || !wordsOnly(el) || el.getClientRects().length === 0) continue;
        el.setAttribute("data-outboard-text", "");
        marked.push(el);
      }
    }
    setCursor({ mode: "edit" });
    const stopAlt = watchAlt(win);
    const style = doc.createElement("style");
    style.textContent = styleFor(SEL);
    (doc.head ?? doc.documentElement).appendChild(style);
    // Fields join the tab order while editing, so the keyboard reaches them.
    const tabbed: HTMLElement[] = [];
    for (const el of Array.from(doc.querySelectorAll<HTMLElement>(SEL))) {
      if (el.hasAttribute("tabindex")) continue;
      el.setAttribute("tabindex", "0");
      tabbed.push(el);
    }

    // Whether the field holds a change, as the bar shows it; and whether it did before an option was drawn in it.
    let isDirty = false;
    let dirtyWas = false;
    const mark = (d: boolean) => {
      isDirty = d;
      setDirty(d);
    };
    let current: Editing | null = null;
    let hovered: HTMLElement | null = null;
    let frame = 0;
    const ours = (e: Event) => e.composedPath().includes(host());
    const elementOf = (t: EventTarget | null) => {
      const n = t as Node | null;
      return n && typeof n.nodeType === "number" ? (n.nodeType === 1 ? (n as Element) : n.parentElement) : null;
    };
    const fieldEl = (t: EventTarget | null) => elementOf(t)?.closest<HTMLElement>(SEL) ?? null;
    const inside = (t: EventTarget | null) => !!current && !!elementOf(t) && current.el.contains(elementOf(t));

    // The rings and the bar follow their elements in one frame, like pins.
    const place = () => {
      frame = 0;
      const off = page().offset();
      const box = (div: HTMLDivElement | null, el: HTMLElement | null) => {
        if (!div) return;
        if (!el || !el.isConnected) {
          div.style.display = "none";
          return;
        }
        const r = onTop(el.getBoundingClientRect(), off);
        div.style.display = "";
        div.style.transform = `translate(${r.left - u(3)}px, ${r.top - u(3)}px)`;
        div.style.width = `${r.width + u(6)}px`;
        div.style.height = `${r.height + u(6)}px`;
      };
      box(hoverRef.current, current ? null : hovered);
      box(ringRef.current, current?.el ?? null);
      const bar = barRef.current;
      if (bar && current) {
        const r = onTop(current.el.getBoundingClientRect(), off);
        const h = bar.offsetHeight || u(40);
        const below = r.bottom + u(8);
        const top = below + h > window.innerHeight - u(8) ? r.top - h - u(8) : below;
        const left = Math.min(Math.max(u(8), r.right - bar.offsetWidth), window.innerWidth - bar.offsetWidth - u(8));
        bar.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
        bar.dataset.left = String(Math.round(left));
        bar.dataset.top = String(Math.round(top));
        bar.style.visibility = "";
      }
    };
    // The selection bar follows the selection in a field that keeps formatting.
    const blockOf = (el: HTMLElement): Block[] => [{ key: "field", type: "p", runs: readRuns(el) }];
    const selIn = (el: HTMLElement): Sel | null => {
      const r = domRange(el);
      if (!r) return null;
      const a = offsetIn(el, r.sc, r.so);
      const b = offsetIn(el, r.ec, r.eo);
      return r.backward ? { anchor: { b: 0, o: b }, focus: { b: 0, o: a } } : { anchor: { b: 0, o: a }, focus: { b: 0, o: b } };
    };
    const readFmt = () => {
      const cur = current;
      if (!cur || cur.kind !== "field" || !cur.rich) return setFmt(null);
      const sel = win.getSelection();
      const s = selIn(cur.el);
      if (!sel || sel.rangeCount === 0 || !s || s.anchor.o === s.focus.o) {
        if (!linkingRef.current) setFmt(null);
        return;
      }
      const r = onTop(sel.getRangeAt(0).getBoundingClientRect(), page().offset());
      const blocks = blockOf(cur.el);
      setFmt({ top: r.top, bottom: r.bottom, center: r.left + r.width / 2, marks: { strong: hasMark(blocks, s, "strong"), em: hasMark(blocks, s, "em"), link: hasMark(blocks, s, "link") }, href: linkAt(blocks, s) });
    };
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          place();
          readFmt();
        });
    };
    placeRef.current = schedule;

    const end = () => {
      const cur = current;
      if (!cur) return null;
      current = null;
      before = null;
      scope = null;
      typingAt(null);
      if (store.get().draft?.suggest) discardDraft();
      endSuggestions();
      mark(false);
      cur.el.removeAttribute("contenteditable");
      cur.el.removeAttribute("enterkeyhint");
      setEditing(null);
      setFmt(null);
      setLinking(null);
      setBtn(null);
      setStyleOpen(false);
      schedule();
      return cur;
    };

    const cancel = () => {
      const cur = end();
      if (!cur) return;
      cur.el.innerHTML = cur.html;
      cur.el.focus({ preventScroll: true });
      store.set({ notice: null });
      announce("Change discarded.");
    };

    const save = async () => {
      const cur = current;
      if (!cur) return;
      if (cur.kind === "field" && cur.link) return saveLink(cur, cur.link);
      // Its words with their line breaks: a soft return is a change.
      const value = fieldWords(cur.el, cur.pre);
      const runs = cur.kind === "field" && cur.rich ? shownRuns(cur.el) : null;
      if (runs && cur.kind === "field" && cur.rich ? JSON.stringify(runs) === JSON.stringify(cur.rich.shown) : value === cur.before) {
        end();
        return;
      }
      if (value === "") {
        notify("A field can’t be left empty here. Put the words back, or clear it in the content editor.");
        return;
      }
      setSaving(true);
      try {
        if (cur.kind === "field" && cur.rich && runs) await getApi().setRuns(cur.entry, cur.path, cur.rich.shown, runs);
        else if (cur.kind === "field") await getApi().setField(cur.entry, cur.path, value);
        else await getApi().setText({ page: pagePath(), before: cur.before.replace(/\s+/g, " ").trim(), after: value, tag: cur.el.tagName.toLowerCase(), ...(cur.src ? { src: cur.src } : {}) });
        end();
        const release = store.get().session?.release?.name;
        const where = release ? `the release “${release}”` : "the live site";
        store.set({ notice: null });
        flash(`Saved to ${where}`);
        announce(`Saved to ${where}.`);
        // The words show already where they were typed; anywhere else the page shows that field follows.
        if (cur.kind === "field") echoField(`${cur.entry}#${cur.path}`, cur.before, cur.el.innerHTML, true);
      } catch (e) {
        // The words stay as typed; the reason stays on screen.
        notify(e instanceof Error ? e.message : "Couldn’t save that change. Try again, or Cancel to put the words back.");
      } finally {
        setSaving(false);
      }
    };
    // A button's label, link and style: whatever changed, one commit.
    const saveLink = async (cur: Extract<Editing, { kind: "field" }>, link: LinkParts) => {
      const b = btnRef.current;
      const value = plain(cur.el);
      if (value === "") {
        notify("A button needs a label. Put the words back, or remove it in the content editor.");
        return;
      }
      const fields: { path: string; value: string }[] = [];
      if (value !== cur.before.replace(/\s+/g, " ").trim()) fields.push({ path: cur.path, value });
      if (b?.ready) {
        const target = b.target.trim() ? normalizeHref(b.target.trim()) : "";
        if (target !== (link.target ?? "") && target !== "") fields.push({ path: `${link.base}.target`, value: target });
        if (link.styled && b.intent !== (link.intent ?? "")) fields.push({ path: `${link.base}.intent`, value: b.intent });
      }
      if (!fields.length) {
        end();
        return;
      }
      setSaving(true);
      try {
        await getApi().setFields(cur.entry, fields);
        end();
        const key = `${cur.entry}#${link.base}`;
        if (b?.ready) linkCache.set(key, { target: b.target.trim() ? normalizeHref(b.target.trim()) : link.target, intent: link.styled ? b.intent : link.intent });
        const release = store.get().session?.release?.name;
        const where = release ? `the release “${release}”` : "the live site";
        store.set({ notice: null });
        flash(`Saved to ${where}`);
        announce(`Saved to ${where}.`);
        if (fields.some((f) => f.path === cur.path)) echoField(`${cur.entry}#${cur.path}`, cur.before, value);
      } catch (e) {
        notify(e instanceof Error ? e.message : "Couldn’t save that change. Try again, or Cancel to put it back.");
      } finally {
        setSaving(false);
      }
    };
    // Formatting: the field's runs through the editor's own model, drawn back
    // in place — the site's links keep their element, so their look — and
    // the selection put back where it was.
    let protos = new Map<string, Element>();
    const draw = (el: HTMLElement, runs: Run[]) => {
      renderRuns(doc, el, runs);
      for (const a of Array.from(el.querySelectorAll("a[data-href]"))) {
        const proto = protos.get(a.getAttribute("data-href")!);
        if (!proto) continue;
        const twin = proto.cloneNode(false) as Element;
        while (a.firstChild) twin.appendChild(a.firstChild);
        a.replaceWith(twin);
      }
    };
    const format = (op: (blocks: Block[], sel: Sel) => { blocks: Block[]; sel: Sel }, at?: Sel) => {
      const cur = current;
      if (!cur || cur.kind !== "field" || !cur.rich) return;
      const sel = at ?? selIn(cur.el);
      if (!sel) return;
      const next = op(blockOf(cur.el), sel);
      draw(cur.el, next.blocks[0]!.runs);
      cur.el.focus({ preventScroll: true });
      setDomSelection(cur.el, pointIn(cur.el, next.sel.anchor.o), pointIn(cur.el, next.sel.focus.o));
      schedule();
    };
    const toggle = (mark: "strong" | "em") => format((blocks, sel) => ({ blocks: toggleMark(blocks, sel, mark), sel }));
    const openLink = () => {
      const cur = current;
      const sel = cur && selIn(cur.el);
      if (!cur || !sel) return;
      const href = linkAt(blockOf(cur.el), sel);
      setLinking({ sel, href: href ?? "", existing: !!href });
    };
    // Suggested rewrites: the words asked about (the field,
    // or the selected part of one that keeps formatting), each suggestion
    // drawn in place while it is the one shown, and the words as they were
    // put back when none is.
    let before: string | null = null;
    /** A selection asked about: where it sat in the field's runs as they were. */
    let scope: { a: number; b: number; base: Run[] } | null = null;
    const putIn = (cur: Editing, text: string) => {
      if (cur.kind === "field" && cur.rich && scope) draw(cur.el, normalize([...sliceRuns(scope.base, 0, scope.a), { text, ...styleAt(scope.base, scope.a) }, ...sliceRuns(scope.base, scope.b)]));
      else if (cur.kind === "field" && cur.rich) draw(cur.el, parseInline(text));
      else if (cur.kind === "field" && cur.link) {
        cur.el.textContent = text;
        setBtn((b) => (b ? { ...b, text } : b));
      } else {
        cur.el.replaceChildren(...text.split("\n").flatMap((line, i) => (i > 0 ? [doc.createElement("br"), doc.createTextNode(line)] : [doc.createTextNode(line)])));
      }
      schedule();
    };
    /** The last heading before an element, for what its words are about. */
    const headingNear = (el: HTMLElement): string | undefined => {
      // Within the page's main content: the site's header is no heading for its words.
      const stop = el.closest("main") ?? doc.body;
      for (let n: Element | null = el; n && n !== stop; n = n.parentElement) {
        for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
          const h = s.matches("h1,h2,h3,h4") ? s : Array.from(s.querySelectorAll("h1,h2,h3,h4")).pop();
          if (h && !h.contains(el)) return plain(h as HTMLElement).slice(0, 200) || undefined;
        }
      }
      return undefined;
    };
    // The words drawn again lose the caret: after them, when the field has it.
    const preview = (text: string | null) => {
      show(text);
      const cur = current;
      const sel = win.getSelection();
      if (!cur || !sel || doc.activeElement !== cur.el) return;
      sel.selectAllChildren(cur.el);
      sel.collapseToEnd();
    };
    const show = (text: string | null) => {
      const cur = current;
      if (!cur) return;
      if (text === null) {
        if (before === null) return;
        cur.el.innerHTML = before;
        before = null;
        mark(dirtyWas);
        if (cur.kind === "field" && cur.link) setBtn((b) => (b ? { ...b, text: plain(cur.el) } : b));
        schedule();
        return;
      }
      if (before === null) {
        before = cur.el.innerHTML;
        dirtyWas = isDirty;
      }
      putIn(cur, text);
      mark(true);
    };
    const suggest = (selection = false) => {
      const cur = current;
      if (!cur) return;
      // What is asked about is the words as they stand, not an option on show.
      show(null);
      const title = (doc.title ?? "").trim();
      const context = headingNear(cur.el);
      const where = { page: title ? `${title} (${pagePath()})` : pagePath(), ...(context ? { context } : {}) };
      const sel = selection && cur.kind === "field" && cur.rich ? selIn(cur.el) : null;
      const a = sel ? Math.min(sel.anchor.o, sel.focus.o) : 0;
      const b = sel ? Math.max(sel.anchor.o, sel.focus.o) : 0;
      if (sel && b > a) {
        const base = readRuns(cur.el);
        const picked = sliceRuns(base, a, b).map((r) => r.text).join("");
        if (!picked.trim()) return;
        scope = { a, b, base };
        openSuggestions({ text: picked, kind: "plain", within: base.map((r) => r.text).join("").replace(/\s+/g, " ").trim(), ...where });
      } else {
        scope = null;
        const words: { text: string; kind: "plain" | "inline" | "label" } = cur.kind === "field" && cur.link ? { text: plain(cur.el), kind: "label" } : cur.kind === "field" && cur.rich ? { text: serializeInline(shownRuns(cur.el)), kind: "inline" } : { text: fieldWords(cur.el, cur.pre), kind: "plain" };
        if (!words.text.trim()) return;
        openSuggestions({ ...words, ...where });
      }
      setFmt(null);
      if (!suggestOn(cur.el)) endSuggestions();
    };

    control.current = {
      suggest,
      preview,
      toEnd: () => {
        const cur = current;
        if (!cur) return;
        cur.el.focus({ preventScroll: true });
        const sel = win.getSelection();
        if (!sel) return;
        sel.selectAllChildren(cur.el);
        sel.collapseToEnd();
      },
      comment: () => {
        const el = current?.el;
        if (!el) return;
        cancel();
        setMode("commenting");
        commentOn(el);
      },
      save: () => void save(),
      cancel,
      label: (text) => {
        const cur = current;
        if (!cur) return;
        cur.el.textContent = text;
        schedule();
      },
      toggle,
      selection: () => (current ? selIn(current.el) : null),
      link: (href, sel) => {
        setLinking(null);
        format((blocks, s) => setLink(blocks, s, href === null || href.trim() === "" ? null : normalizeHref(href.trim())), sel);
        announce(href ? "Link added" : "Link removed");
      },
      refocus: (sel) => {
        setLinking(null);
        const cur = current;
        if (!cur) return;
        cur.el.focus({ preventScroll: true });
        if (sel) setDomSelection(cur.el, pointIn(cur.el, sel.anchor.o), pointIn(cur.el, sel.focus.o));
        schedule();
      },
    };

    /** A button's bar: its label at once, its link and style as last read here, then as written. */
    const openLinkBar = (cur: Editing, entry: string, link: LinkParts) => {
      const key = `${entry}#${link.base}`;
      const fill = (v: { target: string | null; intent: string | null }) => {
        if (current !== cur) return;
        link.target = v.target;
        link.intent = v.intent;
        setBtn((b) => ({ text: b?.text ?? plain(cur.el), target: b?.ready ? b.target : (v.target ?? ""), intent: b?.ready ? b.intent : (v.intent ?? "primary-convert"), ready: true }));
      };
      const kept = linkCache.get(key);
      setBtn({ text: plain(cur.el), target: kept?.target ?? "", intent: kept?.intent ?? "primary-convert", ready: false });
      if (kept) fill(kept);
      const paths = [`${link.base}.target`, ...(link.styled ? [`${link.base}.intent`] : [])];
      getApi()
        .fields(entry, paths)
        .then(({ values }) => {
          const v = { target: values[paths[0]!] ?? null, intent: link.styled ? (values[paths[1]!] ?? null) : null };
          linkCache.set(key, v);
          // Read behind what was shown: an edit made meanwhile stands.
          if (current === cur && !btnRef.current?.ready) fill(v);
          else if (current === cur) {
            link.target = v.target;
            link.intent = v.intent;
          }
        })
        .catch(() => fill(kept ?? { target: null, intent: null }));
    };

    // A field a teammate is typing in holds back once: a second press
    // within a few seconds edits it anyway, since the outline is a courtesy, not a lock.
    let heldFor: { el: HTMLElement; until: number } | null = null;
    const begin = (el: HTMLElement, x?: number, y?: number) => {
      const other = typistIn(el);
      if (other && !(heldFor?.el === el && Date.now() < heldFor.until)) {
        heldFor = { el, until: Date.now() + 6000 };
        flash(`${other.name.trim().split(/\s+/)[0]} is editing this. ${x === undefined ? "Press Return" : "Click"} again to edit anyway.`, "info");
        return;
      }
      heldFor = null;
      if (textMode) {
        const src = el.getAttribute("data-outboard-src");
        const pre = keepsBreaks(el);
        current = { el, before: fieldWords(el, pre), html: el.innerHTML, pre, kind: "text", ...(src ? { src } : {}) };
      } else {
        const f = parseField(el.getAttribute("data-outboard-field"));
        if (!f) return;
        const item = { kind: f.entry.startsWith("globals/") ? ("global" as const) : ("entry" as const), id: f.entry, title: f.entry };
        const rich = el.tagName !== "IMG" && canFormat(f.entry, f.path, el);
        // Images, a cited claim, and formatting a field can't keep, open in the editor.
        if (!rich && (/\.assetRef$/.test(f.path) || el.tagName === "IMG" || el.querySelector("*:not(br)"))) {
          flash("This has formatting, a claim or an image, so it opens in the content editor.", "info");
          openContent(item);
          return;
        }
        // A label drawn as a link is a button's or a link's: its link and style edit beside it.
        const base = !rich && /(?:^|\.)label$/.test(f.path) && (el.tagName === "A" || el.closest("a")) ? f.path.replace(/\.?label$/, "") : null;
        const link: LinkParts | undefined = base ? { base, target: null, intent: null, styled: f.entry.startsWith("pages/") } : undefined;
        const pre = keepsBreaks(el);
        current = { el, before: link ? plain(el) : fieldWords(el, pre), html: el.innerHTML, pre, kind: "field", entry: f.entry, path: f.path, ...(rich ? { rich: { shown: shownRuns(el), html: el.innerHTML } } : {}), ...(link ? { link } : {}) };
        if (link) openLinkBar(current, f.entry, link);
        protos = new Map(Array.from(el.querySelectorAll("a[href]")).map((a) => [a.getAttribute("data-href") ?? a.getAttribute("href")!, a.cloneNode(false) as Element]));
      }
      setEditing(current);
      typingAt(current.kind === "field" ? { field: `${current.entry}#${current.path}` } : current.src ? { src: current.src } : null);
      if (current.kind === "field" && current.rich) el.contentEditable = "true";
      else
        try {
          el.contentEditable = "plaintext-only";
        } catch {
          el.contentEditable = "true";
        }
      el.setAttribute("enterkeyhint", "done");
      el.focus({ preventScroll: true });
      // The caret where the click was; from the keyboard, at the end.
      const sel = win.getSelection();
      const range = x !== undefined && y !== undefined ? (doc as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(x, y) : null;
      if (sel) {
        if (range && el.contains(range.startContainer)) {
          sel.removeAllRanges();
          sel.addRange(range);
        } else {
          sel.selectAllChildren(el);
          sel.collapseToEnd();
        }
      }
      announce(`Editing “${plain(el).slice(0, 60)}”. Return saves, Escape cancels.`);
      schedule();
    };

    const block = (e: Event) => {
      if (ours(e) || inside(e.target)) return;
      // A press on a field may place the caret; anything else the site never hears.
      // With ⌥ it grabs a block to move: no caret, no selection.
      if (!fieldEl(e.target) || (e as MouseEvent).altKey) e.preventDefault();
      e.stopPropagation();
    };
    const onClick = (e: MouseEvent) => {
      if (ours(e) || inside(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      // ⌥ grabs blocks to move them (move.tsx); its click edits nothing.
      if (e.altKey) return;
      if (current) {
        void save();
        return;
      }
      const el = fieldEl(e.target);
      if (!el) {
        const words = textMode && (elementOf(e.target)?.textContent ?? "").trim() !== "";
        flash(textMode ? (words ? "This has links or formatting inside, so it can’t be edited here. Comment on it instead." : "Only words can be edited in place. To change anything else, comment on it.") : "Only content can be edited in place. To change anything else, comment on it.", "info");
        return;
      }
      begin(el, e.clientX, e.clientY);
    };
    const onKey = (e: KeyboardEvent) => {
      if (current && inside(e.target)) {
        const rich = current.kind === "field" && !!current.rich;
        const mod = e.metaKey || e.ctrlKey;
        if (rich && mod && !e.altKey && ["b", "i", "k"].includes(e.key.toLowerCase())) {
          e.preventDefault();
          e.stopPropagation();
          const k = e.key.toLowerCase();
          if (k === "k") openLink();
          else toggle(k === "b" ? "strong" : "em");
          return;
        }
        if (rich && ((e.altKey && e.key === "F10") || (e.ctrlKey && e.key === "F5"))) {
          const first = fmtRef.current?.querySelector<HTMLElement>("[data-rove]");
          if (first) {
            e.preventDefault();
            first.focus({ preventScroll: true });
          }
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          void save();
        } else if (e.key === "Enter" && !rich) {
          // A soft return: a line break where the field can show one,
          // as a <br> the save reads back; a button's label, a page's title
          // and description, and a code block's own newline excepted.
          if (current.pre) return;
          e.preventDefault();
          e.stopPropagation();
          if (current.kind === "text" || (!current.link && !current.path.startsWith("meta."))) insertBreak(current.el);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
        return;
      }
      if (!current && e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
        const el = fieldEl(e.target);
        if (el && e.target === el) {
          e.preventDefault();
          e.stopPropagation();
          begin(el);
        }
      }
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || ours(e)) return;
      const el = fieldEl(doc.elementFromPoint(e.clientX, e.clientY));
      if (el !== hovered) {
        hovered = el;
        schedule();
      }
    };

    // In a field that keeps formatting, the browser's own formatting and a
    // paste's styles stay out: what's pasted arrives as words.
    const onBeforeInput = (e: InputEvent) => {
      if (inside(e.target) && current?.kind === "field" && current.rich && e.inputType.startsWith("format")) e.preventDefault();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (!inside(e.target) || current?.kind !== "field" || !current.rich) return;
      e.preventDefault();
      const text = (e.clipboardData?.getData("text/plain") ?? "").replace(/\s+/g, " ");
      if (text) doc.execCommand("insertText", false, text);
    };
    // The label typed on the page shows in the bar too.
    const onInput = (e: Event) => {
      if (inside(e.target)) {
        mark(true);
        // Typed over a suggestion: it is theirs now, and the options are done.
        if (store.get().suggest) {
          before = null;
          scope = null;
          endSuggestions();
        }
      }
      if (current?.kind === "field" && current.link && inside(e.target)) {
        const text = plain(current.el);
        setBtn((b) => (b ? { ...b, text } : b));
      }
    };
    const onSelection = () => {
      if (current?.kind === "field" && current.rich) schedule();
    };

    const opts = { capture: true } as const;
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"]) doc.addEventListener(type, block, opts);
    doc.addEventListener("click", onClick, opts);
    doc.addEventListener("keydown", onKey, opts);
    doc.addEventListener("pointermove", onMove, opts);
    doc.addEventListener("input", schedule, opts);
    doc.addEventListener("input", onInput, opts);
    doc.addEventListener("beforeinput", onBeforeInput, opts);
    doc.addEventListener("paste", onPaste, opts);
    doc.addEventListener("drop", onPaste as unknown as EventListener, opts);
    doc.addEventListener("selectionchange", onSelection);
    win.addEventListener("scroll", schedule, { capture: true, passive: true });
    win.addEventListener("resize", schedule);
    window.addEventListener("outboard-layout", schedule);
    return () => {
      // Leaving Edit mode with words typed keeps them: it saves, like clicking away.
      if (current) void save();
      cancelAnimationFrame(frame);
      control.current = null;
      placeRef.current = () => {};
      style.remove();
      stopAlt();
      setCursor({ mode: null });
      for (const el of tabbed) el.removeAttribute("tabindex");
      for (const el of marked) el.removeAttribute("data-outboard-text");
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"]) doc.removeEventListener(type, block, opts);
      doc.removeEventListener("click", onClick, opts);
      doc.removeEventListener("keydown", onKey, opts);
      doc.removeEventListener("pointermove", onMove, opts);
      doc.removeEventListener("input", schedule, opts);
      doc.removeEventListener("input", onInput, opts);
      doc.removeEventListener("beforeinput", onBeforeInput, opts);
      doc.removeEventListener("paste", onPaste, opts);
      doc.removeEventListener("drop", onPaste as unknown as EventListener, opts);
      doc.removeEventListener("selectionchange", onSelection);
      win.removeEventListener("scroll", schedule, { capture: true });
      win.removeEventListener("resize", schedule);
      window.removeEventListener("outboard-layout", schedule);
    };
  }, [mode, ctx]);

  const toolbar = useRoving(fmtRef, () => control.current?.refocus(), false);
  useEffect(() => {
    if (!fmt) toolbar.reset();
  }, [!fmt]); // eslint-disable-line react-hooks/exhaustive-deps

  const link = editing?.kind === "field" ? editing.link : undefined;
  const canSuggest = useApp((s) => !!s.session?.rewrites);
  // The option the page shows: the one pointed at in the box, else the one chosen or stepped to there.
  const sugg = useApp((s) => s.suggest);
  const shownAt = sugg ? (sugg.hover ?? sugg.active) : -1;
  const shownText = sugg && shownAt >= 0 ? (sugg.options[shownAt] ?? null) : null;
  const options = sugg?.options.length ?? 0;
  useEffect(() => {
    control.current?.preview(shownText);
    placeRef.current();
  }, [shownText, options]);
  // While the box is open it is the one thing floating: the bar steps
  // aside, and the box's foot carries this edit's Cancel and Save. The box
  // closed: back to the words, the bar under them again.
  const asking = useApp((s) => !!s.draft?.suggest);
  useEffect(() => {
    if (!asking) control.current?.toEnd();
    placeRef.current();
  }, [asking]);
  useEffect(() => {
    bindSuggestEdit({ save: () => control.current?.save() });
    return () => bindSuggestEdit(null);
  }, []);
  const styleItems: MenuItem[] = BUTTON_STYLES.map((x) => ({
    label: x.label,
    checked: btn?.intent === x.intent,
    onSelect: () => {
      setStyleOpen(false);
      setBtn((b) => (b ? { ...b, intent: x.intent as ButtonIntent } : b));
      announce(`Style: ${x.label}`);
    },
  }));

  if (mode !== "editing") return null;
  // Over the selection, or just below it on touch, where the system's edit menu never covers it (HIG › Edit menus).
  const below = !!fmt && (coarse || fmt.top < u(56));
  const half = u(70);
  const fmtStyle = fmt ? { top: below ? fmt.bottom + u(6) : fmt.top, left: Math.min(Math.max(half + u(8), fmt.center), window.innerWidth - half - u(8)) } : undefined;
  return (
    <>
      {editing && (fmt || linking) && (
        <div
          ref={fmtRef}
          className={`kbe-bar kbe-bar--page${below ? " is-below" : ""}`}
          role="toolbar"
          aria-label="Format"
          style={fmtStyle}
          onKeyDown={toolbar.onKeyDown}
          onMouseDown={(e) => {
            // The words keep their selection while the bar is used.
            if (!(e.target as HTMLElement).closest("input")) e.preventDefault();
          }}
        >
          {linking ? (
            <LinkForm
              href={linking.href}
              existing={linking.existing}
              onChange={(href) => setLinking({ ...linking, href })}
              onApply={(href) => control.current?.link(href, linking.sel)}
              onCancel={() => control.current?.refocus(linking.sel)}
              onBlur={() => setTimeout(() => setLinking((l) => (l === linking ? null : l)), 150)}
            />
          ) : (
            <MarkButtons
              marks={fmt?.marks ?? {}}
              roving={toolbar.roving}
              onToggle={(m) => control.current?.toggle(m)}
              onLink={() => {
                const sel = control.current?.selection();
                if (sel) setLinking({ sel, href: fmt?.href ?? "", existing: !!fmt?.href });
              }}
            />
          )}
          {!linking && canSuggest && (
            <>
              <span className="kbe-bar__sep" aria-hidden="true" />
              <button type="button" className="kbe-bar__btn" aria-label="Suggest other words for the selection" title="Suggest other words for the selection" {...toolbar.roving()} onClick={() => control.current?.suggest(true)}>
                <SuggestIcon />
              </button>
            </>
          )}
        </div>
      )}
      <div ref={hoverRef} className="hover" style={{ display: "none" }} aria-hidden="true" />
      <div ref={ringRef} className="hover edit-ring" style={{ display: "none" }} aria-hidden="true" />
      {editing && (
        <div
          ref={barRef}
          className={`edit-bar${compact ? " is-compact" : ""}${link && btn ? " edit-bar--button" : ""}${asking ? " is-away" : ""}`}
          style={{ visibility: "hidden" }}
          role="group"
          aria-label={link ? "Button" : "This change"}
          onKeyDown={(e) => {
            // In the bar's fields, Return keeps the change and Escape puts it back, as on the words.
            if (!(e.target as HTMLElement).matches("input")) return;
            if (e.key === "Enter") {
              e.preventDefault();
              control.current?.save();
            } else if (e.key === "Escape" && !styleOpen) {
              e.preventDefault();
              control.current?.cancel();
            }
          }}
        >
          {link && btn && (
            <>
              <label className="kbe-field">
                <span className="kbe-field__label">Label</span>
                <input
                  className="kbe-bar__input kbe-bar__input--label"
                  value={btn.text}
                  onChange={(e) => {
                    setBtn({ ...btn, text: e.target.value });
                    control.current?.label(e.target.value);
                  }}
                  enterKeyHint="done"
                />
              </label>
              {btn.ready ? (
                <LinkField id={`${barId}-link`} value={btn.target} onChange={(target) => setBtn((b) => (b ? { ...b, target } : b))} onPicked={(target) => announce(`Link: ${target}`)} />
              ) : (
                <div className="kbe-field kbe-field--link">
                  <span className="kbe-field__label">Link</span>
                  <input className="kbe-bar__input kbe-link__input" disabled placeholder="Reading…" aria-label="Link" />
                </div>
              )}
              {link.styled && (
                <div className="kbe-field">
                  <span className="kbe-field__label" id={`${barId}-style`}>
                    Style
                  </span>
                  <button ref={styleBtn} type="button" disabled={!btn.ready} className="kbe-bar__btn kbe-bar__text kbe-field__pick" aria-haspopup="menu" aria-expanded={styleOpen} aria-labelledby={`${barId}-style ${barId}-style-v`} onPointerDown={(e) => e.preventDefault()} onClick={() => setStyleOpen((o) => !o)}>
                    <span id={`${barId}-style-v`}>{BUTTON_STYLES.find((x) => x.intent === btn.intent)?.label ?? btn.intent}</span>
                    <ChevronDown size={12} />
                  </button>
                </div>
              )}
              <span className="kbe-bar__sep edit-bar__sep" aria-hidden="true" />
            </>
          )}
          {/* The formatting bar's own buttons: other words, named; after a line, the lesser way out — a comment instead of an edit. */}
          {canSuggest && !editing.pre && (
            <>
              <button type="button" className="kbe-bar__btn kbe-bar__text" title="Ask for other ways to say this" aria-label="Suggest" aria-haspopup="dialog" onPointerDown={(e) => e.preventDefault()} onClick={() => control.current?.suggest()}>
                <SuggestIcon />
                <span>Suggest</span>
              </button>
              <span className="kbe-bar__sep" aria-hidden="true" />
            </>
          )}
          <button type="button" className="kbe-bar__btn" title="Comment on this instead" aria-label="Comment on this instead" onPointerDown={(e) => e.preventDefault()} onClick={() => control.current?.comment()}>
            <CommentAdd />
          </button>
          {(dirty || (link && btn)) && (
            <>
              <span className="kbe-bar__sep edit-bar__sep" aria-hidden="true" />
              <button type="button" className="btn btn--sm" onPointerDown={(e) => e.preventDefault()} onClick={() => control.current?.cancel()}>
                Cancel
              </button>
              <button type="button" className="btn btn--sm btn--primary" disabled={saving} onPointerDown={(e) => e.preventDefault()} onClick={() => control.current?.save()}>
                {saving ? "Saving…" : "Save"}
              </button>
            </>
          )}
        </div>
      )}
      <Menu items={styleItems} open={styleOpen && !!link} onClose={() => setStyleOpen(false)} anchor={styleBtn} prefer="bottom" align="start" label="Button style" returnFocus />
    </>
  );
}

/** Its own store reads draw it, not the app's. */
export const EditLayer = memo(EditLayerView);
