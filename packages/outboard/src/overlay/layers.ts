// Cross-cutting UI plumbing: the shadow root and the portal layer inside it,
// one Escape stack (innermost layer closes first — design-brief §4), focus
// trapping for dialogs with focus returned on close, and media queries.

import { scale } from "./scale.js";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

let shadowRoot: ShadowRoot | null = null;
let layerEl: HTMLElement | null = null;
let hostEl: HTMLElement | null = null;

export function setRoots(root: ShadowRoot, layer: HTMLElement, host: HTMLElement): void {
  shadowRoot = root;
  layerEl = layer;
  hostEl = host;
}
export const shadow = (): ShadowRoot => shadowRoot!;
export const layer = (): HTMLElement => layerEl!;
export const host = (): HTMLElement => hostEl!;

/** The element focused inside the overlay, or null. */
export function activeInside(): HTMLElement | null {
  return (shadowRoot?.activeElement as HTMLElement | null) ?? null;
}

// ---------------------------------------------------------------- Escape

type Entry = { id: number; run: () => void };
const stack: Entry[] = [];
let seq = 0;

/** While `active`, Escape runs `onEscape` — unless a layer opened later sits above it. */
export function useEscape(active: boolean, onEscape: () => void): void {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { id: ++seq, run: () => ref.current() };
    stack.push(entry);
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [active]);
}

/** Close the top layer. True when one took the key. */
export function escapeTop(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.run();
  return true;
}

// ---------------------------------------------------------------- Focus

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === activeInside());
}

/** A modal's focus: the first field (or `initial`) on open, Tab cycling inside,
 *  and focus back where it was on close. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, initial?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!active) return;
    const root = ref.current;
    if (!root) return;
    const before = activeInside() ?? (document.activeElement as HTMLElement | null);
    const first = initial?.current ?? focusables(root)[0] ?? root;
    first.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const list = focusables(root);
      if (list.length === 0) return;
      const now = activeInside();
      const i = now ? list.indexOf(now) : -1;
      if (e.shiftKey && (i <= 0)) {
        e.preventDefault();
        list[list.length - 1]!.focus();
      } else if (!e.shiftKey && i === list.length - 1) {
        e.preventDefault();
        list[0]!.focus();
      }
    };
    root.addEventListener("keydown", onKey);
    return () => {
      root.removeEventListener("keydown", onKey);
      if (before && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Close on a pointer press outside `refs` (inside the overlay or on the page). */
export function useOutside(refs: RefObject<HTMLElement | null>[], active: boolean, onOutside: () => void): void {
  const cb = useRef(onOutside);
  cb.current = onOutside;
  useEffect(() => {
    if (!active) return;
    const onDown = (e: Event) => {
      const path = e.composedPath();
      if (refs.some((r) => r.current && path.includes(r.current))) return;
      cb.current();
    };
    // Next tick, so the press that opened the layer does not close it.
    const t = setTimeout(() => {
      window.addEventListener("pointerdown", onDown, true);
    }, 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ---------------------------------------------------------------- Media

const mediaSubs = new Map<string, (cb: () => void) => () => void>();
function subscribeMedia(query: string) {
  const known = mediaSubs.get(query);
  if (known) return known;
  const sub = (cb: () => void) => {
    const mq = window.matchMedia(query);
    mq.addEventListener("change", cb);
    return () => mq.removeEventListener("change", cb);
  };
  mediaSubs.set(query, sub);
  return sub;
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(subscribeMedia(query), () => window.matchMedia(query).matches, () => false);
}

const sizeListeners = new Set<() => void>();
let size = { w: window.innerWidth, h: window.innerHeight };
/** Measure again. A phone's toolbars grow and shrink without always firing the window's resize (a restored scroll on reload): the visual viewport's resize and pageshow catch them too. */
function measure() {
  const next = { w: window.innerWidth, h: window.innerHeight };
  if (next.w === size.w && next.h === size.h) return;
  size = next;
  for (const l of sizeListeners) l();
}
window.addEventListener("resize", measure);
window.addEventListener("pageshow", measure);
window.visualViewport?.addEventListener("resize", measure);

export function useViewport(): { w: number; h: number } {
  return useSyncExternalStore(
    (cb) => {
      sizeListeners.add(cb);
      return () => sizeListeners.delete(cb);
    },
    () => size,
    () => size,
  );
}

/** Compact: a phone, or a window too small for a panel (design-brief §3b). */
export function isCompact(v: { w: number; h: number }): boolean {
  // Measured in the design's own pixels: as the device shows the page, at the touch size.
  return v.w / scale() <= 600 || v.h / scale() <= 500;
}

export function useCoarse(): boolean {
  return useMedia("(pointer: coarse)");
}

/** Whether this is a touch device, asked outside a component. */
export function coarseNow(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Whether a scrolling area runs on under its top bar and under its foot: their hairlines show only then (HIG › Toolbars, the scroll edge). */
export function useScrollEdges(deps: unknown[] = []): { ref: RefObject<HTMLDivElement | null>; top: boolean; bottom: boolean; onScroll: () => void } {
  const ref = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ top: false, bottom: false });
  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const next = { top: el.scrollTop > 0, bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1 };
    setEdges((e) => (e.top === next.top && e.bottom === next.bottom ? e : next));
  };
  useEffect(onScroll, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { ref, ...edges, onScroll };
}

