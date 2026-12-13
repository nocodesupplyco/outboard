// The canvas, apart from the DOM: where each page stands,
// which pages run live, and the camera. Every page is a desktop at its full
// length, side by side in one row, aligned at the top — the row ends in a
// slot for adding another page when the canvas shows a release.

import { DESKTOP, type Camera, type Size } from "./device.js";

export interface CanvasPage {
  path: string;
  title: string;
}

export interface Tile {
  id: string;
  path: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  tiles: Tile[];
  /** Where "Add a page" stands, after the last page; null when the canvas can't add one. */
  slot: Box | null;
  bounds: Box;
}

/** A page's width: a desktop's. Its height is its own, once measured; a desktop window's until then. */
export const TILE_WIDTH = DESKTOP.width;
export const VIEWPORT = DESKTOP.height;
/** Between pages (room for a page's name above it is above the row). */
export const GAP = 160;
/** The add slot is a third of a page wide. */
const SLOT_WIDTH = 480;

export function tileId(path: string): string {
  return `desktop:${path}`;
}

/** The row: each page at `heightOf` its path (a desktop window's height when not yet known), then the add slot when `slot`. */
export function layoutCanvas(pages: CanvasPage[], heightOf: (path: string) => number | undefined = () => undefined, slot = false): Layout {
  const tiles: Tile[] = [];
  let x = 0;
  let tallest = 0;
  for (const p of pages) {
    const height = Math.max(VIEWPORT, Math.round(heightOf(p.path) ?? VIEWPORT));
    tiles.push({ id: tileId(p.path), path: p.path, title: p.title, x, y: 0, width: TILE_WIDTH, height });
    x += TILE_WIDTH + GAP;
    tallest = Math.max(tallest, height);
  }
  const add = slot ? { x, y: 0, width: SLOT_WIDTH, height: VIEWPORT } : null;
  const width = add ? x + SLOT_WIDTH : Math.max(0, x - GAP);
  return { tiles, slot: add, bounds: { x: 0, y: 0, width, height: Math.max(tallest, add ? VIEWPORT : 0) } };
}

export const CANVAS_MIN_ZOOM = 0.02;
export const CANVAS_MAX_ZOOM = 2;
/**
 * A phone stops at 100%: a live page is drawn at the zoom's scale
 * times the screen's density, and at 200% on a 3× phone that is six device
 * pixels to each of the page's — more than a phone's tab is given.
 */
export const CANVAS_MAX_ZOOM_PHONE = 1;

export function clampZoom(z: number, max = CANVAS_MAX_ZOOM): number {
  return Math.min(max, Math.max(CANVAS_MIN_ZOOM, z));
}

/** The camera that shows a box whole in a view, with a margin, never closer than 100%. */
export function fitBox(box: Box, view: Size, margin = 48): Camera {
  const z = clampZoom(Math.min(1, (view.width - margin * 2) / Math.max(1, box.width), (view.height - margin * 2) / Math.max(1, box.height)));
  return { z, x: (view.width - box.width * z) / 2 - box.x * z, y: (view.height - box.height * z) / 2 - box.y * z };
}

/**
 * The camera that shows a box's whole width, its top at the top of the view
 * — how the canvas looks at a row of long pages: their tops, side by side.
 * Never closer than 100%; centred when even that leaves room.
 */
export function fitWidth(box: Box, view: Size, margin = 48): Camera {
  const z = clampZoom(Math.min(1, (view.width - margin * 2) / Math.max(1, box.width)));
  return { z, x: (view.width - box.width * z) / 2 - box.x * z, y: margin - box.y * z };
}

/** A box on screen, in the view's own pixels. */
export function onScreen(t: Box, c: Camera): { left: number; top: number; width: number; height: number } {
  return { left: t.x * c.z + c.x, top: t.y * c.z + c.y, width: t.width * c.z, height: t.height * c.z };
}

/** The part of a tile on screen, in its page's own pixels; null when none of it is. */
export function visiblePart(t: Box, c: Camera, view: Size): Box | null {
  const r = onScreen(t, c);
  const left = Math.max(0, -r.left / c.z);
  const top = Math.max(0, -r.top / c.z);
  const right = Math.min(t.width, (view.width - r.left) / c.z);
  const bottom = Math.min(t.height, (view.height - r.top) / c.z);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** As wide on screen as a page needs to be for it to be worth running rather than showing its picture. */
export const LEGIBLE = 360;
/** On a phone, a page across the screen's width runs live: there's no picture to show instead. */
export const LEGIBLE_PHONE = 280;

/**
 * Which pages run live: the active one; then those on screen large enough
 * to read, nearest the middle first; then — at most `warm` at once, so
 * loading never crowds what's being read — those on screen still to be
 * loaded this visit (for their length and a fresh picture), those already
 * loading first; at most `cap` in all. Pages already live stay live while there's room and they're on
 * screen at half a readable width or more, so panning back and forth close
 * in doesn't reload them — and from far out, nothing stays loaded for
 * nothing.
 */
export function chooseLive(tiles: Tile[], c: Camera, view: Size, opts: { cap: number; warm?: number; legible?: number; active: string | null; fresh: (id: string) => boolean; previous: string[] }): string[] {
  const legible = opts.legible ?? LEGIBLE;
  const cx = view.width / 2;
  const cy = view.height / 2;
  const seen = tiles
    .map((t) => ({ t, r: onScreen(t, c) }))
    .filter(({ r }) => r.left < view.width && r.left + r.width > 0 && r.top < view.height && r.top + r.height > 0)
    .map(({ t, r }) => ({ t, r, d: Math.hypot(r.left + r.width / 2 - cx, Math.max(r.top, Math.min(cy, r.top + r.height)) - cy) }))
    .sort((a, b) => a.d - b.d);
  const want: string[] = [];
  const add = (id: string) => {
    if (want.length < opts.cap && !want.includes(id)) want.push(id);
  };
  if (opts.active && tiles.some((t) => t.id === opts.active)) add(opts.active);
  for (const { t, r } of seen) if (r.width >= legible) add(t.id);
  // A page loading to be measured stays until it has been, and counts as one of those loading:
  // let go of part-way, it would only start again. (A phone asks for none while one runs, and
  // without this that page was dropped on the next look and started again on the one after,
  // without end: a new page load every frame, from far out, until the tab ran out of memory.)
  let warming = 0;
  const shown = new Set(seen.map(({ t }) => t.id));
  for (const id of opts.previous) {
    if (want.length >= opts.cap || want.includes(id) || !shown.has(id) || opts.fresh(id)) continue;
    add(id);
    warming++;
  }
  for (const { t } of seen) {
    if (warming >= (opts.warm ?? 2)) break;
    if (opts.fresh(t.id) || want.includes(t.id)) continue;
    add(t.id);
    warming++;
  }
  // Close in, a page panned past stays loaded for panning back; from far out its picture does.
  const near = new Set(seen.filter(({ r }) => r.width >= legible / 2).map(({ t }) => t.id));
  for (const id of opts.previous) if (near.has(id)) add(id);
  return want;
}

/**
 * On a phone one page runs at a time: a desktop page at its full length
 * loads every picture on it, and two of those beside the site itself is more
 * memory than a phone gives a tab — the browser closes it. So the page worked
 * in keeps the frame only while it is the one being looked at: on screen, and
 * no other readable page nearer the middle. Otherwise that page takes it,
 * and this one loads again on the way back.
 */
export function holdOnPhone(tiles: Tile[], c: Camera, view: Size, active: string | null, legible = LEGIBLE_PHONE): string | null {
  const t = active ? tiles.find((x) => x.id === active) : undefined;
  if (!t || !showing(t, c, view)) return null;
  const [nearest] = chooseLive(tiles, c, view, { cap: 1, warm: 0, legible, active: null, fresh: () => true, previous: [] });
  return !nearest || nearest === t.id ? t.id : null;
}

/**
 * Which pages stay live while the camera moves: every page already
 * running that is still on screen, and the page worked in. Nothing starts
 * loading mid-gesture, and nothing on screen is let go of either —
 * a page dropped as it slides away showed its blank stand-in under the
 * finger. Never more than were running, so a swipe can't add a frame; the
 * live set is chosen again once the camera rests.
 */
export function holdLive(tiles: Tile[], c: Camera, view: Size, previous: string[], active: string | null): string[] {
  const on = new Set(tiles.filter((t) => showing(t, c, view)).map((t) => t.id));
  return previous.filter((id) => on.has(id) || id === active);
}

/** Whether any of a tile shows in the view. */
export function showing(t: Box, c: Camera, view: Size): boolean {
  const r = onScreen(t, c);
  return r.left < view.width && r.left + r.width > 0 && r.top < view.height && r.top + r.height > 0;
}
