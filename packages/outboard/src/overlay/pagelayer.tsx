// Everything drawn over the site: the hover outline and its label while
// Commenting, the numbered pins, and the draft pin. Also the page agent —
// hit-testing with the overlay excluded, capturing the click so the site's
// own links and buttons don't fire, keyboard targeting (↑ parent, ↓ child,
// ← → siblings, Return composes), and re-anchoring pins whenever the page
// loads, resizes or mutates. Positions are written straight to the DOM in
// one requestAnimationFrame, never through React, so scrolling stays cheap.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { liveOf, tabOf } from "../server/threads.js";
import type { Thread } from "../server/types.js";
import { announce, apiBase, isUnread, displayName, openThread, takePick, updateDraft } from "./actions.js";
import { areaBox, captureAnchor, captureArea, containingElement, describeArea, describeElement, resolveAnchor, type Box } from "./anchor.js";
import { captureViewport, preloadCapture } from "./capture.js";
import { describeQuote, findQuote, quoteEnd, quoteHost, quoteOf } from "./quote.js";
import { relVars } from "./format.js";
import { activeInside, host, prefersReducedMotion } from "./layers.js";
import { getBottomInset, onPageChange, page, pageMeta, pagePath, requestReposition, revealElement, samePage } from "./page.js";
import { store, useApp, type Draft } from "./store.js";
import { Check } from "./ui/icons.js";
import { altHeld, onAlt, PEN_RED, setCursor, watchAlt } from "./cursors.js";
import { canDictate } from "./dictate.js";

/** The element a pointer or tap means: never the overlay, the root, or an SVG's insides. */
/** How long a press holds still before a drag marks out an area. */
const HOLD_MS = 350;
/** How long a press holds still before it opens a comment that's already
 *  listening: past the hold that arms an area. */
const TALK_MS = 1000;
/** How far a pointer moves before a press is a drag: about three points (HIG › Drag and drop). */
const SLOP = 3;
/** An area smaller than this either way is a click, px. */
const MIN_AREA = 8;
/** Room left round a drawing's marks for its area, px. */
const INK_PAD = 6;
/** At most this many strokes on one comment, and points in a stroke (the server's limits). */
const INK_STROKES = 24;
const INK_POINTS = 200;

type Pt = { x: number; y: number };

/** An anchor's drawing on the page now, in viewport pixels, given its element's box. */
function inkPoints(anchor: Draft["anchor"], r: { left: number; top: number; width: number; height: number }): Pt[][] | null {
  if (!anchor.area || !anchor.ink?.length) return null;
  const b = areaBox(anchor.area, r);
  const w = b.right - b.left;
  const h = b.bottom - b.top;
  return anchor.ink.map((s) => {
    const pts: Pt[] = [];
    for (let i = 0; i + 1 < s.length; i += 2) pts.push({ x: b.left + s[i]! * w, y: b.top + s[i + 1]! * h });
    return pts;
  });
}

/** A stroke as an SVG path, offset and scaled onto the overlay. */
function inkPath(pts: Pt[], off: { x: number; y: number; scale: number }): string {
  return pts.map((p, i) => `${i ? "L" : "M"}${(off.x + p.x * off.scale).toFixed(1)} ${(off.y + p.y * off.scale).toFixed(1)}`).join("");
}

/** Every `n`th point, the last kept, so a stroke fits the limit. */
function thin(pts: Pt[]): Pt[] {
  if (pts.length <= INK_POINTS) return pts;
  const step = (pts.length - 1) / (INK_POINTS - 1);
  return Array.from({ length: INK_POINTS }, (_, i) => pts[Math.round(i * step)]!);
}

function pick(node: EventTarget | Node | null): Element | null {
  // nodeType, never instanceof: in split mode the nodes belong to the frame's realm.
  const n = node as Node | null;
  let el: Element | null = n && typeof n.nodeType === "number" ? (n.nodeType === 1 ? (n as Element) : n.parentElement) : null;
  if (!el) return null;
  if (el === host() || el.tagName === "OUTBOARD-APP") return null;
  const svg = el.closest("svg");
  if (svg && svg !== el) el = svg;
  const tag = el.tagName.toLowerCase();
  if (tag === "html" || tag === "body") return null;
  return el;
}

/** Whether a draft may start: a draft with words in it is never replaced. */
function draftFree(): boolean {
  const s = store.get();
  // A pick for a message's box starts no draft, so it replaces none.
  if (s.picking) return true;
  if (s.draft && s.draft.text.trim() !== "") {
    // Never throw away words: the draft stays where it is, collapsed; its pin reopens it.
    updateDraft({ open: false });
    announce("Your draft is kept. Select its pin to finish it, or its X to discard it.");
    return false;
  }
  return true;
}

/** The element under a point on the page, past the overlay (it may be under the pointer). */
function hitAt(doc: Document, x: number, y: number): Element | null {
  for (const el of doc.elementsFromPoint(x, y)) {
    const p = pick(el);
    if (p) return p;
  }
  return null;
}

/** Whether a point is on a character of the site's text: a drag that starts
 *  there selects words; anywhere else it marks out an area. */
function overText(doc: Document, x: number, y: number): boolean {
  const d = doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null };
  let node: Node | null = null;
  let offset = 0;
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    node = p?.offsetNode ?? null;
    offset = p?.offset ?? 0;
  } else if (d.caretRangeFromPoint) {
    const r = d.caretRangeFromPoint(x, y);
    node = r?.startContainer ?? null;
    offset = r?.startOffset ?? 0;
  }
  if (!node || node.nodeType !== 3 || pick(node) === null) return false;
  const text = node as Text;
  const range = doc.createRange();
  for (const i of [offset - 1, offset]) {
    if (i < 0 || i >= text.length || !text.data[i]!.trim()) continue;
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    for (const b of Array.from(range.getClientRects())) if (x >= b.left - 2 && x <= b.right + 2 && y >= b.top && y <= b.bottom) return true;
  }
  return false;
}

/** A draft on `el`, captured now: the page as the person sees it, open menus and all. */
function beginDraft(el: Element, anchor: Draft["anchor"], label: string): void {
  const ctx = page();
  const { page: pg, meta } = pageMeta(ctx);
  const r = el.getBoundingClientRect();
  const area = anchor.area ? areaBox(anchor.area, r) : undefined;
  const ink = inkPoints(anchor, r);
  const shot = captureViewport(apiBase(), ctx, { x: r.left + r.width * anchor.offset.x, y: r.top + r.height * anchor.offset.y, ...(area ? { area } : {}), ...(ink ? { ink, pen: PEN_RED } : {}) });
  // Picked from a message's box: the same anchor and picture go to the box, not to a new comment.
  if (store.get().picking) return takePick({ anchor, page: pg, meta, label, shot });
  const kept = store.get().draft;
  store.set({ draft: { anchor, page: pg, meta, element: el, range: null, label, text: kept?.text ?? "", files: kept?.files ?? [], open: true, shot, error: null }, popover: null });
}

/** A comment pinned to an element at its middle: Edit mode's Comment, for words that need someone else rather than an edit. */
export function commentOn(el: Element): void {
  const r = el.getBoundingClientRect();
  if (draftFree()) beginDraft(el, captureAnchor(el, r.left + r.width / 2, r.top + r.height / 2), describeElement(el));
}

/** The comment box on an element as an ask for other words: no pin and no picture, since nothing is posted. False when a comment already being written keeps the box. */
export function suggestOn(el: Element): boolean {
  const kept = store.get().draft;
  // An ask already in the box is this one's; a comment being written keeps the box.
  if (!kept?.suggest && !draftFree()) return false;
  const { page: pg, meta } = pageMeta(page());
  const r = el.getBoundingClientRect();
  store.set({ draft: { anchor: captureAnchor(el, r.left + r.width / 2, r.top + r.height / 2), page: pg, meta, element: el, range: null, label: describeElement(el), text: kept?.suggest ? kept.text : "", files: [], open: true, shot: Promise.resolve(null), error: null, suggest: true }, popover: null });
  return true;
}

function startDraft(el: Element, x: number, y: number): void {
  if (draftFree()) beginDraft(el, captureAnchor(el, x, y), describeElement(el));
}

/** A comment on marks drawn over the page with ⌥ held: an area round
 *  them, the marks kept as fractions of it. Drawing again while that draft
 *  is open adds to it, its words kept. */
function startInkDraft(strokes: Pt[][]): void {
  const d = store.get().draft;
  let all = strokes;
  const old = d?.anchor.ink && d.element?.isConnected && !d.suggest && !store.get().picking ? inkPoints(d.anchor, d.element.getBoundingClientRect()) : null;
  if (old) all = [...old, ...strokes];
  else if (!draftFree()) return;
  all = all.slice(-INK_STROKES).map(thin);
  const xs = all.flat().map((p) => p.x);
  const ys = all.flat().map((p) => p.y);
  const box: Box = { left: Math.min(...xs) - INK_PAD, top: Math.min(...ys) - INK_PAD, right: Math.max(...xs) + INK_PAD, bottom: Math.max(...ys) + INK_PAD };
  const doc = page().doc;
  const start = hitAt(doc, (box.left + box.right) / 2, (box.top + box.bottom) / 2) ?? doc.body;
  if (!start) return;
  const el = containingElement(start, box);
  const anchor = captureArea(el, box);
  const b = areaBox(anchor.area!, el.getBoundingClientRect());
  const w = b.right - b.left || 1;
  const h = b.bottom - b.top || 1;
  const frac = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
  anchor.ink = all.map((s) => s.flatMap((p) => [frac((p.x - b.left) / w), frac((p.y - b.top) / h)]));
  beginDraft(el, anchor, describeArea(el, true));
}

/** A comment on the area dragged out over the page. */
function startAreaDraft(box: Box): void {
  if (!draftFree()) return;
  const doc = page().doc;
  const start = hitAt(doc, (box.left + box.right) / 2, (box.top + box.bottom) / 2) ?? doc.body;
  if (!start) return;
  const el = containingElement(start, box);
  beginDraft(el, captureArea(el, box), describeArea(el));
}

/** The draft's pin dropped at a point: it marks what's there now, its words
 *  kept. An area moves with its pin, the same size. */
function moveDraft(x: number, y: number): void {
  const d = store.get().draft;
  if (!d) return;
  const doc = page().doc;
  const shifted = draftArea(d, { x, y });
  if (shifted) {
    const start = hitAt(doc, (shifted.left + shifted.right) / 2, (shifted.top + shifted.bottom) / 2) ?? doc.body;
    if (!start) return;
    const el = containingElement(start, shifted);
    const moved = captureArea(el, shifted);
    // A drawing moves with its area, the same marks.
    if (d.anchor.ink) moved.ink = d.anchor.ink;
    return beginDraft(el, moved, describeArea(el, !!d.anchor.ink));
  }
  const el = hitAt(doc, x, y);
  if (el) beginDraft(el, captureAnchor(el, x, y), describeElement(el));
}

/** The draft's area on the page now, or with its pin (the top-right corner) at `pin`. */
function draftArea(d: Draft, pin?: { x: number; y: number }): Box | null {
  if (!d.anchor.area || !d.element?.isConnected) return null;
  const box = areaBox(d.anchor.area, d.element.getBoundingClientRect());
  if (!pin) return box;
  const w = box.right - box.left;
  const h = box.bottom - box.top;
  return { left: pin.x - w, top: pin.y, right: pin.x, bottom: pin.y + h };
}

/** Draw `box` (page pixels) on an outline element, or hide it. */
function outline(node: HTMLElement | null, box: Box | null, off: { x: number; y: number; scale: number }): void {
  if (!node) return;
  if (!box) {
    node.style.display = "none";
    return;
  }
  node.style.display = "";
  node.style.transform = `translate(${Math.round(off.x + box.left * off.scale)}px, ${Math.round(off.y + box.top * off.scale)}px)`;
  node.style.width = `${Math.round((box.right - box.left) * off.scale)}px`;
  node.style.height = `${Math.round((box.bottom - box.top) * off.scale)}px`;
}

/** A comment on selected words. False when the selection holds none. */
export function startQuoteDraft(selected: Range): boolean {
  const range = selected.cloneRange();
  const el = quoteHost(range);
  const quote = el ? quoteOf(range, el) : null;
  if (!el || !quote) return false;
  if (!draftFree()) return true;
  const ctx = page();
  const end = quoteEnd(range);
  const r = el.getBoundingClientRect();
  const anchor = captureAnchor(el, end?.x ?? r.left + r.width / 2, end?.y ?? r.top + r.height / 2);
  anchor.quote = quote;
  const { page: pg, meta } = pageMeta(ctx);
  const shot = captureViewport(apiBase(), ctx, { x: end?.x ?? r.left + r.width * anchor.offset.x, y: end?.y ?? r.top + r.height * anchor.offset.y });
  // The highlight stands in for the selection from here on.
  ctx.win.getSelection()?.removeAllRanges();
  if (store.get().picking) {
    takePick({ anchor, page: pg, meta, label: describeQuote(quote), shot });
    return true;
  }
  store.set({ draft: { anchor, page: pg, meta, element: el, range, label: describeQuote(quote), text: "", files: [], open: true, shot, error: null }, popover: null });
  return true;
}

/** The page's live selection, when it holds words on the site (not the overlay). */
export function siteSelection(): Range | null {
  const { win } = page();
  const sel = win.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!range.toString().trim()) return null;
  const el = quoteHost(range);
  if (!el || el.closest("outboard-app") || el === host()) return null;
  return range;
}

/** Highlight quoted words through the CSS Custom Highlight API: no change to
 *  the site's DOM. Where it is missing, the pin alone marks the words. */
const HIGHLIGHT_CSS = `::highlight(outboard-quote){background-color:rgba(210,154,85,.22)}::highlight(outboard-quote-on){background-color:rgba(210,154,85,.5)}`;
type HighlightCtor = new (...ranges: Range[]) => unknown;
function paintHighlights(win: Window, quiet: Range[], on: Range[]): void {
  const w = win as Window & { Highlight?: HighlightCtor; CSS?: { highlights?: Map<string, unknown> } };
  const registry = w.CSS?.highlights;
  if (!w.Highlight || !registry) return;
  const doc = win.document;
  if (!doc.getElementById("outboard-highlight")) {
    const style = doc.createElement("style");
    style.id = "outboard-highlight";
    style.textContent = HIGHLIGHT_CSS;
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  if (quiet.length) registry.set("outboard-quote", new w.Highlight(...quiet));
  else registry.delete("outboard-quote");
  if (on.length) registry.set("outboard-quote-on", new w.Highlight(...on));
  else registry.delete("outboard-quote-on");
}

function PageLayerView() {
  const threads = useApp((s) => s.threads);
  const view = useApp((s) => s.view);
  const tab = useApp((s) => s.tab);
  const showPublished = useApp((s) => s.showPublished);
  const general = useApp((s) => (s.session?.scope === "main" ? s.session.release : null));
  const mode = useApp((s) => s.mode);
  // Only where the draft sits, never its words: typing a comment must not
  // re-render this layer and re-measure every pin on each key.
  const hasDraft = useApp((s) => s.draft !== null);
  /** An ask for other words pins nothing. */
  const suggesting = useApp((s) => !!s.draft?.suggest);
  const draftAnchor = useApp((s) => s.draft?.anchor ?? null);
  const draftElement = useApp((s) => s.draft?.element ?? null);
  const draftRange = useApp((s) => s.draft?.range ?? null);
  const draftOpen = useApp((s) => s.draft?.open ?? false);
  const selected = useApp((s) => s.selected);
  const pulse = useApp((s) => s.pulse);
  const opened = useApp((s) => s.opened);
  const me = useApp((s) => s.session?.user.handle);
  const [ctxVersion, setCtxVersion] = useState(0);
  const [path, setPath] = useState(() => pagePath());
  const [quoteVersion, setQuoteVersion] = useState(0);

  const pinEls = useRef(new Map<string, HTMLButtonElement>());
  const targets = useRef(new Map<string, Element | null>());
  /** Quoted words, found again inside each quote thread's element. */
  const quotes = useRef(new Map<string, Range>());
  const hoverRef = useRef<HTMLDivElement>(null);
  const draftPinRef = useRef<HTMLButtonElement>(null);
  /** The draft's area, the open thread's area, and the box being dragged out. */
  const draftAreaRef = useRef<HTMLDivElement>(null);
  const threadAreaRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);
  const band = useRef<Box | null>(null);
  /** Marks drawn on the page: the draft's, the open thread's, and the strokes being drawn with ⌥ held. */
  const inkRef = useRef<SVGSVGElement>(null);
  /** The strokes being drawn, in the document's pixels (so a scroll keeps them on the page), and the pointer drawing one. */
  const pen = useRef<{ strokes: Pt[][]; id: number | null }>({ strokes: [], id: null });
  /** The draft pin while it's dragged: where the press began, and where it is now (page pixels). */
  const pinDrag = useRef<{ id: number; x: number; y: number; at: { x: number; y: number } | null } | null>(null);
  const dropped = useRef(0);
  const hoverTarget = useRef<Element | null>(null);
  const frame = useRef(0);

  useEffect(
    () =>
      onPageChange(() => {
        setCtxVersion((v) => v + 1);
        setPath(pagePath());
      }),
    [],
  );

  const here = useMemo(() => threads.filter((t) => t.anchor && samePage(t.page.path, path)), [threads, path]);
  const shown = useMemo(() => {
    if (view.kind === "thread") return here.filter((t) => t.id === view.id);
    // General updates' live comments pin only while Resolved shows them.
    return here.filter((t) => (tab === "resolved" ? tabOf(t) === "resolved" && (showPublished || !liveOf(t, general)) : tabOf(t) !== "resolved"));
  }, [here, view, tab, showPublished, general]);

  // ---------------------------------------------------------- positions
  const position = useCallback(() => {
    frame.current = 0;
    const ctx = page();
    const off = ctx.offset();
    const { width, height } = ctx.size();
    for (const t of shown) {
      const btn = pinEls.current.get(t.id);
      if (!btn) continue;
      const el = targets.current.get(t.id);
      if (!el || !el.isConnected) {
        btn.style.display = "none";
        continue;
      }
      const r = el.getBoundingClientRect();
      const words = quotes.current.get(t.id);
      const end = words ? quoteEnd(words) : null;
      const x = end ? end.x : r.left + r.width * t.anchor!.offset.x;
      const y = end ? end.y : r.top + r.height * t.anchor!.offset.y;
      const visible = r.width + r.height > 0 && x >= -4 && y >= -4 && x <= width + 4 && y <= height + 4;
      btn.style.display = visible ? "" : "none";
      btn.style.transform = `translate(${Math.round(off.x + x * off.scale)}px, ${Math.round(off.y + y * off.scale)}px)`;
    }
    const d = store.get().draft;
    const dp = draftPinRef.current;
    const dragged = pinDrag.current?.at ?? null;
    if (d && dp && dragged) dp.style.transform = `translate(${Math.round(off.x + dragged.x * off.scale)}px, ${Math.round(off.y + dragged.y * off.scale)}px)`;
    else if (d && dp) {
      const el = d.element;
      if (el && el.isConnected) {
        const r = el.getBoundingClientRect();
        const end = d.range ? quoteEnd(d.range) : null;
        dp.style.display = "";
        dp.style.transform = `translate(${Math.round(off.x + (end ? end.x : r.left + r.width * d.anchor.offset.x) * off.scale)}px, ${Math.round(off.y + (end ? end.y : r.top + r.height * d.anchor.offset.y) * off.scale)}px)`;
      } else dp.style.display = "none";
    }
    // A drawing shows its marks, not the box round them.
    const draftBox = d ? draftArea(d, dragged ?? undefined) : null;
    outline(draftAreaRef.current, d?.anchor.ink ? null : draftBox, off);
    outline(bandRef.current, band.current, off);
    const sel = store.get().selected;
    const open = sel ? shown.find((t) => t.id === sel && t.anchor?.area) : undefined;
    const openEl = open ? targets.current.get(open.id) : null;
    const openRect = open && openEl?.isConnected ? openEl.getBoundingClientRect() : null;
    outline(threadAreaRef.current, open && openRect && !open.anchor!.ink ? areaBox(open.anchor!.area!, openRect) : null, off);
    const svg = inkRef.current;
    if (svg) {
      const strokes: Pt[][] = [];
      if (d?.anchor.ink && draftBox) {
        // Drawn where its area is now: under a dragged pin too.
        const w = draftBox.right - draftBox.left;
        const h = draftBox.bottom - draftBox.top;
        for (const s of d.anchor.ink) {
          const pts: Pt[] = [];
          for (let i = 0; i + 1 < s.length; i += 2) pts.push({ x: draftBox.left + s[i]! * w, y: draftBox.top + s[i + 1]! * h });
          strokes.push(pts);
        }
      }
      if (open && openRect) strokes.push(...(inkPoints(open.anchor!, openRect) ?? []));
      const { win } = ctx;
      for (const s of pen.current.strokes) strokes.push(s.map((p) => ({ x: p.x - win.scrollX, y: p.y - win.scrollY })));
      const ds = strokes.filter((s) => s.length).map((s) => inkPath(s.length === 1 ? [s[0]!, { x: s[0]!.x + 0.01, y: s[0]!.y }] : s, off));
      svg.style.display = ds.length ? "" : "none";
      svg.innerHTML = ds.length ? ds.map((p) => `<path class="ink__halo" d="${p}"/>`).join("") + ds.map((p) => `<path class="ink__line" d="${p}"/>`).join("") : "";
    }
    const hv = hoverRef.current;
    const target = hoverTarget.current;
    if (hv) {
      // While the draft's pin is dragged (not an area's), what it would mark.
      const show = dragged ? !d?.anchor.area : store.get().mode === "commenting" && !(d && d.open) && !band.current && !altHeld() && pen.current.id === null;
      if (show && target && target.isConnected) {
        const r = target.getBoundingClientRect();
        hv.style.display = "";
        hv.style.transform = `translate(${off.x + r.left * off.scale}px, ${off.y + r.top * off.scale}px)`;
        hv.style.width = `${r.width * off.scale}px`;
        hv.style.height = `${r.height * off.scale}px`;
      } else hv.style.display = "none";
    }
    requestReposition();
  }, [shown]);

  const schedule = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(position);
  }, [position]);

  // ---------------------------------------------------------- re-anchoring
  const resolveAll = useCallback(() => {
    const doc = page().doc;
    const orphans: string[] = [];
    const map = new Map<string, Element | null>();
    const words = new Map<string, Range>();
    for (const t of here) {
      const found = resolveAnchor(t.anchor!, doc);
      map.set(t.id, found?.el ?? null);
      if (!found) orphans.push(t.id);
      const quote = t.anchor!.quote;
      if (found && quote) {
        const range = findQuote(found.el, quote) ?? (doc.body ? findQuote(doc.body, quote) : null);
        if (range) words.set(t.id, range);
      }
    }
    targets.current = map;
    quotes.current = words;
    setQuoteVersion((v) => v + 1);
    const old = store.get().orphans;
    if (old.length !== orphans.length || old.some((id, i) => id !== orphans[i])) store.set({ orphans });
    schedule();
  }, [here, schedule]);

  useEffect(() => {
    resolveAll();
  }, [resolveAll, ctxVersion]);

  useEffect(() => {
    const ctx = page();
    const { doc, win } = ctx;
    let debounce = 0;
    const onMutate = () => {
      clearTimeout(debounce);
      debounce = window.setTimeout(resolveAll, 200);
      schedule();
    };
    const mo = new MutationObserver(onMutate);
    mo.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true, characterData: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(doc.documentElement);
    win.addEventListener("scroll", schedule, { capture: true, passive: true });
    win.addEventListener("resize", schedule);
    win.addEventListener("load", resolveAll);
    window.addEventListener("resize", schedule);
    window.addEventListener("outboard-layout", schedule);
    return () => {
      clearTimeout(debounce);
      mo.disconnect();
      ro.disconnect();
      win.removeEventListener("scroll", schedule, { capture: true });
      win.removeEventListener("resize", schedule);
      win.removeEventListener("load", resolveAll);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("outboard-layout", schedule);
    };
  }, [resolveAll, schedule, ctxVersion]);

  useEffect(() => {
    schedule();
  }, [schedule, hasDraft, draftAnchor, draftElement, draftRange, draftOpen, mode, selected]);

  // ---------------------------------------------------------- quoted words
  useEffect(() => {
    const quiet: Range[] = [];
    const on: Range[] = [];
    for (const t of shown) {
      const range = quotes.current.get(t.id);
      if (range) (selected === t.id ? on : quiet).push(range);
    }
    if (draftRange) on.push(draftRange);
    paintHighlights(page().win, quiet, on);
  }, [shown, selected, draftRange, quoteVersion, ctxVersion]);

  useEffect(() => () => paintHighlights(page().win, [], []), []);

  // ---------------------------------------------------------- pulse
  useEffect(() => {
    if (!pulse) return;
    const el = targets.current.get(pulse.id);
    if (el && el.isConnected) revealElement(el, { bottomInset: getBottomInset() });
    const btn = pinEls.current.get(pulse.id);
    if (!btn) return;
    btn.classList.remove("is-pulsing");
    void btn.offsetWidth; // restart the animation
    btn.classList.add("is-pulsing");
    const t = setTimeout(() => btn.classList.remove("is-pulsing"), prefersReducedMotion() ? 1200 : 2000);
    return () => clearTimeout(t);
  }, [pulse]);

  // ---------------------------------------------------------- the page agent
  useEffect(() => {
    if (mode !== "commenting") {
      hoverTarget.current = null;
      pen.current = { strokes: [], id: null };
      schedule();
      return;
    }
    void preloadCapture(apiBase());
    const ctx = page();
    const { doc, win } = ctx;
    const ours = (e: Event) => e.composedPath().includes(host());
    // Dragging out an area: from anywhere but the site's words at
    // once; from words, or by touch, after holding still — a quick drag
    // there selects words, and a quick swipe scrolls. On a phone a long
    // press on words still selects them.
    let press: { id: number; x: number; y: number; touch: boolean; onText: boolean; armed: boolean; active: boolean; timer: number } | null = null;
    const noSelect = doc.createElement("style");
    noSelect.textContent = "*{-webkit-user-select:none!important;user-select:none!important}";
    setCursor({ mode: "comment" });
    const stopAlt = watchAlt(win);
    const endPress = () => {
      if (press) clearTimeout(press.timer);
      press = null;
      noSelect.remove();
      setCursor({ area: false });
      if (band.current) {
        band.current = null;
        schedule();
      }
    };
    const arm = () => {
      if (!press) return;
      press.armed = true;
      (doc.head ?? doc.documentElement).appendChild(noSelect);
      setCursor({ area: true });
      win.getSelection()?.removeAllRanges();
    };
    // Drawing: with ⌥ held each press draws a stroke; letting go of ⌥ opens the comment on them.
    const finishPen = () => {
      const p = pen.current;
      if (p.id !== null) return;
      const strokes = p.strokes
        .map((s) => s.map((pt) => ({ x: pt.x - win.scrollX, y: pt.y - win.scrollY })))
        .filter((s) => {
          const xs = s.map((pt) => pt.x);
          const ys = s.map((pt) => pt.y);
          return Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys) > SLOP;
        });
      pen.current = { strokes: [], id: null };
      if (strokes.length) startInkDraft(strokes);
      schedule();
    };
    const stopAltDone = onAlt((alt) => {
      if (!alt) finishPen();
      schedule();
    });
    // Press and hold with a mouse: the comment opens on what's under
    // the press, listening, for as long as it's held; a hold that said
    // nothing goes on listening after it lifts. A finger's long press stays
    // the phone's own: it selects words to quote them.
    let talk: { x: number; y: number; timer: number; fired: boolean } | null = null;
    const endTalk = () => {
      if (talk) clearTimeout(talk.timer);
      talk = null;
    };
    const fireTalk = () => {
      if (!talk || talk.fired) return;
      const s = store.get();
      const el = pick(doc.elementFromPoint(talk.x, talk.y));
      if (!el || s.picking || s.draft?.open || band.current || pen.current.strokes.length || !draftFree()) return endTalk();
      talk.fired = true;
      endPress();
      win.getSelection()?.removeAllRanges();
      hoverTarget.current = el;
      beginDraft(el, captureAnchor(el, talk.x, talk.y), describeElement(el));
      updateDraft({ dictate: "now" });
    };
    /** The press that held is over: its click pins nothing more, and the box hears that it lifted. */
    const liftTalk = (at: number) => {
      const fired = talk?.fired;
      endTalk();
      if (!fired) return false;
      selectedAt = at;
      updateDraft({ lifted: Date.now() });
      return true;
    };
    const onDown = (e: PointerEvent) => {
      endPress();
      endTalk();
      if (ours(e) || e.button !== 0 || !e.isPrimary) return;
      if (e.pointerType === "mouse" && !e.altKey && canDictate()) talk = { x: e.clientX, y: e.clientY, fired: false, timer: window.setTimeout(fireTalk, TALK_MS) };
      if (e.altKey && e.pointerType !== "touch") {
        e.preventDefault();
        win.getSelection()?.removeAllRanges();
        pen.current.id = e.pointerId;
        pen.current.strokes.push([{ x: e.clientX + win.scrollX, y: e.clientY + win.scrollY }]);
        hoverTarget.current = null;
        schedule();
        return;
      }
      const touch = e.pointerType === "touch";
      const onText = overText(doc, e.clientX, e.clientY);
      if (touch && onText) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, touch, onText, armed: false, active: false, timer: window.setTimeout(arm, HOLD_MS) };
    };
    const onPressMove = (e: PointerEvent) => {
      if (pen.current.id === e.pointerId) {
        const s = pen.current.strokes[pen.current.strokes.length - 1]!;
        const last = s[s.length - 1]!;
        const at = { x: e.clientX + win.scrollX, y: e.clientY + win.scrollY };
        if (Math.hypot(at.x - last.x, at.y - last.y) >= 2) {
          s.push(at);
          schedule();
        }
        return;
      }
      if (talk && !talk.fired && Math.hypot(e.clientX - talk.x, e.clientY - talk.y) >= SLOP) endTalk();
      if (!press || e.pointerId !== press.id) return;
      if (!press.active) {
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < SLOP) return;
        // Selecting words, or scrolling.
        if (!press.armed && (press.touch || press.onText)) return endPress();
        clearTimeout(press.timer);
        press.active = true;
        if (!press.armed) arm();
        hoverTarget.current = null;
      }
      win.getSelection()?.removeAllRanges();
      band.current = { left: Math.min(press.x, e.clientX), top: Math.min(press.y, e.clientY), right: Math.max(press.x, e.clientX), bottom: Math.max(press.y, e.clientY) };
      schedule();
    };
    // A held finger draws instead of scrolling or opening the page's menu.
    const onTouchMove = (e: TouchEvent) => {
      if (press?.touch && (press.armed || press.active) && e.cancelable) e.preventDefault();
    };
    const onMenu = (e: Event) => {
      if (press?.armed && !ours(e)) e.preventDefault();
    };
    const onCancel = (e: PointerEvent) => {
      if (press && e.pointerId === press.id) endPress();
      if (pen.current.id === e.pointerId) {
        pen.current.id = null;
        pen.current.strokes.pop();
        schedule();
      }
    };
    const onMove = (e: PointerEvent) => {
      if (ours(e) || e.pointerType === "touch" || press?.active) return;
      const el = pick(doc.elementFromPoint(e.clientX, e.clientY) ?? e.target);
      if (el !== hoverTarget.current) {
        hoverTarget.current = el;
        schedule();
      }
    };
    const onLeave = () => {
      hoverTarget.current = null;
      schedule();
    };
    // A mouse press keeps its default so a drag can select words;
    // the site still never hears it, and the click below never lands.
    const block = (e: Event) => {
      if (ours(e)) return;
      const press = (e.type === "pointerdown" || e.type === "mousedown") && (e as PointerEvent).button === 0 && (e as PointerEvent).pointerType !== "touch";
      if (!press) e.preventDefault();
      e.stopPropagation();
    };
    // The click that ends a selecting drag (when there is one) is swallowed.
    let selectedAt = 0;
    const onUp = (e: PointerEvent) => {
      if (liftTalk(e.timeStamp)) return;
      if (pen.current.id === e.pointerId) {
        pen.current.id = null;
        // The click this press makes pins nothing.
        selectedAt = e.timeStamp;
        if (!altHeld()) finishPen();
        return;
      }
      if (press && e.pointerId === press.id) {
        const drawn = press.active ? band.current : null;
        endPress();
        if (drawn) {
          // Too small to be an area: the click below pins the element.
          if (drawn.right - drawn.left >= MIN_AREA && drawn.bottom - drawn.top >= MIN_AREA) {
            selectedAt = e.timeStamp;
            startAreaDraft(drawn);
          }
          return;
        }
      }
      if (ours(e) || e.pointerType === "touch" || e.button !== 0) return;
      // A drag that selected words comments on them, not on the element.
      const range = siteSelection();
      selectedAt = range && startQuoteDraft(range) ? e.timeStamp : 0;
    };
    const noDrag = (e: Event) => {
      if (!ours(e)) e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      if (ours(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (selectedAt && e.timeStamp - selectedAt < 500) {
        selectedAt = 0;
        return;
      }
      const el = pick(doc.elementFromPoint(e.clientX, e.clientY) ?? e.target);
      if (!el) return;
      hoverTarget.current = el;
      startDraft(el, e.clientX, e.clientY);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && press) {
        e.preventDefault();
        e.stopPropagation();
        return endPress();
      }
      if (e.key === "Escape" && pen.current.strokes.length) {
        e.preventDefault();
        e.stopPropagation();
        pen.current = { strokes: [], id: null };
        return schedule();
      }
      if (ours(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const focused = activeInside();
      if (focused && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName)) return;
      if (store.get().draft?.open || store.get().modal) return;
      const cur = hoverTarget.current;
      let next: Element | null = null;
      if (e.key === "ArrowUp") next = cur ? pick(cur.parentElement) : null;
      else if (e.key === "ArrowDown") next = cur ? cur.firstElementChild : (doc.querySelector("main h1, h1, main, body > *") as Element | null);
      else if (e.key === "ArrowLeft") next = cur?.previousElementSibling ?? null;
      else if (e.key === "ArrowRight") next = cur?.nextElementSibling ?? null;
      else if (e.key === "Enter" && cur) {
        e.preventDefault();
        e.stopPropagation();
        const r = cur.getBoundingClientRect();
        startDraft(cur, r.left + r.width / 2, r.top + r.height / 2);
        return;
      } else return;
      if (!cur && e.key !== "ArrowDown") next = doc.querySelector("main h1, h1, main, body > *");
      e.preventDefault();
      e.stopPropagation();
      if (next && pick(next)) {
        hoverTarget.current = next;
        revealElement(next, { bottomInset: getBottomInset(), smooth: false });
        announce(describeElement(next));
        schedule();
      }
    };
    // Links and images drag as text while commenting, so a drag across one selects.
    const noDragStyle = doc.createElement("style");
    noDragStyle.textContent = "a,img{-webkit-user-drag:none;-webkit-touch-callout:none}";
    (doc.head ?? doc.documentElement).appendChild(noDragStyle);
    const opts = { capture: true } as const;
    doc.addEventListener("pointermove", onMove, opts);
    doc.addEventListener("pointerdown", onDown, opts);
    doc.addEventListener("pointermove", onPressMove, opts);
    doc.addEventListener("pointercancel", onCancel, opts);
    doc.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    doc.addEventListener("contextmenu", onMenu, opts);
    doc.addEventListener("pointerleave", onLeave, opts);
    doc.documentElement.addEventListener("pointerleave", onLeave);
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"]) doc.addEventListener(type, block, opts);
    doc.addEventListener("click", onClick, opts);
    doc.addEventListener("pointerup", onUp, opts);
    doc.addEventListener("dragstart", noDrag, opts);
    win.addEventListener("keydown", onKey, opts);
    if (win !== window) window.addEventListener("keydown", onKey, opts);
    return () => {
      endPress();
      endTalk();
      stopAltDone();
      stopAlt();
      setCursor({ mode: null });
      pen.current = { strokes: [], id: null };
      noDragStyle.remove();
      doc.removeEventListener("pointermove", onMove, opts);
      doc.removeEventListener("pointerdown", onDown, opts);
      doc.removeEventListener("pointermove", onPressMove, opts);
      doc.removeEventListener("pointercancel", onCancel, opts);
      doc.removeEventListener("touchmove", onTouchMove, { capture: true });
      doc.removeEventListener("contextmenu", onMenu, opts);
      doc.removeEventListener("pointerleave", onLeave, opts);
      doc.documentElement.removeEventListener("pointerleave", onLeave);
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"]) doc.removeEventListener(type, block, opts);
      doc.removeEventListener("click", onClick, opts);
      doc.removeEventListener("pointerup", onUp, opts);
      doc.removeEventListener("dragstart", noDrag, opts);
      win.removeEventListener("keydown", onKey, opts);
      if (win !== window) window.removeEventListener("keydown", onKey, opts);
    };
  }, [mode, schedule, ctxVersion]);

  const authorOf = (t: Thread) => t.comments[0]?.author ?? "";

  // ---------------------------------------------------------- moving the draft's pin
  const pinDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pinDrag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: null };
  };
  const pinMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = pinDrag.current;
    if (!g || e.pointerId !== g.id) return;
    if (!g.at && Math.hypot(e.clientX - g.x, e.clientY - g.y) < SLOP) return;
    const off = page().offset();
    g.at = { x: (e.clientX - off.x) / off.scale, y: (e.clientY - off.y) / off.scale };
    e.currentTarget.classList.add("is-dragging");
    hoverTarget.current = hitAt(page().doc, g.at.x, g.at.y);
    schedule();
  };
  const pinUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = pinDrag.current;
    if (!g || e.pointerId !== g.id) return;
    pinDrag.current = null;
    e.currentTarget.classList.remove("is-dragging");
    if (!g.at) return;
    // The click that follows a drop doesn't also toggle the draft.
    dropped.current = e.timeStamp;
    if (e.type === "pointerup") moveDraft(g.at.x, g.at.y);
    hoverTarget.current = null;
    schedule();
  };

  return (
    <div className="pagelayer">
      <div ref={hoverRef} className="hover" style={{ display: "none" }} aria-hidden="true" />
      {shown.map((t) => {
        const author = authorOf(t);
        const read = !isUnread(t, me, opened);
        const resolved = !!t.resolved;
        return (
          <button
            key={t.id}
            ref={(el) => {
              if (el) pinEls.current.set(t.id, el);
              else pinEls.current.delete(t.id);
            }}
            type="button"
            className={`pin${selected === t.id ? " is-selected" : ""}${resolved ? " is-resolved" : read ? " is-read" : ""}`}
            style={{ ...relVars(t.scope, store.get().session?.releases), display: "none" }}
            aria-label={`Comment #${t.number} by ${displayName(author)}${resolved ? ", resolved" : read ? "" : ", unread"}`}
            onClick={() => openThread(t.id)}
          >
            <span className="pin__body">{resolved ? <Check size={12} /> : t.number}</span>
          </button>
        );
      })}
      {hasDraft && !suggesting && (
        <button
          ref={draftPinRef}
          type="button"
          className="pin is-draft"
          style={{ display: "none" }}
          aria-label="Your comment draft. Drag to move it."
          onPointerDown={pinDown}
          onPointerMove={pinMove}
          onPointerUp={pinUp}
          onPointerCancel={pinUp}
          onClick={(e) => {
            if (e.timeStamp - dropped.current > 500) updateDraft({ open: true });
          }}
        >
          <span className="pin__body">+</span>
        </button>
      )}
      <div ref={draftAreaRef} className="area is-draft" style={{ display: "none" }} aria-hidden="true" />
      <div ref={threadAreaRef} className="area" style={{ display: "none" }} aria-hidden="true" />
      <div ref={bandRef} className="area is-band" style={{ display: "none" }} aria-hidden="true" />
      <svg ref={inkRef} className="ink" style={{ display: "none" }} aria-hidden="true" />
    </div>
  );
}

/** Its own store reads draw it; the app drawing again (a dock dragged wider) doesn't. */
export const PageLayer = memo(PageLayerView);
