// The overlay's side of screenshots: load the rasteriser chunk on demand
// (a separate script from Outboard's own origin), then capture the page's
// viewport as WebP. Never blocks posting: any failure or a slow capture
// resolves to null and the comment goes without a picture.

import type { CaptureOptions, Mark } from "./capture-entry.js";
import { host } from "./layers.js";
import type { PageCtx } from "./page.js";

type CaptureFn = (doc: Document, opts: CaptureOptions) => Promise<string>;

let loading: Promise<CaptureFn | null> | null = null;

export function preloadCapture(base: string): Promise<CaptureFn | null> {
  loading ??= new Promise((resolve) => {
    const w = window as unknown as { __outboardCapture?: CaptureFn };
    if (w.__outboardCapture) return resolve(w.__outboardCapture);
    const s = document.createElement("script");
    s.src = `${base}/capture.js`;
    s.async = true;
    s.onload = () => resolve(w.__outboardCapture ?? null);
    s.onerror = () => {
      loading = null;
      resolve(null);
    };
    (document.head || document.documentElement).appendChild(s);
  });
  return loading;
}

function excluded(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  // The overlay never appears in its own screenshots; neither does Astro's dev toolbar.
  return el === host() || el.tagName === "OUTBOARD-APP" || el.tagName === "ASTRO-DEV-TOOLBAR" || el.hasAttribute("data-outboard-frame");
}

/** Once the browser has painted what the click opened: the capture's work on the page never holds back the composer. */
function afterPaint(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
}

/** Where a comment's pin points, in the page's viewport pixels, and the area it marks. */
export type Spot = Pick<Mark, "x" | "y" | "area" | "ink" | "pen">;

/** The draft pin's look, read off the overlay once it has painted: its size in the page's pixels and its colours. */
function pinLook(ctx: PageCtx): Pick<Mark, "size" | "fill" | "ring"> {
  const body = host()?.shadowRoot?.querySelector<HTMLElement>(".pin.is-draft .pin__body");
  const scale = ctx.offset().scale || 1;
  if (!body) return { size: 22 / scale, fill: "#1d1c1a", ring: "#fdfdfb" };
  const cs = getComputedStyle(body);
  const ring = /rgba?\([^)]*\)|#[0-9a-f]{3,8}/i.exec(cs.boxShadow)?.[0] ?? "#fdfdfb";
  return { size: body.getBoundingClientRect().width / scale || 22, fill: cs.backgroundColor, ring };
}

/** The page as the person sees it now, with the comment's pin drawn on its spot (always in the picture). */
export async function captureViewport(base: string, ctx: PageCtx, spot?: Spot, timeoutMs = 10_000): Promise<string | null> {
  try {
    // Read now, at the click: a phone scrolls the page as the composer's field takes focus.
    const area = ctx.view?.();
    const scroll = { x: ctx.win.scrollX, y: ctx.win.scrollY };
    const [fn] = await Promise.all([preloadCapture(base), afterPaint()]);
    if (!fn) return null;
    const mark = spot ? { ...spot, ...pinLook(ctx) } : undefined;
    const shot = fn(ctx.doc, { maxWidth: 1600, quality: 0.8, exclude: excluded, scroll, ...(area ? { area } : {}), ...(mark ? { mark } : {}) });
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), timeoutMs));
    const url = await Promise.race([shot, timeout]);
    return typeof url === "string" && /^data:image\/(webp|png);base64,/.test(url) ? url : null;
  } catch {
    return null;
  }
}

/** A picture of a document's viewport at most `maxWidth` wide, for the canvas's tiles; null when it can't be had. */
export async function captureDoc(base: string, doc: Document, maxWidth: number, timeoutMs = 10_000): Promise<string | null> {
  try {
    const fn = await preloadCapture(base);
    if (!fn) return null;
    const shot = fn(doc, { maxWidth, quality: 0.72, exclude: excluded });
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), timeoutMs));
    const url = await Promise.race([shot, timeout]);
    return typeof url === "string" && /^data:image\/(webp|png);base64,/.test(url) ? url : null;
  } catch {
    return null;
  }
}
