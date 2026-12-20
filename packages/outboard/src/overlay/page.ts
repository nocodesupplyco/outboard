// The page the overlay works on. Usually the document it was loaded into;
// in split mode, the same site in a same-origin iframe beside the sidebar
// (see README › Split mode). Everything that reads or measures the site —
// hit-testing, anchors, pins, screenshots — goes through `page()`, and
// everything that draws over it adds `page().offset()`.

import type { ThreadMeta } from "../server/types.js";
import { browserLine } from "./format.js";
import { normalizePath } from "./list.js";
import { pageProblems } from "./problems.js";

export interface PageCtx {
  win: Window;
  doc: Document;
  /** Where the page's viewport sits in the top window, and how much it is shrunk there (a desktop previewed on a phone; else 1): a point (x, y) on the page is at (x·scale + x0, y·scale + y0). */
  offset(): { x: number; y: number; scale: number };
  /** The page's own viewport size. */
  size(): { width: number; height: number };
  framed: boolean;
  /** The part of the page on screen, in its own pixels, when that isn't its viewport: a full-length page on the canvas. Comments record it as their viewport and scroll, and their screenshot is of it. */
  view?(): { x: number; y: number; width: number; height: number };
  /** Bring an element into view where scrolling the page can't: the canvas moves its camera instead. */
  reveal?(el: Element): void;
}

const topCtx: PageCtx = {
  win: window,
  doc: document,
  offset: () => ({ x: 0, y: 0, scale: 1 }),
  size: () => ({ width: window.innerWidth, height: window.innerHeight }),
  framed: false,
};

let current: PageCtx = topCtx;
const listeners = new Set<() => void>();

export function page(): PageCtx {
  return current;
}

export function onPageChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setFramePage(frame: HTMLIFrameElement | null, opts: Pick<PageCtx, "view" | "reveal"> = {}): void {
  if (frame && frame.contentWindow && frame.contentDocument) {
    const win = frame.contentWindow;
    current = {
      win,
      doc: frame.contentDocument,
      offset: () => {
        const r = frame.getBoundingClientRect();
        const scale = frame.offsetWidth > 0 ? r.width / frame.offsetWidth : 1;
        return { x: r.left, y: r.top, scale: Math.abs(scale - 1) < 0.001 ? 1 : scale };
      },
      size: () => ({ width: win.innerWidth, height: win.innerHeight }),
      framed: true,
      ...opts,
    };
  } else current = topCtx;
  for (const fn of listeners) fn();
}

/** A box on the page, where it shows in the top window. */
export function onTop(r: { left: number; top: number; width: number; height: number }, off: { x: number; y: number; scale: number } = current.offset()): DOMRect {
  return new DOMRect(off.x + r.left * off.scale, off.y + r.top * off.scale, r.width * off.scale, r.height * off.scale);
}

export function topPage(): PageCtx {
  return topCtx;
}

/** The page's path as threads record it. */
export function pagePath(ctx: PageCtx = current): string {
  try {
    return ctx.win.location.pathname || "/";
  } catch {
    return "/";
  }
}

export function samePage(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

/** Outboard's own path, so page problems leave its requests and scripts out. */
let problemsBase = "/outboard";
export function setProblemsBase(base: string): void {
  problemsBase = base;
}

/** What Outboard calls this page: its `outboard:label` meta tag when it has one, else its title. */
export function pageName(doc: Document = current.doc): string {
  return doc.querySelector<HTMLMetaElement>('meta[name="outboard:label"]')?.content.replace(/\s+/g, " ").trim().slice(0, 200) || doc.title.trim();
}

export function pageMeta(ctx: PageCtx = current): { page: { path: string; title?: string }; meta: ThreadMeta } {
  const w = ctx.win;
  const title = pageName(ctx.doc);
  let colorScheme: "light" | "dark" = "light";
  try {
    if (w.matchMedia("(prefers-color-scheme: dark)").matches) colorScheme = "dark";
  } catch {
    /* keep light */
  }
  const v = ctx.view?.();
  const problems = pageProblems(w, problemsBase);
  return {
    page: { path: pagePath(ctx), ...(title ? { title } : {}) },
    meta: {
      url: w.location.href.split("#")[0]!,
      viewport: { width: Math.round(v?.width ?? w.innerWidth), height: Math.round(v?.height ?? w.innerHeight), dpr: Math.round((w.devicePixelRatio || 1) * 100) / 100 },
      scroll: { x: Math.round(v?.x ?? w.scrollX), y: Math.round(v?.y ?? w.scrollY) },
      browser: browserLine(navigator.userAgent),
      colorScheme,
      ...(problems ? { problems } : {}),
    },
  };
}

/** Scroll the page only as far as it takes to show `el` inside the visible
 *  band (above a bottom sheet, below nothing), with a margin. */
export function revealElement(el: Element, opts: { bottomInset?: number; smooth?: boolean } = {}): void {
  const ctx = current;
  if (ctx.reveal) return ctx.reveal(el);
  const r = el.getBoundingClientRect();
  const margin = 48;
  // Keep clear of the pill along the bottom edge as well as any sheet.
  const height = ctx.size().height - Math.max(opts.bottomInset ?? 0, 72);
  let dy = 0;
  if (r.top < margin) dy = r.top - margin;
  else if (r.bottom > height - margin) dy = Math.min(r.top - margin, r.bottom - (height - margin));
  if (Math.abs(dy) < 1) return;
  const reduce = ctx.win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  ctx.win.scrollBy({ top: dy, behavior: opts.smooth === false || reduce ? "auto" : "smooth" });
}

/** How much of the page's bottom a sheet covers (compact layouts), so reveals land above it. */
let bottomInset = 0;
export function setBottomInset(px: number): void {
  bottomInset = px;
}
export function getBottomInset(): number {
  return bottomInset;
}

/** Ask everything drawn over the page to measure again (pins moved, a frame scrolled). */
export function requestReposition(): void {
  window.dispatchEvent(new Event("outboard-reposition"));
}

// The mode cursors ride in this module's chunk: every view that
// sets one already loads this, so they cost no request of their own.
export { setCursor } from "./cursors.js";
