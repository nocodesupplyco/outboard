// The screenshot chunk: built on its own (dist/capture.js) and loaded only
// when someone starts commenting, so the overlay stays lean. modern-screenshot
// rasterises through the browser's own renderer (an SVG foreignObject), which
// a Playwright comparison on the bakery and Mast pages showed is the most
// faithful of the three candidates (README › Screenshots) — except that, with
// no real scroll inside the clone, fixed and sticky elements land where they
// would sit at scroll 0. So before cloning, every fixed or sticky element in
// the document is measured, and its clone is placed where the person saw it.

import { domToCanvas } from "modern-screenshot";

export interface CaptureOptions {
  /** Widest output in pixels. */
  maxWidth: number;
  quality: number;
  /** Nodes left out (the overlay's host, its frame). */
  exclude: (node: Node) => boolean;
  /** The part of the page to capture, in its own pixels, when it isn't the viewport: what shows of a full-length page on the canvas. */
  area?: { x: number; y: number; width: number; height: number };
  /** The window's scroll when the person clicked: a phone may scroll the page as the composer's field takes focus, before this runs. */
  scroll?: { x: number; y: number };
  /** The comment's pin (and its area), in the page's viewport pixels at that scroll: drawn into the picture, which always holds it. */
  mark?: Mark;
}

export interface Mark {
  /** Where the pin points: its square corner, bottom left. */
  x: number;
  y: number;
  /** The pin's width in page pixels, and its colours as the person saw them. */
  size: number;
  fill: string;
  ring: string;
  area?: { left: number; top: number; right: number; bottom: number };
  /** Marks drawn over the area, in the page's viewport pixels: drawn in place of its box. */
  ink?: { x: number; y: number }[][];
  /** Their colour. */
  pen?: string;
}

const MARK = "data-outboard-shot";
const MAX_CHARS = 2_600_000; // ≈ 2 MB decoded: the server's limit

async function capture(doc: Document, opts: CaptureOptions): Promise<string> {
  const win = doc.defaultView!;
  const scrollX = opts.scroll?.x ?? win.scrollX;
  const scrollY = opts.scroll?.y ?? win.scrollY;
  const sx = scrollX + (opts.area?.x ?? 0);
  let sy = scrollY + (opts.area?.y ?? 0);
  const width = opts.area?.width ?? (doc.documentElement.clientWidth || win.innerWidth);
  const height = opts.area?.height ?? win.innerHeight;
  // The pin always shows: a pin outside the window moves the window to it (the page's own length permitting).
  const mark = opts.mark;
  if (mark) {
    const top = mark.y + scrollY - mark.size;
    const bottom = mark.y + scrollY + mark.size / 2;
    if (top < sy || bottom > sy + height) {
      const max = Math.max(0, doc.documentElement.scrollHeight - height);
      sy = Math.min(max, Math.max(0, Math.round((top + bottom) / 2 - height / 2)));
    }
  }
  const fixes: Record<string, Record<string, string>> = {};
  const marked: Element[] = [];
  let n = 0;
  for (const el of Array.from(doc.body.querySelectorAll("*"))) {
    if (opts.exclude(el)) continue;
    const cs = win.getComputedStyle(el);
    if (cs.position !== "fixed" && cs.position !== "sticky") continue;
    if (cs.display === "none") continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const id = String(n++);
    if (cs.position === "fixed") {
      fixes[id] = { position: "fixed", top: `${r.top + sy}px`, left: `${r.left + sx}px`, right: "auto", bottom: "auto", width: `${r.width}px`, height: `${r.height}px`, margin: "0", transform: "none", translate: "none" };
    } else {
      const he = el as HTMLElement;
      const inline = he.style.position;
      he.style.position = "relative";
      const natural = el.getBoundingClientRect();
      he.style.position = inline;
      const dy = r.top - natural.top;
      const dx = r.left - natural.left;
      if (Math.abs(dy) < 0.5 && Math.abs(dx) < 0.5) continue;
      fixes[id] = { position: "relative", top: `${dy}px`, left: `${dx}px`, bottom: "auto", right: "auto" };
    }
    el.setAttribute(MARK, id);
    marked.push(el);
  }
  try {
    const dpr = win.devicePixelRatio || 1;
    let scale = Math.min(dpr, opts.maxWidth / width);
    for (let attempt = 0; attempt < 3; attempt++) {
      const canvas = await domToCanvas(doc.documentElement, {
        width,
        height,
        scale,
        timeout: 6000,
        style: { transform: `translate(${-sx}px, ${-sy}px)` },
        filter: (node) => !opts.exclude(node) && !(node.nodeType === 1 && (node as Element).tagName === "SCRIPT"),
        onCloneEachNode: (cloned) => {
          if (cloned.nodeType !== 1) return;
          const el = cloned as HTMLElement;
          const id = el.getAttribute?.(MARK);
          if (id === null || id === undefined) return;
          el.removeAttribute(MARK);
          const fix = fixes[id];
          if (fix) for (const [k, v] of Object.entries(fix)) el.style.setProperty(k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), v, "important");
        },
      });
      if (mark) drawMark(canvas, mark, scale, mark.x + scrollX - sx, mark.y + scrollY - sy);
      const url = canvas.toDataURL("image/webp", opts.quality);
      if (url.length <= MAX_CHARS) return url;
      scale *= 0.6;
    }
    throw new Error("The screenshot is too large.");
  } finally {
    for (const el of marked) el.removeAttribute(MARK);
  }
}

/** The pin as the person saw it, over the picture: its ring, its shadow, the
 *  square corner on the spot — and the area it marks, when it marks one. */
function drawMark(canvas: HTMLCanvasElement, mark: Mark, scale: number, x: number, y: number): void {
  const g = canvas.getContext("2d");
  if (!g) return;
  g.save();
  g.scale(scale, scale);
  if (mark.ink?.length) {
    const dx = x - mark.x;
    const dy = y - mark.y;
    g.lineCap = "round";
    g.lineJoin = "round";
    for (const [width, colour] of [[6, "rgba(255,255,255,0.85)"], [3, mark.pen ?? "#e0301e"]] as const) {
      g.lineWidth = width;
      g.strokeStyle = colour;
      for (const stroke of mark.ink) {
        g.beginPath();
        stroke.forEach((p, i) => (i ? g.lineTo(p.x + dx, p.y + dy) : g.moveTo(p.x + dx, p.y + dy)));
        g.stroke();
      }
    }
  } else if (mark.area) {
    const dx = x - mark.x;
    const dy = y - mark.y;
    const { left, top, right, bottom } = mark.area;
    g.fillStyle = mark.fill;
    g.globalAlpha = 0.1;
    g.fillRect(left + dx, top + dy, right - left, bottom - top);
    g.globalAlpha = 1;
    g.strokeStyle = mark.fill;
    g.lineWidth = 2;
    g.strokeRect(left + dx, top + dy, right - left, bottom - top);
  }
  const s = mark.size;
  const r = s / 2;
  const body = () => {
    g.beginPath();
    g.moveTo(x, y - r);
    g.arc(x + r, y - r, r, Math.PI, 0);
    g.arc(x + r, y - r, r, 0, Math.PI / 2);
    g.lineTo(x + 3, y);
    g.arcTo(x, y, x, y - 3, 3);
    g.closePath();
  };
  g.shadowColor = "rgba(0, 0, 0, 0.28)";
  g.shadowBlur = 8;
  g.shadowOffsetY = 2;
  body();
  g.fillStyle = mark.ring;
  g.lineWidth = 4;
  g.strokeStyle = mark.ring;
  g.stroke();
  g.shadowColor = "transparent";
  body();
  g.fillStyle = mark.fill;
  g.fill();
  g.restore();
}

(window as unknown as { __outboardCapture?: typeof capture }).__outboardCapture = capture;
