// The dock, minimized: everything Outboard draws round the page put away
// but the release you are in, as a small tab at the window's edge. It is a
// choice, kept in this browser like the layout: H, Settings › Appearance ›
// Dock, the closed dock's grip dragged down, or, on a phone, the closed dock
// swiped down by any part that isn't a button. The tab shows the release and
// does one thing: it opens the dock again. Pins stay on the page throughout.
//
// What stays is the theme's own release marker, at the nearest edge: the
// release row's selector on the bottom edge (Harbor, Ledger, Capsule), the
// mark alone on Rail's side, a small round of it in Dial's corner, a tab
// hanging from the top under Banner.
//
// Harbor and Ledger morph: the dock's shell shrinks into the tab while the
// release's name travels to its place and the rest fades, and back. Nothing
// is laid out again on the way: a stand-in shell is the only thing that
// changes size.

import { flushSync } from "react-dom";
import type { PointerEvent as RPointerEvent } from "react";
import { announce, setMode, setPrefs, setSidebar } from "./actions.js";
import { useDockVars } from "./dock.js";
import { GENERAL_NAME } from "./format.js";
import { isCompact, layer, prefersReducedMotion, shadow, useViewport } from "./layers.js";
import { loadHead } from "./prefs.js";
import { u } from "./scale.js";
import { store, useApp } from "./store.js";
import { currentTheme, useTheme, useThemeSettings } from "./themes/index.js";
import { useDialBox } from "./dial.js";
import { ChevronUp } from "./ui/icons.js";

/** The key that minimizes the dock and opens it again. */
export const MINIMIZE_KEY = "H";

const MS = 340;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** How far down the closed dock is dragged before letting go minimizes it, in the design's px. */
export const MINIMIZE_PULL = 24;

type Box = { left: number; top: number; width: number; height: number };
const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/** The closed dock that morphs into the tab: Harbor's and Ledger's, with no panel open. */
function morphDock(): HTMLElement | null {
  if (prefersReducedMotion() || currentTheme().layout !== "dock") return null;
  if (typeof document.documentElement.animate !== "function") return null;
  return shadow().querySelector<HTMLElement>(".dock--closed");
}

/** The tab's place for its words (its mark), to line the dock's own up with. */
const markOf = (el: Element | null): Element | null => el?.querySelector(".dot") ?? null;

/** The dock down into its tab. */
function morphDown(dock: HTMLElement): void {
  const from = boxOf(dock);
  const rel = dock.querySelector<HTMLElement>(".dock__rel");
  const relMark = markOf(rel);
  const markFrom = relMark ? boxOf(relMark) : null;
  const radius = getComputedStyle(dock).borderRadius;
  // What the dock held, fading where it stood, its shell gone: the tab's shell takes that over.
  const ghost = dock.cloneNode(true) as HTMLElement;
  flushSync(() => setPrefs({ minimized: true }));
  const tab = shadow().querySelector<HTMLElement>(".mintab");
  if (!tab) return;
  ghost.classList.add("dock--ghost");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`, right: "auto", bottom: "auto", transform: "none", translate: "none", transition: "none" });
  const ghostRel = ghost.querySelector<HTMLElement>(".dock__rel");
  if (ghostRel) ghostRel.style.visibility = "hidden";
  layer().appendChild(ghost);
  // Clipped to the shrinking shell, so nothing it held is ever seen outside it.
  ghost.animate([{ clipPath: "inset(0px)" }, { clipPath: insetTo(from, boxOf(tab)) }], { duration: MS, easing: EASE, fill: "forwards" });
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MS * 0.45, easing: "ease-out", fill: "forwards" }).finished.then(
    () => ghost.remove(),
    () => ghost.remove(),
  );
  growShell(tab, from, radius);
  travel(tab.querySelector<HTMLElement>(".mintab__in"), markOf(tab), markFrom);
}

/** The tab up into the dock. */
function morphUp(tab: HTMLElement): void {
  const from = boxOf(tab);
  const tabMark = markOf(tab);
  const markFrom = tabMark ? boxOf(tabMark) : null;
  const bg = tab.querySelector<HTMLElement>(".mintab__bg");
  const radius = bg ? getComputedStyle(bg).borderRadius : "0px";
  flushSync(() => setPrefs({ minimized: false }));
  const dock = shadow().querySelector<HTMLElement>(".dock--closed");
  if (!dock) return;
  const to = boxOf(dock);
  const cs = getComputedStyle(dock);
  // A stand-in shell grows from the tab to the dock; the dock's own shows when it gets there.
  const shell = document.createElement("div");
  shell.className = "mintab__bg mintab__bg--grow";
  shell.setAttribute("aria-hidden", "true");
  // The release's colour, as the dock carries it.
  for (let i = 0; i < dock.style.length; i++) {
    const name = dock.style.item(i);
    if (name.startsWith("--")) shell.style.setProperty(name, dock.style.getPropertyValue(name));
  }
  layer().appendChild(shell);
  dock.classList.add("is-morphing");
  const done = () => {
    shell.remove();
    dock.classList.remove("is-morphing");
  };
  shell
    .animate(
      [
        { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: radius },
        { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, borderRadius: cs.borderRadius },
      ],
      { duration: MS, easing: EASE, fill: "both" },
    )
    .finished.then(done, done);
  // The dock shows only inside the growing shell.
  dock.animate([{ clipPath: insetTo(to, from) }, { clipPath: "inset(0px)" }], { duration: MS, easing: EASE });
  // The rest of the dock comes in once there is room for it.
  for (const el of dock.children) {
    if (!(el instanceof HTMLElement) || el.classList.contains("dock__head")) continue;
    el.animate([{ opacity: 0, translate: `0 ${u(8)}px` }, { opacity: 1, translate: "0 0" }], { duration: MS * 0.5, delay: MS * 0.3, easing: "ease-out", fill: "backwards" });
  }
  const end = dock.querySelector<HTMLElement>(".dock__end");
  end?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS * 0.45, delay: MS * 0.35, easing: "ease-out", fill: "backwards" });
  const rel = dock.querySelector<HTMLElement>(".dock__rel");
  travel(rel, markOf(rel), markFrom);
}

/** `inner` as a clip of `outer`: how far in from each of its edges. */
function insetTo(outer: Box, inner: Box): string {
  return `inset(${inner.top - outer.top}px ${outer.left + outer.width - inner.left - inner.width}px ${outer.top + outer.height - inner.top - inner.height}px ${inner.left - outer.left}px)`;
}

/** The tab's shell from the dock's box to its own. */
function growShell(tab: HTMLElement, from: Box, radius: string): void {
  const bg = tab.querySelector<HTMLElement>(".mintab__bg");
  if (!bg) return;
  const to = boxOf(tab);
  bg.animate(
    [
      { top: `${from.top - to.top}px`, left: `${from.left - to.left}px`, right: `${to.left + to.width - from.left - from.width}px`, bottom: `${to.top + to.height - from.top - from.height}px`, borderRadius: radius },
      { top: "0px", left: "0px", right: "0px", bottom: "0px", borderRadius: getComputedStyle(bg).borderRadius },
    ],
    { duration: MS, easing: EASE },
  );
}

/** The release's mark and name from where they stood to where they stand, by a transform alone. */
function travel(el: HTMLElement | null, mark: Element | null, from: Box | null): void {
  if (!el || !mark || !from) return;
  const to = boxOf(mark);
  const box = boxOf(el);
  const scale = to.height > 0 ? from.height / to.height : 1;
  // Scaled about the element's own corner, so the mark starts exactly where the other one was.
  const dx = from.left - (box.left + (to.left - box.left) * scale);
  const dy = from.top - (box.top + (to.top - box.top) * scale);
  el.animate([{ transformOrigin: "0 0", transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transformOrigin: "0 0", transform: "none" }], { duration: MS, easing: EASE });
}

/** Minimize the dock, or open it again. */
export function setMinimized(min: boolean): void {
  const s = store.get();
  if (s.prefs.minimized === min) return;
  if (min) {
    // Commenting needs the dock to say it is on: put away with it.
    if (s.mode === "commenting") setMode("idle");
    const dock = !s.sidebarOpen ? morphDock() : null;
    if (s.sidebarOpen) setSidebar(false);
    if (dock) morphDown(dock);
    else {
      flushSync(() => setPrefs({ minimized: true }));
      rise(shadow().querySelector<HTMLElement>(".mintab"));
    }
    announce(`Dock minimized. Press ${MINIMIZE_KEY} to open it.`);
    return;
  }
  const tab = shadow().querySelector<HTMLElement>(".mintab");
  if (tab && !prefersReducedMotion() && currentTheme().layout === "dock" && typeof tab.animate === "function") morphUp(tab);
  else setPrefs({ minimized: false });
  announce("Dock opened.");
}

/** A tab that didn't grow out of a dock comes in from its edge. */
function rise(tab: HTMLElement | null): void {
  if (!tab || prefersReducedMotion() || typeof tab.animate !== "function") return;
  const c = tab.classList;
  const from = c.contains("mintab--top") ? "0 -100%" : c.contains("mintab--side") ? (c.contains("is-left") ? "-100% 0" : "100% 0") : c.contains("mintab--disc") ? "0 0" : "0 100%";
  tab.animate([{ opacity: 0, translate: from, ...(c.contains("mintab--disc") ? { scale: "0.6" } : {}) }, { opacity: 1, translate: "0 0", ...(c.contains("mintab--disc") ? { scale: "1" } : {}) }], { duration: MS, easing: EASE });
}

/**
 * The closed dock swiped down by any part of it that isn't a button (a
 * phone has no grip): it follows the finger, and let go far enough down, it
 * minimizes; short of that it goes back.
 */
export function swipeDock(e: RPointerEvent, el: HTMLElement | null): void {
  if (!el || e.button !== 0 || e.pointerType === "mouse") return;
  const target = e.target as Element;
  if (target.closest("button, a, input, textarea, select, [role='button'], [role='menu']")) return;
  const sy = e.clientY;
  const sx = e.clientX;
  let dy = 0;
  let dx = 0;
  el.setPointerCapture(e.pointerId);
  el.style.transition = "none";
  const move = (ev: PointerEvent) => {
    dy = Math.max(0, ev.clientY - sy);
    dx = ev.clientX - sx;
    el.style.translate = `0 ${dy}px`;
  };
  const up = (ev: PointerEvent) => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    if (ev.type === "pointerup" && dy > u(MINIMIZE_PULL) && dy > Math.abs(dx)) {
      setMinimized(true);
      return;
    }
    el.style.transition = "";
    el.style.translate = "";
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

/** The minimized dock: the release, at the edge its theme keeps it on. One press opens the dock. */
export function MinTab() {
  const vars = useDockVars();
  const session = useApp((s) => s.session);
  const switching = useApp((s) => s.switching);
  const at = useApp((s) => s.prefs.dock);
  const theme = useTheme();
  const set = useThemeSettings();
  const vp = useViewport();
  const compact = isCompact(vp);
  const dial = useDialBox();
  const name = switching?.name ?? (session ? (session.release && !session.release.published ? session.release.name : GENERAL_NAME) : (loadHead()?.name ?? GENERAL_NAME));
  // Where it stands and what it shows, by the theme's layout.
  let form: "tab" | "top" | "side" | "disc" = "tab";
  let place: "left" | "center" | "right" = "center";
  let words = true;
  switch (theme.layout) {
    case "dock":
      place = compact ? "center" : at;
      break;
    case "islands":
      place = compact ? "center" : "left";
      break;
    case "rail":
      words = false;
      if (compact) [form, place] = ["side", "right"];
      else if (set.edge === "bottom") form = "tab";
      else [form, place] = ["side", set.edge === "right" ? "right" : "left"];
      break;
    case "dial":
      form = "disc";
      words = false;
      place = dial.left + dial.size / 2 > vp.w / 2 ? "right" : "left";
      break;
    case "bar":
      form = !compact && set.edge === "bottom" ? "tab" : "top";
      break;
  }
  const label = `Open the dock. ${name}`;
  return (
    <button type="button" className={`mintab mintab--${form} is-${place}${words ? "" : " mintab--mark"}`} style={vars} onClick={() => setMinimized(false)} aria-label={label} aria-keyshortcuts={MINIMIZE_KEY} title={compact ? name : `${name} (${MINIMIZE_KEY})`}>
      <span className="mintab__bg" aria-hidden="true" />
      <span className="mintab__in" aria-hidden="true">
        <span className="dot" />
        {words && <span className="mintab__name">{name}</span>}
        {words && <ChevronUp size={12} />}
      </span>
    </button>
  );
}
