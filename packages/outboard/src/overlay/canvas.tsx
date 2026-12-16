// The canvas: a release's pages as desktops at their full
// length, side by side and aligned at the top, on a surface that pans and
// zooms like a design tool's — drag or scroll to move, pinch or hold
// Control (⌘) and scroll to zoom. A page is a tile: a picture of it until
// it is large enough on screen to read, then the page itself, live, in a
// same-origin frame as tall as the page. Click a tile to work in it —
// follow links, comment, edit — as on the site; the rest stay still behind
// it. Escape lets go of the tile, then closes the canvas. On a release the
// row ends in Add a page, and a page added by hand can be taken out again.
//
// Performance is the budget, not the layout: at most a handful of frames
// run at once, chosen by canvas-layout.ts › chooseLive — and on a touch
// device none at all. There the canvas is a board of the pages' pictures,
// and a tap opens the page: a desktop page drawn small is drawn in full by a
// phone's browser first, at three device pixels to each of its own, every
// layer of it, and it doesn't give that memory back when the page goes — one
// page ran, the second ended the tab.
// Everything is drawn at the size it shows: tiles are laid out in
// screen pixels at each zoom and the world is only ever moved, never scaled,
// so the browser never holds a picture of the whole row at desktop size —
// only a live page's frame is scaled, and a frame loading just to be
// measured is never painted.
// Every other tile is a picture, remembered in this browser between visits
// (canvas-cache.ts) with the page's length, so the row opens at once and at
// its real shape; each page loads once per visit, one or two at a time and
// only while the canvas is still, to measure it and take a fresh picture.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { activateTile, apiBase, closeCanvas, openFromCanvas, openThread, sharedShot, shareShot } from "./actions.js";
import { recall, remember, type Tone } from "./canvas-cache.js";
import { captureDoc } from "./capture.js";
import { CANVAS_MAX_ZOOM, CANVAS_MAX_ZOOM_TOUCH, chooseLive, clampZoom, firstLook, fitWidth, holdLive, layoutCanvas, LEGIBLE, onScreen, showing, TILE_WIDTH, VIEWPORT, visiblePart, type CanvasPage, type Tile } from "./canvas-layout.js";
import { pageTitle, useIndex } from "./content.js";
import type { Camera, Size } from "./device.js";
import { freezeViewport, measurePage } from "./fullpage.js";
import { prefersReducedMotion, useCoarse, useEscape } from "./layers.js";
import { normalizePath } from "./list.js";
import { samePage, setFramePage } from "./page.js";
import type { Stage } from "./device.js";
import { addToRelease, movePage, removeFromRelease, useReleasePages } from "./release-pages.js";
import { store, useApp } from "./store.js";
import { ArrowLeft, ArrowRight, Close, PageIcon, Plus, Search } from "./ui/icons.js";
import { Loading } from "./ui/primitives.js";

/** Pictures and lengths, by site, release and page: remembered between visits, refreshed once per visit. */
const pictures = new Map<string, string>();
const heights = new Map<string, number>();
/** Each page's own background and text colours, so its stand-in matches it: no white page flashing on a dark site. */
const tones = new Map<string, Tone>();
/** Pages loaded (measured, and pictured unless on a phone) this visit. */
const fresh = new Set<string>();
const recalled = new Set<string>();
/** Sites and releases whose remembered pictures are in: what is shared is asked for after, by how new these are. */
const recallDone = new Set<string>();
/** When each picture was taken, and the pages whose shared picture was asked for this visit. */
const ats = new Map<string, number>();
const asked = new Set<string>();
/** The picture of each page that other browsers already have. */
const sharedUrls = new Map<string, string>();
/** One picture at a time: each rasterises a whole page. */
let queue: Promise<unknown> = Promise.resolve();

/** Room the canvas keeps clear above (its bar and the pages' names). */
const TOP = 72;
/** The widest picture a tile keeps: a third of a desktop, sharp until the page goes live. */
const SHOT_WIDTH = 480;

export function Canvas({ stage, bottom }: { stage: Stage; bottom: number }) {
  const canvas = useApp((s) => s.canvas)!;
  const scope = useApp((s) => s.scope);
  const release = useApp((s) => s.session?.release ?? null);
  const canEdit = useApp((s) => !!s.session?.user?.can.edit);
  const coarse = useCoarse();
  const index = useIndex();
  const rel = useReleasePages();
  const view: Size = { width: stage.width, height: stage.height };
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  const key = (path: string) => `${location.origin}|${scope}|${normalizePath(path)}`;

  // What it shows: the release's pages as they stand (an added page shows at once), else the panel's.
  const pages: CanvasPage[] = useMemo(
    () => (canvas.release ? rel.pages.filter((p) => p.status !== "deleted").map((p) => ({ path: p.path, title: pageTitle(index, p.path) })) : canvas.pages),
    [canvas.release, canvas.pages, rel.pages, index],
  );
  const kept = useMemo(() => new Map(rel.pages.map((p) => [normalizePath(p.path), p])), [rel.pages]);
  const adding = canvas.release && canEdit && rel.on;
  const layout = useMemo(() => layoutCanvas(pages, (p) => heights.get(key(p)), adding), [pages, adding, version, scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const room = { width: view.width, height: view.height - TOP - bottom };
  const maxZ = coarse ? CANVAS_MAX_ZOOM_TOUCH : CANVAS_MAX_ZOOM;
  const fitAll = (): Camera => {
    // A phone starts on one page across its width — the one that was being looked at —
    // with the rest a swipe away; a wider screen shows the whole row.
    const first = (coarse && layout.tiles.length > 1 && firstLook(layout, canvas.here, samePage)) || layout.bounds;
    const margin = coarse ? 16 : 48;
    const c = fitWidth(first, room, margin);
    return { ...c, y: c.y + TOP - margin };
  };
  const [cam, setCamState] = useState<Camera>(fitAll);
  const camRef = useRef(cam);
  /** When the camera last moved: loading and pictures wait until it has been still a moment. */
  const moved = useRef(0);
  /**
   * Whether the camera is at rest: no finger down and no move for a moment.
   * While it moves no page starts loading — a frame loading a
   * document mid-pinch is what a phone's tab can't afford — and pages
   * already live stay; the live set catches up once it rests.
   */
  const [still, setStill] = useState(true);
  const stillRef = useRef(true);
  const rest = useRef(0);
  const settle = () => {
    clearTimeout(rest.current);
    rest.current = window.setTimeout(() => {
      if (points.current.size) return settle();
      stillRef.current = true;
      setStill(true);
    }, 200);
  };
  const setCam = (c: Camera) => {
    camRef.current = { ...c, z: clampZoom(c.z, maxZ) };
    moved.current = performance.now();
    if (stillRef.current) {
      stillRef.current = false;
      setStill(false);
    }
    settle();
    setCamState(camRef.current);
  };
  useEffect(() => () => clearTimeout(rest.current), []);
  const [live, setLive] = useState<string[]>([]);
  const legible = LEGIBLE;
  const [ready, setReady] = useState<string[]>([]);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const root = useRef<HTMLDivElement>(null);
  const glide = useRef(0);
  const [picking, setPicking] = useState(false);

  // Remembered pictures and lengths, for this release: the row at its shape before anything loads.
  useEffect(() => {
    const prefix = `${location.origin}|${scope}|`;
    if (recalled.has(prefix)) return;
    recalled.add(prefix);
    void recall(prefix).then((shots) => {
      let any = false;
      for (const [k, v] of shots) {
        if (!pictures.has(k) && v.url) pictures.set(k, v.url);
        if (!heights.has(k)) heights.set(k, v.height);
        if (!tones.has(k) && v.tone) tones.set(k, v.tone);
        if (!ats.has(k) && v.url) ats.set(k, v.at);
        if (v.shared && v.url && !sharedUrls.has(k)) sharedUrls.set(k, v.url);
        any = true;
      }
      recallDone.add(prefix);
      if (!any) bump();
      if (any) {
        bump();
        // The first look is at the row's tops: fit again now its lengths are known.
        if (performance.now() - moved.current > 1000 || moved.current === 0) requestAnimationFrame(() => setCam(fitAllRef.current()));
      }
    });
  }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pictures other browsers left (a desktop takes them; server/shots.ts): for a page
  // with none here, and on a touch device, which takes none, for every page, once a visit.
  useEffect(() => {
    if (!recallDone.has(`${location.origin}|${scope}|`)) return;
    for (const p of pages) {
      const k = key(p.path);
      if (asked.has(k) || fresh.has(k) || (!coarse && pictures.has(k))) continue;
      asked.add(k);
      void sharedShot(scope, normalizePath(p.path), ats.get(k) ?? 0).then((shot) => {
        if (!shot || fresh.has(k)) return;
        pictures.set(k, shot.url);
        heights.set(k, shot.height);
        if (shot.tone) tones.set(k, shot.tone);
        ats.set(k, shot.at);
        sharedUrls.set(k, shot.url);
        void remember(k, { ...shot, shared: true });
        bump();
        if (!handled.current) requestAnimationFrame(() => setCam(fitAllRef.current()));
      });
    }
  }, [pages, scope, version, coarse]); // eslint-disable-line react-hooks/exhaustive-deps
  const fitAllRef = useRef(fitAll);
  fitAllRef.current = fitAll;
  /** Whether the person has moved the camera: until they do, it keeps the row fitted as pages arrive. */
  const handled = useRef(false);
  const shape = `${layout.tiles.length}:${Math.round(layout.bounds.width)}`;
  useEffect(() => {
    if (!handled.current && layout.tiles.length) setCam(fitAll());
  }, [shape]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Ease the camera to `to` (at once under Reduce Motion). */
  const flyTo = (to: Camera) => {
    cancelAnimationFrame(glide.current);
    handled.current = true;
    if (prefersReducedMotion()) return setCam(to);
    const from = camRef.current;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 320);
      const e = 1 - Math.pow(1 - t, 3);
      // Zoom eases in scale space, so the move feels even from far out.
      const z = from.z * Math.pow(to.z / from.z, e);
      setCam({ z, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e });
      if (t < 1) glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  };
  /** A page's top, filling the width, below the bar. */
  const toTile = (t: Tile, y = 0): Camera => {
    const c = fitWidth({ ...t, y: t.y + y, height: VIEWPORT }, room, 32);
    return { ...c, y: c.y + TOP - 32 };
  };

  const resolve = (id: string): Tile | undefined => {
    const exact = layout.tiles.find((t) => t.id === id);
    if (exact) return exact;
    const path = id.slice(id.indexOf(":") + 1);
    return layout.tiles.find((t) => normalizePath(t.path) === normalizePath(path));
  };
  const active = canvas.active ? resolve(canvas.active) : undefined;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  // Asked to go to a tile (a page row, a comment): fly there and work in it.
  useEffect(() => {
    const f = canvas.focus;
    if (!f) return;
    const t = resolve(f.id);
    if (!t) return;
    if (canvas.active !== t.id) activateTile(t.id);
    // A comment flies to its element once the page is up (reveal, below).
    if (!f.thread) flyTo(toTile(t));
  }, [canvas.focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which tiles run live. At rest, those chooseLive picks; while the camera moves, those already
  // running that are still on screen: none starts, and none is let go of under the finger.
  // On a touch device none runs at all: the canvas is the pages' pictures (see the top of this file).
  useEffect(() => {
    if (coarse) return;
    const holding = active?.id ?? null;
    const chosen = chooseLive(layout.tiles, cam, view, { cap: 4, warm: 2, legible, active: holding, fresh: (id) => fresh.has(key(id.slice(id.indexOf(":") + 1))), previous: live });
    const next = still ? chosen : holdLive(layout.tiles, cam, view, live, holding);
    if (next.length !== live.length || next.some((id, i) => id !== live[i])) {
      setLive(next);
      setReady((r) => r.filter((id) => next.includes(id)));
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // A phone's canvas marks the page it opened on: where you were, among the rest.
  const marked = useRef(false);
  useEffect(() => {
    if (!coarse || marked.current || canvas.active || !canvas.here) return;
    const t = layout.tiles.find((x) => samePage(x.path, canvas.here!));
    if (!t) return;
    marked.current = true;
    activateTile(t.id);
  }, [layout.tiles.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The page Outboard works on is the active tile: pins, comments and Edit mode, with the camera standing in for scrolling. */
  const bindActive = (t: Tile, f: HTMLIFrameElement) => {
    setFramePage(f, {
      view: () => {
        const tile = layoutRef.current.tiles.find((x) => x.id === t.id) ?? t;
        const part = visiblePart(tile, camRef.current, { width: view.width, height: view.height - bottom });
        // At most two windows tall: a comment's screenshot stays a screenshot.
        return part ? { x: part.x, y: part.y, width: part.width, height: Math.min(part.height, VIEWPORT * 2) } : { x: 0, y: 0, width: TILE_WIDTH, height: VIEWPORT };
      },
      reveal: (el) => {
        const tile = layoutRef.current.tiles.find((x) => x.id === t.id) ?? t;
        const r = el.getBoundingClientRect();
        const c = camRef.current;
        const top = (tile.y + r.top) * c.z + c.y;
        const bottomEdge = (tile.y + r.bottom) * c.z + c.y;
        const onTile = onScreen(tile, c);
        const fits = onTile.width >= LEGIBLE_FOR_REVEAL;
        if (fits && top >= TOP && bottomEdge <= view.height - bottom - 24) return;
        // Close enough to read, the element a third of the way down.
        const z = fits ? c.z : toTile(tile).z;
        const x = fits ? c.x : toTile(tile).x;
        flyTo({ z, x, y: (view.height - bottom) / 3 - (tile.y + r.top) * z });
      },
    });
  };

  useEffect(() => {
    const f = active ? frames.current.get(active.id) : undefined;
    if (active && f && ready.includes(active.id)) bindActive(active, f);
    else setFramePage(null);
  }, [active?.id, ready.includes(active?.id ?? "")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setFramePage(null), []);

  // Everything drawn over the active page follows the camera.
  useLayoutEffect(() => {
    window.dispatchEvent(new Event("outboard-layout"));
  }, [cam]);

  // The pointer and wheel inside the active page move the camera too: the page itself never scrolls.
  const bridge = (f: HTMLIFrameElement) => {
    const win = f.contentWindow;
    const doc = f.contentDocument;
    if (!win || !doc) return;
    const toRoot = (x: number, y: number) => {
      const r = f.getBoundingClientRect();
      const rr = root.current!.getBoundingClientRect();
      const s = f.offsetWidth > 0 ? r.width / f.offsetWidth : 1;
      return { x: r.left - rr.left + x * s, y: r.top - rr.top + y * s };
    };
    win.addEventListener("wheel", (e) => {
      e.preventDefault();
      const p = toRoot(e.clientX, e.clientY);
      wheel(e.deltaX, e.deltaY, e.ctrlKey || e.metaKey, p.x, p.y);
    }, { passive: false });
    // The page never zooms itself: a pinch is the canvas's, wherever the fingers are.
    const style = doc.createElement("style");
    style.textContent = "html { touch-action: none !important; }";
    doc.head?.appendChild(style);
    const noGesture = (e: Event) => e.preventDefault();
    win.addEventListener("gesturestart", noGesture);
    win.addEventListener("gesturechange", noGesture);
    // A finger in the page is one more point of the canvas's gesture — with
    // one on the surface beside it, the two pinch together; a tap stays the page's.
    const mine = (t: Touch) => (t.target as Node | null)?.ownerDocument === doc || t.target === doc;
    const sync = (e: TouchEvent) => {
      for (const k of Array.from(points.current.keys())) if (k.startsWith("f")) points.current.delete(k);
      for (const t of Array.from(e.touches)) if (mine(t)) points.current.set(`f${t.identifier}`, toRoot(t.clientX, t.clientY));
    };
    win.addEventListener("touchstart", (e) => {
      cancelAnimationFrame(glide.current);
      handled.current = true;
      press.current = null;
      sync(e);
      begin();
    }, { passive: true });
    win.addEventListener("touchmove", (e) => {
      if (!gesture.current) return;
      e.preventDefault();
      sync(e);
      follow();
    }, { passive: false });
    const lift = (e: TouchEvent) => {
      sync(e);
      begin();
    };
    win.addEventListener("touchend", lift, { passive: true });
    win.addEventListener("touchcancel", lift, { passive: true });
  };

  const onLoad = (t: Tile, f: HTMLIFrameElement) => {
    const doc = f.contentDocument;
    if (!doc) return;
    const k = key(t.path);
    // A dev toolbar fixed to the frame's foot would sit at the foot of the whole page.
    const hide = doc.createElement("style");
    hide.textContent = "astro-dev-toolbar, nextjs-portal { display: none !important; }";
    doc.head?.appendChild(hide);
    // As tall as the page, its viewport heights kept a desktop window's (again later, for styles added late).
    const fit = () => {
      if (!f.isConnected || !f.contentDocument) return;
      freezeViewport(f.contentDocument, TILE_WIDTH, VIEWPORT);
      const h = measurePage(f, VIEWPORT);
      if (heights.get(k) !== h) {
        heights.set(k, h);
        bump();
      }
    };
    fit();
    void doc.fonts?.ready.then(fit);
    const tone = toneOf(doc);
    const was = tones.get(k);
    if (tone && (was?.bg !== tone.bg || was?.fg !== tone.fg)) {
      tones.set(k, tone);
      bump();
    }
    setTimeout(fit, 1500);
    bridge(f);
    setReady((r) => (r.includes(t.id) ? r : [...r, t.id]));
    const s = store.get().canvas;
    if (s?.active && resolve(s.active)?.id === t.id) {
      bindActive(t, f);
      const thread = s.focus?.id && resolve(s.focus.id)?.id === t.id ? s.focus.thread : undefined;
      if (thread) {
        store.set({ canvas: { ...s, focus: { id: s.focus!.id, nonce: s.focus!.nonce } } });
        openThread(thread);
      }
    }
    if (fresh.has(k)) return;
    // Its picture, taken one at a time while the canvas is still.
    queue = queue.then(async () => {
      if (!f.isConnected || fresh.has(k)) return;
      await Promise.race([doc.fonts?.ready, new Promise((r) => setTimeout(r, 1500))]);
      for (let i = 0; i < 100 && f.isConnected && performance.now() - moved.current < 600; i++) await new Promise((r) => setTimeout(r, 200));
      await new Promise((r) => (window.requestIdleCallback ? window.requestIdleCallback(() => r(null), { timeout: 1000 }) : setTimeout(r, 50)));
      if (!f.isConnected || fresh.has(k)) return;
      fit();
      const url = await captureDoc(apiBase(), doc, SHOT_WIDTH, 20_000);
      fresh.add(k);
      if (url) {
        const shot = { url, height: heights.get(k) ?? VIEWPORT, ...(tones.get(k) ? { tone: tones.get(k)! } : {}) };
        const had = sharedUrls.get(k) === url;
        pictures.set(k, url);
        ats.set(k, Date.now());
        void remember(k, { ...shot, at: Date.now(), ...(had ? { shared: true } : {}) });
        // Left for the browsers that take none, unless it is the one they have.
        if (!had)
          void shareShot({ scope, path: normalizePath(t.path), ...shot }).then((at) => {
            if (at === null || pictures.get(k) !== url) return;
            sharedUrls.set(k, url);
            void remember(k, { ...shot, at, shared: true });
          });
      }
      bump();
    });
  };

  // ------------------------------------------------------------ moving around
  const wheelRef = useRef<(dx: number, dy: number, zoom: boolean, px: number, py: number) => void>(() => undefined);
  const wheel = (dx: number, dy: number, zoom: boolean, px: number, py: number) => wheelRef.current(dx, dy, zoom, px, py);
  wheelRef.current = (dx, dy, zoom, px, py) => {
    cancelAnimationFrame(glide.current);
    handled.current = true;
    const c = camRef.current;
    if (zoom) {
      const z = clampZoom(c.z * Math.exp(-dy * 0.01));
      const k = z / c.z;
      setCam({ z, x: px - (px - c.x) * k, y: py - (py - c.y) * k });
    } else setCam({ ...c, x: c.x - dx, y: c.y - dy });
  };
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      wheel(e.deltaX, e.deltaY, e.ctrlKey || e.metaKey, e.clientX - r.left, e.clientY - r.top);
    };
    // Safari's own pinch: the canvas's zoom, not the page's.
    const noGesture = (e: Event) => e.preventDefault();
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", noGesture);
    el.addEventListener("gesturechange", noGesture);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", noGesture);
      el.removeEventListener("gesturechange", noGesture);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Every finger (or the mouse) on the canvas, on the surface (`p` + pointer
   * id) or in the active page (`f` + touch id), in the canvas's own pixels:
   * one gesture whichever document each finger landed in.
   */
  const points = useRef(new Map<string, { x: number; y: number }>());
  const gesture = useRef<{ d: number; mx: number; my: number; cam: Camera } | null>(null);
  const press = useRef<{ x: number; y: number; tile: string | null; slot: boolean; moved: boolean } | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = root.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const span = () => {
    const [a, b] = Array.from(points.current.values());
    if (!a) return null;
    return b ? { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 } : { d: 0, mx: a.x, my: a.y };
  };
  /** A finger came or went: the gesture starts again from here, so the camera never jumps. */
  const begin = () => {
    // A page that went mid-gesture took its fingers with it: no lift ever comes from it.
    if (!Array.from(frames.current.values()).some((f) => f.isConnected)) for (const k of Array.from(points.current.keys())) if (k.startsWith("f")) points.current.delete(k);
    const p = span();
    gesture.current = p ? { ...p, cam: camRef.current } : null;
    if (points.current.size > 1) press.current = null;
    if (!p) settle();
  };
  /** Fingers moved: one drags, two pinch about their middle and drag with it. */
  const follow = () => {
    const g = gesture.current;
    const p = span();
    if (!g || !p) return;
    const z = g.d > 0 && p.d > 0 ? clampZoom(g.cam.z * (p.d / g.d), maxZ) : g.cam.z;
    const k = z / g.cam.z;
    setCam({ z, x: g.mx - (g.mx - g.cam.x) * k + (p.mx - g.mx), y: g.my - (g.my - g.cam.y) * k + (p.my - g.my) });
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Controls drawn over the canvas handle their own presses.
    if ((e.target as HTMLElement).closest("button, input, [data-no-pan]")) return;
    cancelAnimationFrame(glide.current);
    handled.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    points.current.set(`p${e.pointerId}`, local(e));
    const target = e.target as HTMLElement;
    const tile = target.closest<HTMLElement>("[data-tile]")?.dataset.tile ?? null;
    press.current = points.current.size === 1 ? { ...local(e), tile, slot: !!target.closest("[data-slot]"), moved: false } : null;
    begin();
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const id = `p${e.pointerId}`;
    if (!points.current.has(id)) return;
    const at = local(e);
    points.current.set(id, at);
    const pr = press.current;
    if (pr && !pr.moved) {
      // A tap until it travels.
      if (Math.hypot(at.x - pr.x, at.y - pr.y) < 4) return;
      pr.moved = true;
    }
    follow();
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!points.current.delete(`p${e.pointerId}`)) return;
    begin();
    const pr = press.current;
    press.current = null;
    if (!pr || pr.moved || e.type === "pointercancel") return;
    if (pr.slot) return setPicking(true);
    // A tap: on a tile, work in it where it was tapped; on the surface, let go of it.
    if (!pr.tile) return activateTile(null);
    // On a touch device the tile is the page's picture: the tap opens the page.
    if (coarse) {
      const path = layout.tiles.find((x) => x.id === pr.tile)?.path;
      if (path) openFromCanvas(path);
      return;
    }
    activateTile(pr.tile);
    const t = layout.tiles.find((x) => x.id === pr.tile);
    if (t && onScreen(t, camRef.current).width < LEGIBLE_FOR_REVEAL) {
      // Too small to work in: fly in on the part tapped, at the page's width.
      const c = camRef.current;
      const y = Math.max(0, Math.min(t.height - VIEWPORT, (pr.y - c.y) / c.z - t.y - VIEWPORT / 3));
      flyTo(toTile(t, y));
    }
  };

  // ------------------------------------------------------------ drawing
  const percent = Math.round(cam.z * 100);
  // The surface's dots, 24 apart at 100%, every fourth one as it zooms out, so they never crowd.
  let dots = 24 * cam.z;
  while (dots < 14) dots *= 4;
  const all = fitAll();
  const atAll = Math.abs(all.z - cam.z) < 0.002 && Math.abs(all.x - cam.x) < 1 && Math.abs(all.y - cam.y) < 1;
  void version;
  const slot = layout.slot ? onScreen(layout.slot, cam) : null;
  const label = canvas.release && release ? release.name : canvas.label;

  const pickerWidth = Math.min(360, stage.width - 24);
  const toneFor = (t: Tile) => tones.get(key(t.path)) ?? siteTone;
  /** A page on its way and on screen: the one tapped, or one big enough to read, still loading. */
  const waiting = (t: Tile) => {
    const isActive = active?.id === t.id;
    const on = live.includes(t.id) ? !ready.includes(t.id) && (isActive || t.width * cam.z >= legible / 2) : !coarse && isActive;
    return on && showing(t, cam, view);
  };
  const siteTone = (() => {
    const prefix = `${location.origin}|${scope}|`;
    for (const [k, v] of tones) if (k.startsWith(prefix)) return v;
    return undefined;
  })();
  return (
    <>
      <div
        ref={root}
        className="canvas"
        style={{ ...stage, backgroundSize: `${dots}px ${dots}px`, backgroundPosition: `${cam.x}px ${cam.y}px` }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        role="application"
        aria-roledescription="canvas"
        aria-label={`${label}: ${pages.length} page${pages.length === 1 ? "" : "s"}`}
      >
        <div className="canvas__world" style={{ transform: `translate3d(${cam.x}px, ${cam.y}px, 0)`, "--cz": cam.z } as React.CSSProperties}>
          {layout.tiles.map((t) => {
            const isActive = active?.id === t.id;
            const isLive = live.includes(t.id);
            const shot = pictures.get(key(t.path));
            // A page not yet seen takes the colours of one that has been: a site's pages mostly share them.
            const tone = tones.get(key(t.path)) ?? siteTone;
            // Painted only when it's the page worked in or big enough on screen to be worth seeing.
            const seen = isActive || t.width * cam.z >= legible / 2;
            return (
              <div key={t.id} className={`tile${isActive ? " is-active" : ""}${waiting(t) ? " is-loading" : ""}`} style={{ left: t.x * cam.z, top: t.y * cam.z, width: t.width * cam.z, height: t.height * cam.z }}>
                {shot ? (
                  <img className="tile__shot" src={shot} alt="" draggable={false} decoding="async" />
                ) : (
                  <div className="tile__wait" aria-hidden="true" style={tone ? { background: tone.bg, color: tone.fg } : undefined}>
                    <span>{t.title}</span>
                  </div>
                )}
                {isLive && (
                  <iframe
                    ref={(f) => {
                      if (f) frames.current.set(t.id, f);
                      else frames.current.delete(t.id);
                    }}
                    className={`tile__frame${ready.includes(t.id) ? " is-ready" : ""}${seen ? "" : " is-unseen"}`}
                    style={{ width: t.width, height: t.height, transform: `scale(${cam.z})` }}
                    data-outboard-frame=""
                    src={t.path}
                    title={`${t.title}, desktop`}
                    tabIndex={isActive ? 0 : -1}
                    inert={!isActive}
                    onLoad={(e) => onLoad(t, e.currentTarget)}
                  />
                )}
                {/* On a touch device every tile takes the tap, the marked one too. */}
                {(coarse || !isActive) && <div className="tile__catch" data-tile={t.id} />}
              </div>
            );
          })}
          {layout.slot && (
            <div className="tile tile--slot" data-slot="" style={{ left: layout.slot.x * cam.z, top: layout.slot.y * cam.z, width: layout.slot.width * cam.z, height: layout.slot.height * cam.z }} aria-hidden="true" />
          )}
        </div>
        {layout.tiles.map((t) => {
          // A page on its way: the one tapped, or one big enough to read, loading — a spinner
          // in the middle of what shows of it, after a beat, so a quick load never flashes one.
          if (!waiting(t)) return null;
          const r = onScreen(t, cam);
          const left = Math.max(r.left, 0);
          const right = Math.min(r.left + r.width, view.width);
          const top = Math.max(r.top, TOP);
          const foot = Math.min(r.top + r.height, view.height - bottom);
          if (right - left < 48 || foot - top < 48) return null;
          return (
            <div key={`w-${t.id}`} className="tile__loading" style={{ left: (left + right) / 2, top: (top + foot) / 2, ...(toneFor(t) ? { color: toneFor(t)!.fg } : {}) }} role="status" aria-label={`Loading ${t.title}`}>
              <span className="spinner" aria-hidden="true" />
            </div>
          );
        })}
        {layout.tiles.map((t) => {
          const r = onScreen(t, cam);
          if (r.width < 64 || r.left > view.width || r.left + r.width < 0 || r.top > view.height || r.top < -40) return null;
          const info = kept.get(normalizePath(t.path));
          const pins = info?.comments ?? 0;
          const at = pages.findIndex((p) => normalizePath(p.path) === normalizePath(t.path));
  return (
            <div key={`l-${t.id}`} className={`tile__label${active?.id === t.id ? " is-active" : ""}`} style={{ left: r.left, top: r.top - 24, width: r.width }} data-tile={t.id}>
              <span className="tile__name">
                <span className="tile__title">{t.title}</span>
                {info?.status === "added" && <span className="tag mono nav__tag nav__tag--added">New</span>}
                {r.width > 220 && <span className="tile__path">{t.path}</span>}
                {pins > 0 && <span className="nav__pins mono">{pins}</span>}
              </span>
              {canvas.release && canEdit && r.width > 120 && (
                <span className="tile__acts">
                  {/* Arrange the release's pages: one place left or right, saved with the release. */}
                  {pages.length > 1 && (
                    <>
                      <button type="button" className="tile__remove" disabled={at === 0} aria-label={`Move ${t.title} left`} title="Move left" onClick={() => movePage(t.path, -1)}>
                        <ArrowLeft size={10} />
                      </button>
                      <button type="button" className="tile__remove" disabled={at === pages.length - 1} aria-label={`Move ${t.title} right`} title="Move right" onClick={() => movePage(t.path, 1)}>
                        <ArrowRight size={10} />
                      </button>
                    </>
                  )}
                  {info?.kept && !info.status && !info.comments && (
                    <button type="button" className="tile__remove" aria-label={`Take ${t.title} out of ${label}`} title={`Take out of ${label}`} onClick={() => removeFromRelease([t.path])}>
                      <Close size={10} />
                    </button>
                  )}
                </span>
              )}
            </div>
          );
        })}
        {slot && slot.width > 40 && slot.left < view.width && slot.left + slot.width > 0 && (
          <button type="button" className="canvas__add" data-slot="" style={{ left: slot.left, top: slot.top, width: slot.width, height: Math.min(slot.height, Math.max(48, view.height - slot.top - bottom - 24)) }} onClick={() => setPicking(true)}>
            <span className="canvas__add-in" style={{ fontSize: Math.max(12, Math.min(17, slot.width / 16)) }}>
              <Plus size={Math.max(12, Math.min(20, slot.width / 14))} />
              {slot.width > 110 && "Add a page"}
            </span>
          </button>
        )}
        {!pages.length && (
          <div className="canvas__empty" style={{ left: 0, right: 0, top: view.height / 3 }}>
            {rel.loading ? <Loading label="Reading the release…" /> : "No pages in this release yet."}
          </div>
        )}
      </div>
      <div className="stage__chrome">
        <div className="stage__bar canvas__bar" style={{ left: stage.left + stage.width / 2, top: stage.top + 12 }} role="toolbar" aria-label="Canvas">
          <span className="canvas__title">
            {label}
            <span className="canvas__count">{pages.length}</span>
          </span>
          {adding && (
            <button type="button" className="canvas__opt" data-add-page="" aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking((p) => !p)}>
              <Plus size={12} />
              Add page
            </button>
          )}
          <button type="button" className="stage__zoom" disabled={atAll} onClick={() => flyTo(all)} aria-label={`At ${percent}%. Show every page`}>
            {percent}%
          </button>
          <button type="button" className="canvas__close" aria-label="Close the canvas" onClick={closeCanvas}>
            <Close size={12} />
          </button>
        </div>
        {picking && adding && (
          <PagePicker
            // Centred under the bar, as the bar is on the stage.
            style={{ left: stage.left + (stage.width - pickerWidth) / 2, top: stage.top + 12 + 40, width: pickerWidth }}
            exclude={new Set(rel.pages.map((p) => normalizePath(p.path)))}
            onPick={(path) => {
              addToRelease([path]);
              // The camera goes to the slot it fills.
              const end = layoutRef.current.slot;
              if (end) {
                const c = camRef.current;
                const r = onScreen(end, c);
                if (r.left > view.width - 48 || r.left + r.width < 0) flyTo({ ...c, x: view.width / 2 - (end.x + TILE_WIDTH / 2) * c.z });
              }
            }}
            onClose={() => setPicking(false)}
          />
        )}
      </div>
    </>
  );
}

/** A page's own background and text colours, read off its body (or its root, when the body's is clear); null when it can't be read. */
function toneOf(doc: Document): Tone | null {
  try {
    const win = doc.defaultView;
    if (!win || !doc.body) return null;
    const clear = (c: string) => !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
    const body = win.getComputedStyle(doc.body);
    const root = win.getComputedStyle(doc.documentElement);
    const bg = !clear(body.backgroundColor) ? body.backgroundColor : !clear(root.backgroundColor) ? root.backgroundColor : "rgb(255, 255, 255)";
    // The text, faded towards the background: the page's name, quiet, where its first heading would be.
    return { bg, fg: `color-mix(in srgb, ${body.color} 45%, ${bg})` };
  } catch {
    return null;
  }
}

/** Wide enough on screen for a revealed element to be read where it is. */
const LEGIBLE_FOR_REVEAL = 600;

/** The site's pages not in the release, to add one: type to find it. Stays open to add several. */
function PagePicker({ style, exclude, onPick, onClose }: { style: React.CSSProperties; exclude: Set<string>; onPick: (path: string) => void; onClose: () => void }) {
  const index = useIndex();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEscape(true, onClose);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (ref.current && !e.composedPath().includes(ref.current) && !(e.composedPath()[0] as HTMLElement)?.closest?.("[data-add-page], [data-slot]")) onClose();
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [onClose]);
  const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const list = (index?.pages ?? []).filter((p) => !exclude.has(normalizePath(p.id)) && (!q.trim() || fold(`${p.title} ${p.id}`).includes(fold(q.trim())))).slice(0, 50);
  const pick = (path: string) => {
    onPick(path);
    setQ("");
  };
  return (
    <div ref={ref} className="menu canvas__picker" style={{ position: "fixed", ...style }} role="dialog" aria-label="Add a page to the release" data-no-pan="">
      <div className="search">
        <Search size={12} className="search__icon" />
        <input
          className="input search__input"
          type="search"
          autoFocus
          value={q}
          placeholder="Find a page"
          aria-label="Find a page to add"
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setAt((i) => Math.min(list.length - 1, i + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setAt((i) => Math.max(0, i - 1)));
            else if (e.key === "Enter" && list[at]) (e.preventDefault(), pick(list[at]!.id));
          }}
        />
      </div>
      {!index && <Loading label="Reading the site’s pages…" />}
      {index && list.length === 0 && <p className="empty">{q.trim() ? `No page matches “${q.trim()}”.` : "Every page is in the release."}</p>}
      {/* The Pages panel's own rows: icon, title and path on one line, + at the end; no Edit. */}
      <ul className="canvas__picks" role="listbox" aria-label="Pages">
        {list.map((p, i) => (
          <li key={p.id} role="presentation" className={`nav__row${i === at ? " is-at" : ""}`}>
            <button type="button" role="option" aria-selected={i === at} className="nav__item" onMouseEnter={() => setAt(i)} onClick={() => pick(p.id)}>
              <span className="nav__icon" aria-hidden="true">
                <PageIcon />
              </span>
              <span className="nav__text">
                <span className="nav__title">{p.title}</span>
                <span className="nav__detail">{p.id}</span>
              </span>
              <span className="canvas__pick-add" aria-hidden="true">
                <Plus size={14} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
