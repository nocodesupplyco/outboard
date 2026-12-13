// The canvas: every page a desktop at its full length, side
// by side in one row aligned at the top, ending in the add slot on a
// release; a camera that shows the row's tops; and a live-frame budget that
// keeps the active page, then readable pages nearest the middle, then a few
// pages still to load this visit — never more than its cap.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { chooseLive, clampZoom, CANVAS_MAX_ZOOM, CANVAS_MAX_ZOOM_PHONE, CANVAS_MIN_ZOOM, fitBox, fitWidth, GAP, holdLive, holdOnPhone, layoutCanvas, LEGIBLE, LEGIBLE_PHONE, onScreen, showing, tileId, TILE_WIDTH, VIEWPORT, visiblePart } from "../src/overlay/canvas-layout.js";
import { freezeValue } from "../src/overlay/fullpage.js";

const pages = Array.from({ length: 8 }, (_, i) => ({ path: i ? `/p${i}` : "/", title: `Page ${i}` }));
const tall = (path: string) => (path === "/" ? 5200 : path === "/p2" ? 3000 : undefined);

describe("laying out the canvas", () => {
  it("puts each page side by side at its own length, tops aligned, a window tall until measured", () => {
    const { tiles, slot, bounds } = layoutCanvas(pages, tall);
    expect(tiles).toHaveLength(8);
    expect(slot).toBeNull();
    expect(tiles.every((t) => t.y === 0 && t.width === TILE_WIDTH)).toBe(true);
    expect(tiles.map((t) => t.x)).toEqual(pages.map((_, i) => i * (TILE_WIDTH + GAP)));
    expect(tiles[0]!.height).toBe(5200);
    expect(tiles[1]!.height).toBe(VIEWPORT);
    expect(tiles[2]!.height).toBe(3000);
    expect(bounds).toEqual({ x: 0, y: 0, width: 8 * TILE_WIDTH + 7 * GAP, height: 5200 });
    expect(layoutCanvas([])).toEqual({ tiles: [], slot: null, bounds: { x: 0, y: 0, width: 0, height: 0 } });
  });

  it("ends a release's row in the slot for adding a page", () => {
    const { tiles, slot, bounds } = layoutCanvas(pages.slice(0, 2), undefined, true);
    expect(slot).toMatchObject({ x: 2 * (TILE_WIDTH + GAP), y: 0, height: VIEWPORT });
    expect(bounds.width).toBe(slot!.x + slot!.width);
    expect(tiles[1]!.x + TILE_WIDTH).toBeLessThan(slot!.x);
    // An empty release is just the slot.
    expect(layoutCanvas([], undefined, true).slot).toMatchObject({ x: 0 });
  });
});

describe("the camera", () => {
  it("fits a box in a view with a margin, never past 100%", () => {
    const c = fitBox({ x: 0, y: 0, width: 4000, height: 2000 }, { width: 1000, height: 800 }, 50);
    expect(c.z).toBeCloseTo(900 / 4000);
    expect(fitBox({ x: 10, y: 10, width: 100, height: 100 }, { width: 1000, height: 800 }).z).toBe(1);
    expect(clampZoom(0)).toBe(CANVAS_MIN_ZOOM);
    expect(clampZoom(99)).toBe(CANVAS_MAX_ZOOM);
    // A phone stops at 100%.
    expect(clampZoom(99, CANVAS_MAX_ZOOM_PHONE)).toBe(1);
  });

  it("shows the row's whole width with its top at the top, whatever its length", () => {
    const { bounds } = layoutCanvas(pages, tall);
    const c = fitWidth(bounds, { width: 1400, height: 900 }, 48);
    const r = onScreen(bounds, c);
    expect(r.left).toBeCloseTo(48);
    expect(r.left + r.width).toBeCloseTo(1352);
    expect(r.top).toBeCloseTo(48);
    expect(r.height).toBeCloseTo(5200 * c.z);
  });

  it("knows which part of a page is on screen, in the page's own pixels", () => {
    const t = { x: 0, y: 0, width: TILE_WIDTH, height: 5200 };
    expect(visiblePart(t, { z: 1, x: 0, y: -1000 }, { width: 1440, height: 900 })).toEqual({ x: 0, y: 1000, width: 1440, height: 900 });
    expect(visiblePart(t, { z: 0.5, x: 100, y: 50 }, { width: 1000, height: 800 })).toEqual({ x: 0, y: 0, width: 1440, height: 1500 });
    expect(visiblePart(t, { z: 1, x: 2000, y: 0 }, { width: 1440, height: 900 })).toBeNull();
  });
});

describe("which pages run live", () => {
  const { tiles } = layoutCanvas(pages, tall);
  const view = { width: 1400, height: 900 };
  const far = fitWidth(layoutCanvas(pages, tall).bounds, view);

  it("keeps to its cap, active first", () => {
    const live = chooseLive(tiles, far, view, { cap: 3, active: tileId("/p5"), fresh: () => false, previous: [] });
    expect(live).toHaveLength(3);
    expect(live[0]).toBe(tileId("/p5"));
  });

  it("runs readable pages nearest the middle, and loads at most a couple at a time otherwise", () => {
    const close = { z: 0.5, x: 700 - 720 * 0.5, y: 0 };
    expect(onScreen(tiles[0]!, close).width).toBeGreaterThanOrEqual(LEGIBLE);
    expect(chooseLive(tiles, close, view, { cap: 4, active: null, fresh: () => true, previous: [] })[0]).toBe(tileId("/"));
    // Everything loaded this visit and small on screen: nothing needs to run.
    expect(chooseLive(tiles, far, view, { cap: 4, active: null, fresh: () => true, previous: [] })).toEqual([]);
    // Pages still to load go two at a time, so the browser isn't swamped.
    expect(chooseLive(tiles, far, view, { cap: 4, active: null, fresh: () => false, previous: [] })).toHaveLength(2);
    expect(chooseLive(tiles, far, view, { cap: 4, warm: 1, active: null, fresh: () => false, previous: [] })).toHaveLength(1);
  });

  it("keeps pages already running close in, and lets them go from far out or off the canvas", () => {
    const previous = [tileId("/p1"), tileId("/gone")];
    // /p1 at 300px wide, half off the left edge: below readable, but close in.
    const close = { z: 300 / TILE_WIDTH, x: -(TILE_WIDTH + GAP) * (300 / TILE_WIDTH) + 0, y: 0 };
    expect(onScreen(tiles[1]!, close).width).toBeLessThan(LEGIBLE);
    expect(chooseLive(tiles, close, view, { cap: 4, active: null, fresh: () => true, previous })).toContain(tileId("/p1"));
    expect(chooseLive(tiles, far, view, { cap: 4, active: null, fresh: () => true, previous })).toEqual([]);
  });
});

describe("on a phone", () => {
  const { tiles } = layoutCanvas(pages, tall);
  const view = { width: 390, height: 664 };

  it("runs the page across the screen live: its first look fits one page, not the row", () => {
    const first = fitWidth({ ...layoutCanvas(pages, tall).bounds, width: TILE_WIDTH }, view, 16);
    const across = onScreen(tiles[0]!, first).width;
    expect(across).toBeLessThan(LEGIBLE);
    expect(across).toBeGreaterThanOrEqual(LEGIBLE_PHONE);
    expect(chooseLive(tiles, first, view, { cap: 2, warm: 1, legible: LEGIBLE_PHONE, active: null, fresh: () => true, previous: [] })).toEqual([tileId("/")]);
    expect(chooseLive(tiles, first, view, { cap: 2, warm: 1, active: null, fresh: () => true, previous: [] })).toEqual([]);
  });

  it("runs one page at a time: the one looked at, though another is the page worked in", () => {
    const first = fitWidth({ ...layoutCanvas(pages, tall).bounds, width: TILE_WIDTH }, view, 16);
    const live = (c: typeof first, active: string | null, previous: string[] = []) =>
      chooseLive(tiles, c, view, { cap: 1, warm: 1, legible: LEGIBLE_PHONE, active: holdOnPhone(tiles, c, view, active), fresh: () => false, previous });
    // The first page across the screen, and worked in: it alone, with the next page's edge on screen and still to be loaded.
    expect(live(first, tileId("/"))).toEqual([tileId("/")]);
    // Swiped most of the way to the second page: it takes the frame from the page worked in.
    const second = { ...first, x: first.x - (TILE_WIDTH + GAP) * first.z * 0.8 };
    expect(showing(tiles[0]!, second, view)).toBe(true);
    expect(holdOnPhone(tiles, second, view, tileId("/"))).toBeNull();
    expect(live(second, tileId("/"), [tileId("/")])).toEqual([tileId("/p1")]);
    // From far out nothing is readable: the page worked in keeps it while it shows.
    const far = fitWidth(layoutCanvas(pages, tall).bounds, view, 16);
    expect(holdOnPhone(tiles, far, view, tileId("/p1"))).toBe(tileId("/p1"));
    expect(live(far, tileId("/p1"))).toEqual([tileId("/p1")]);
  });

  it("from far out, loads one page at a time to measure it, and keeps it until it has loaded", () => {
    // Every page on screen, none readable, none loaded yet this visit, none worked in.
    const far = fitWidth(layoutCanvas(pages, tall).bounds, view, 16);
    const loaded = new Set<string>();
    // As the canvas asks on a phone: no new page to measure while one runs.
    const look = (previous: string[]) => chooseLive(tiles, far, view, { cap: 1, warm: previous.length ? 0 : 1, legible: LEGIBLE_PHONE, active: null, fresh: (id) => loaded.has(id), previous });
    let live = look([]);
    expect(live).toHaveLength(1);
    const first = live[0]!;
    // Looked at again and again while it loads, it stays: it was let go of and started again
    // on every look, a page load a frame, which a phone's tab did not survive.
    for (let i = 0; i < 5; i++) expect((live = look(live))).toEqual([first]);
    // Loaded: it is let go of, and the next look starts the next page.
    loaded.add(first);
    expect((live = look(live))).toEqual([]);
    live = look(live);
    expect(live).toHaveLength(1);
    expect(live[0]).not.toBe(first);
  });

  it("never scales the world: tiles are laid out at the size they show, only a live frame is scaled", () => {
    // A world scaled down from desktop size asks the browser for a backing store as big as every page
    // together, which took a phone's tab down. Kept out by reading the one place the world is drawn.
    const src = readFileSync(new URL("../src/overlay/canvas.tsx", import.meta.url), "utf8");
    const world = src.match(/className="canvas__world" style=\{\{ transform: `([^`]*)`/);
    expect(world?.[1]).toBeDefined();
    expect(world![1]).not.toMatch(/scale/);
    expect(src).toMatch(/left: t\.x \* cam\.z, top: t\.y \* cam\.z, width: t\.width \* cam\.z, height: t\.height \* cam\.z/);
  });
});

describe("a full-length page's viewport heights", () => {
  it("are written as a desktop window's pixels", () => {
    expect(freezeValue("100vh", 1440, 900)).toBe("900px");
    expect(freezeValue("calc(100svh - 80px)", 1440, 900)).toBe("calc(900px - 80px)");
    expect(freezeValue("50dvh 10vmin 10vmax", 1440, 900)).toBe("450px 90px 144px");
    expect(freezeValue(".5vh", 1440, 900)).toBe("4.5px");
    expect(freezeValue("10vw 2rem", 1440, 900)).toBe("10vw 2rem");
  });
});

describe("swiping on a phone", () => {
  const { tiles } = layoutCanvas(pages, tall);
  const view = { width: 390, height: 664 };
  const first = fitWidth({ ...layoutCanvas(pages, tall).bounds, width: TILE_WIDTH }, view, 16);
  // Halfway from the first page to the second: both partly on screen.
  const half = { ...first, x: first.x - ((TILE_WIDTH + GAP) * first.z) / 2 };

  it("keeps every running page still on screen while the camera moves, and starts none", () => {
    const running = [tileId("/p5"), tileId("/")];
    expect(showing(tiles[0]!, half, view)).toBe(true);
    expect(showing(tiles[1]!, half, view)).toBe(true);
    // The page worked in stays; the first page, half off screen, stays; the second isn't started.
    expect(holdLive(tiles, half, view, running, tileId("/p5"))).toEqual(running);
    // Once it has slid off, it goes.
    const past = { ...first, x: first.x - (TILE_WIDTH + GAP) * first.z * 1.5 };
    expect(holdLive(tiles, past, view, [tileId("/")], null)).toEqual([]);
  });
});
