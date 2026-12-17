// The pointer says which mode the page is in. Off, the site keeps
// its own cursors. Commenting, the pointer is a comment pin with a +, its
// square corner on the spot it marks; holding ⌥ turns it into a pen that
// draws on the page. Editing, a bigger arrow says the page is being worked
// on rather than used, and text that can change shows a bigger I-beam;
// holding ⌥ over a block that can move shows an open hand, and dragging it
// a closed one.
//
// Drawn here as SVG (the pin is Outboard's own; the arrow, I-beam, pencil and
// hands are Lucide's), handed to CSS as data URLs at twice their size in an
// image-set, so they stay sharp on a Retina screen; a browser without
// image-set for cursors takes the plain 1× one. One <style> in the site's
// document picks the cursor from an attribute on its root, and the overlay's
// own element is left out, so the dock and the composer keep theirs.

import { page } from "./page.js";

const INK = "#1d1c1a";
const PAPER = "#ffffff";
/** The red the pen draws with, on the page and in the comment's picture. */
export const PEN_RED = "#e0301e";

const SHADOW = `<defs><filter id="s" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1" stdDeviation="0.8" flood-opacity="0.35"/></filter></defs>`;
const ARROW = "M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z";
const BEAM = ["M17 22h-1a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4h1", "M7 22h1a4 4 0 0 0 4-4v-1", "M7 2h1a4 4 0 0 1 4 4v1", "M12 7v10"];
const PENCIL = "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z";
const HAND = ["M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2", "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2", "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8", "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"];
const HAND_PALM = "M6 9 L18 9 L18 8 L22 8 L22 14 A8 8 0 0 1 14 22 L12 22 C9 22 7.5 21 6 19.7 L4 17.5 L7 15 Z M6 6 a2 2 0 0 1 4 0 V10 H6Z M10 4 a2 2 0 0 1 4 0 V10 H10Z M14 6 a2 2 0 0 1 4 0 V10 H14Z";
const GRAB = ["M18 11.5V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1.4", "M14 10V8a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2", "M10 9.9V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v5", "M6 14a2 2 0 0 0-2-2a2 2 0 0 0-2 2", "M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8 2 2 0 1 1 4 0"];
const GRAB_PALM = "M2 14 a2 2 0 0 1 4 0 V9 a2 2 0 0 1 4 0 V8 a2 2 0 0 1 4 0 V9 a2 2 0 0 1 4 0 V11 a2 2 0 0 1 4 0 V14 A8 8 0 0 1 14 22 H10 A8 8 0 0 1 2 14Z";

/** The pin's outline, as `.pin__body` draws it: round but for its square bottom-left corner, the spot. */
function pinPath(x: number, y: number, s: number): string {
  const r = s / 2;
  const k = 3;
  return `M${x + r} ${y}h0a${r} ${r} 0 0 1 ${r} ${r}v0a${r} ${r} 0 0 1 -${r} ${r}H${x + k}a${k} ${k} 0 0 1 -${k} -${k}V${y + r}a${r} ${r} 0 0 1 ${r} -${r}z`;
}
const lines = (paths: string[], stroke: string, width: number) => paths.map((d) => `<path d="${d}" stroke="${stroke}" stroke-width="${width}"/>`).join("");
const hand = (paths: string[], palm: string) => `${SHADOW}<g filter="url(#s)" stroke-linecap="round" stroke-linejoin="round" fill="none">${lines(paths, PAPER, 5)}<path d="${palm}" fill="${PAPER}"/>${lines(paths, INK, 1.8)}</g>`;

interface Shape {
  /** Size in CSS pixels, and its viewBox. */
  size: number;
  box: number;
  /** The hot spot, in CSS pixels. */
  hot: [number, number];
  /** Where the viewBox starts when the drawing (its halo, its shadow) reaches past 0 0: a cursor's picture is cut at its edge, whatever `overflow` says. */
  from?: [number, number];
  body: string;
  /** What a browser that can't draw it shows. */
  fallback: string;
}

const SHAPES = {
  comment: {
    size: 28,
    box: 28,
    hot: [2, 26],
    body: `${SHADOW}<g filter="url(#s)"><path d="${pinPath(2, 4, 22)}" fill="${INK}" stroke="${PAPER}" stroke-width="2"/></g><path d="M9.8 15h6.4M13 11.8v6.4" stroke="${PAPER}" stroke-width="1.8" stroke-linecap="round"/>`,
    fallback: "crosshair",
  },
  pen: {
    size: 32,
    box: 29,
    from: [-2, -2],
    hot: [5.2, 25.7],
    body: `${SHADOW}<g filter="url(#s)" stroke-linecap="round" stroke-linejoin="round"><path d="${PENCIL}" fill="${PAPER}" stroke="${PAPER}" stroke-width="4"/><path d="${PENCIL}" fill="${PAPER}" stroke="${INK}" stroke-width="1.8"/><path d="m15 5 4 4" stroke="${INK}" stroke-width="1.8"/></g><path d="M2.7 21.3l.9-3 2.1 2.1z" fill="${PEN_RED}" stroke="${PEN_RED}" stroke-width="1.2" stroke-linejoin="round"/>`,
    fallback: "crosshair",
  },
  edit: {
    size: 32,
    box: 24,
    hot: [5, 5],
    body: `${SHADOW}<g filter="url(#s)"><path d="${ARROW}" fill="${INK}" stroke="${PAPER}" stroke-width="1.3" stroke-linejoin="round"/></g>`,
    fallback: "default",
  },
  beam: {
    size: 30,
    box: 24,
    hot: [15, 15],
    body: `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${lines(BEAM, PAPER, 4.5)}${lines(BEAM, INK, 2)}</g>`,
    fallback: "text",
  },
  // The hands fill Lucide's 24 box, so their halo and shadow need room round it: 29 units in 32px,
  // the largest cursor a browser draws near the window's edge.
  grab: { size: 32, box: 29, from: [-2.5, -1.5], hot: [16, 15], body: hand(HAND, HAND_PALM), fallback: "grab" },
  grabbing: { size: 32, box: 29, from: [-2.5, -1.5], hot: [16, 15], body: hand(GRAB, GRAB_PALM), fallback: "grabbing" },
} satisfies Record<string, Shape>;

export type CursorShape = keyof typeof SHAPES;

function dataUrl(s: Shape, scale: number): string {
  const px = s.size * scale;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="${(s as Shape).from?.join(" ") ?? "0 0"} ${s.box} ${s.box}">${s.body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** `cursor:` declarations for a shape, !important: a plain one, then the sharp one where image-set works. */
export function cursorDecl(name: CursorShape): string {
  const s: Shape = SHAPES[name];
  const [x, y] = s.hot.map((n) => Math.round(n));
  return `cursor:${dataUrl(s, 1)} ${x} ${y},${s.fallback}!important;cursor:-webkit-image-set(${dataUrl(s, 2)} 2x) ${x} ${y},${s.fallback}!important;cursor:image-set(${dataUrl(s, 2)} 2x) ${x} ${y},${s.fallback}!important`;
}

/** The selector for the site's elements while the page shows `kind`: never the overlay's own. */
export const cursorScope = (kind: CursorKind) => `html[data-outboard-cursor="${kind}"]`;

/** What the page's pointer is now. */
export type CursorKind = "comment" | "pen" | "area" | "edit" | "grab" | "grabbing";

const SHEET = [
  ...(["comment", "pen", "edit", "grab", "grabbing"] as const).map((k) => `${cursorScope(k)},${cursorScope(k)} *:not(outboard){${cursorDecl(k)}}`),
  `${cursorScope("area")},${cursorScope("area")} *:not(outboard){cursor:crosshair!important}`,
  // The overlay's element sits in the site's document: it and everything in it keep their own cursors.
  `outboard-app{cursor:auto!important}`,
].join("\n");

// ------------------------------------------------------------ the state

interface State {
  mode: "comment" | "edit" | null;
  /** ⌥ is down. */
  alt: boolean;
  /** Dragging out an area while commenting. */
  area: boolean;
  /** Editing: the pointer is over a block that can move. */
  movable: boolean;
  /** Editing: a block is being dragged. */
  grabbing: boolean;
}

const state: State = { mode: null, alt: false, area: false, movable: false, grabbing: false };
let shownOn: Document | null = null;
const altListeners = new Set<(alt: boolean) => void>();

function kindOf(s: State): CursorKind | null {
  if (s.mode === "comment") return s.area ? "area" : s.alt ? "pen" : "comment";
  if (s.mode === "edit") return s.grabbing ? "grabbing" : s.alt && s.movable ? "grab" : "edit";
  return null;
}

function apply(): void {
  const kind = kindOf(state);
  let doc: Document | null = null;
  try {
    doc = page().doc;
  } catch {
    doc = null;
  }
  if (shownOn && shownOn !== doc) shownOn.documentElement?.removeAttribute("data-outboard-cursor");
  shownOn = doc;
  if (!doc?.documentElement) return;
  if (!kind) return doc.documentElement.removeAttribute("data-outboard-cursor");
  if (!doc.getElementById("outboard-cursors")) {
    const st = doc.createElement("style");
    st.id = "outboard-cursors";
    st.textContent = SHEET;
    (doc.head ?? doc.documentElement).appendChild(st);
  }
  if (doc.documentElement.getAttribute("data-outboard-cursor") !== kind) doc.documentElement.setAttribute("data-outboard-cursor", kind);
}

/** Change what the pointer says; the rest stays. */
export function setCursor(next: Partial<State>): void {
  let changed = false;
  for (const k of Object.keys(next) as (keyof State)[]) {
    if (state[k] !== next[k]) {
      (state as unknown as Record<string, unknown>)[k] = next[k];
      changed = true;
    }
  }
  if (next.mode === null) Object.assign(state, { area: false, movable: false, grabbing: false });
  if (changed || next.mode !== undefined) apply();
}

/** Whether ⌥ is down now. */
export const altHeld = () => state.alt;

/** Told when ⌥ goes down or up; returns the way to stop. */
export function onAlt(fn: (alt: boolean) => void): () => void {
  altListeners.add(fn);
  return () => altListeners.delete(fn);
}

function setAlt(alt: boolean): void {
  if (state.alt === alt) return;
  setCursor({ alt });
  for (const fn of altListeners) fn(alt);
}

/** Follow ⌥ in the window and in the site's (a frame's) window while a mode is on; returns the way to stop. */
export function watchAlt(win: Window): () => void {
  const key = (e: KeyboardEvent) => {
    if (e.key === "Alt") setAlt(e.type === "keydown");
    else if (e.altKey !== state.alt) setAlt(e.altKey);
  };
  // A key let go while the window wasn't listening: the next move tells.
  const move = (e: PointerEvent) => {
    if (e.altKey !== state.alt && e.pointerType !== "touch") setAlt(e.altKey);
  };
  const blur = () => setAlt(false);
  const wins = win === window ? [window] : [window, win];
  for (const w of wins) {
    w.addEventListener("keydown", key, true);
    w.addEventListener("keyup", key, true);
    w.addEventListener("pointermove", move, { capture: true, passive: true });
    w.addEventListener("blur", blur);
  }
  return () => {
    for (const w of wins) {
      w.removeEventListener("keydown", key, true);
      w.removeEventListener("keyup", key, true);
      w.removeEventListener("pointermove", move, true);
      w.removeEventListener("blur", blur);
    }
    setAlt(false);
  };
}
