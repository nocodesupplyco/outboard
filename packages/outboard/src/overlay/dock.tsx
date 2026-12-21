// The dock (design-brief §3a): one shell, in the release's colour,
// around everything Outboard puts on the page. Its top row is where you are —
// the release (a menu of the others), a label saying Live, Draft or
// Building (Loading until the session answers), and Publish once the
// release has changes; above it, when something just happened, a notice
// row (notice.tsx). The pill runs along its bottom edge; an open panel sits
// between the two. Closed, the dock is
// the row and the pill at the bottom centre of the site; open, it is the
// panel's frame (sidebar.tsx).

import { flushSync } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { announce, deleteRelease, flash, openLiveSite, releaseState, setPrefs, setSidebar, switchRelease } from "./actions.js";
import { isCompact, layer as layerEl } from "./layers.js";
import { loadHead, MIN_SITE, saveHead, type DockAt } from "./prefs.js";
import { u } from "./scale.js";
import { GENERAL_NAME, releaseHue, relVars } from "./format.js";
import { openPastReleases } from "./past.js";
import { openRelease } from "./release.js";
import type { Release } from "../server/types.js";
import { store, useApp } from "./store.js";
import { ArrowUpRight, ChevronDown, Plus } from "./ui/icons.js";
import { Menu, type MenuItem } from "./ui/primitives.js";
import { dockBox, Pill, useMenuSide, type PillPart } from "./pill.js";
import { DockNotice } from "./notice.js";
import { PresenceStack } from "./presence.js";
import { PageStepper } from "./pager.js";
import { MINIMIZE_PULL, setMinimized, swipeDock } from "./minimize.js";

const LABEL = { live: "Live", draft: "Draft", building: "Building", failed: "Build failed", publishing: "Publishing" } as const;

/** The release this address showed last time, read once: the row stands on it while the session loads. */
const LAST_HEAD = loadHead();

// Back to a page left by a switch: it shows the release it is, not the one left for.
window.addEventListener("pageshow", (e) => e.persisted && store.set({ switching: null }));

/** The release row before the session answers: where you were last
 *  time (General updates on a first visit), its menu held shut and the label
 *  saying Loading, so the row is there from the first frame and never jumps in. */
function LoadingHead() {
  // A release just chosen stands here the moment it is, as the one
  // remembered does on a fresh page: the same row, so nothing jumps.
  const switching = useApp((s) => s.switching);
  const name = switching?.name ?? LAST_HEAD?.name ?? GENERAL_NAME;
  return (
    <div className="dock__head">
      <button type="button" className="dock__rel" disabled aria-haspopup="menu" aria-expanded={false}>
        <span className="dot" aria-hidden="true" />
        <span className="dock__initials" aria-hidden="true">
          {initialsOf(name)}
        </span>
        <span className="dock__name">{name}</span>
        <span className="sr-only">, Loading</span>
        <ChevronDown size={12} />
      </button>
      <span className="dock__end">
        <span className="state state--loading" aria-hidden="true">
          <span className="state__dot" />
          <span className="state__t">Loading</span>
        </span>
      </span>
    </div>
  );
}

/** The dock's colour as the release it shows: the last one remembered until the session says. */
export function useDockVars(): Record<string, string> {
  const scope = useApp((s) => s.scope);
  const session = useApp((s) => s.session);
  const switching = useApp((s) => s.switching);
  if (switching) return relVars(switching.scope, [{ slug: switching.scope, hue: switching.hue as Release["hue"] }]);
  if (!session && LAST_HEAD) return relVars(LAST_HEAD.scope, [{ slug: LAST_HEAD.scope, hue: LAST_HEAD.hue as Release["hue"] }]);
  return relVars(scope, session?.releases);
}

/** The dock's top: a notice, when there is one, over the release row. */
export function DockTop() {
  const session = useApp((s) => s.session);
  const error = useApp((s) => s.error);
  const switching = useApp((s) => !!s.switching);
  return (
    <>
      <DockNotice />
      {session && !switching ? <DockHead /> : (switching || !error) && <LoadingHead />}
    </>
  );
}

export function DockHead() {
  const session = useApp((s) => s.session);
  const threads = useApp((s) => s.threads);
  const view = useApp((s) => s.view);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const building = useApp((s) => s.building);
  const publishing = useApp((s) => !!s.publishing);
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const side = useMenuSide();
  const shownScope = session?.scope;
  const shownName = session ? (session.release && !session.release.published ? session.release.name : GENERAL_NAME) : null;
  const shownHue = session && shownScope ? releaseHue(shownScope, session.releases) : null;
  useEffect(() => {
    if (shownScope && shownName && shownHue) saveHead({ scope: shownScope, name: shownName, hue: shownHue });
  }, [shownScope, shownName, shownHue]);
  if (!session) return null;
  const scope = session.scope;
  const active = session.release && !session.release.published ? session.release : null;
  const name = active?.name ?? GENERAL_NAME;
  // A change saved here and still building reads as building before the server says so.
  // A publish on its way says so until the live site has it, never Live before it is.
  const state = publishing ? "publishing" : releaseState(session) === "draft" && building ? "building" : releaseState(session);
  const label = LABEL[state];
  const canPublish = !!session.user.can?.publish;
  // Publish appears once the release has changed something; it opens the review,
  // and steps aside while the review is open: its own Publish is at its foot.
  const reviewing = sidebarOpen && view.kind === "release" && view.slug === scope;
  const showPublish = !!active && state !== "live" && !reviewing && !publishing;
  // As the chat counts them: review items read in the inbox.
  const openCount = threads.filter((t) => !t.resolved && !t.review).length;
  const dot = (s: string) => `var(--rel-${releaseHue(s, session.releases)})`;

  const choose = (slug: string) => {
    if (slug === scope) return;
    // Shown at once: the row is the chosen release's while its page is fetched.
    const name = slug === "main" ? GENERAL_NAME : (session.releases.find((r) => r.slug === slug)?.name ?? slug);
    const head = { scope: slug, name, hue: releaseHue(slug, session.releases) };
    store.set({ switching: head });
    announce(`Switching to ${name}.`);
    switchRelease(slug, head).catch((e) => {
      store.set({ switching: null });
      flash(e instanceof Error ? e.message : "Couldn’t switch releases.", "problem");
    });
  };
  const others = [...(scope !== "main" ? [{ slug: "main", name: GENERAL_NAME, sub: undefined as string | undefined }] : []), ...session.releases.filter((r) => !r.published && r.slug !== scope).map((r) => ({ slug: r.slug, name: r.name, sub: undefined as string | undefined }))];
  // Whoever started a release, or anyone who publishes, can delete it.
  const canDelete = !!active && scope !== "main" && (canPublish || (!!session.user.can?.edit && active.createdBy === session.user.handle));
  const askDelete = () =>
    store.set({
      modal: {
        kind: "confirm",
        title: `Delete “${name}”?`,
        message: `Its changes won’t be published, and it leaves the release menu for everyone. Its history stays in the repository.`,
        confirm: "Delete",
        busyLabel: "Deleting…",
        run: async () => {
          try {
            await deleteRelease(scope);
          } catch (e) {
            flash(e instanceof Error ? e.message : "Couldn’t delete the release.", "problem");
          }
        },
      },
    });
  // What you're on and what you do with it, on the card; switching below it (HIG › Menus › Organization).
  const items: MenuItem[] = [
    { kind: "label", label: "Viewing" },
    {
      kind: "card",
      items: [
        { kind: "status", label: name, sub: `${label} · ${openCount} open`, dot: dot(scope) },
        ...(active ? [{ kind: "separator" as const }, { label: canPublish ? "Review & publish…" : "Review changes…", onSelect: () => openRelease(scope) }] : []),
        ...(canDelete ? [{ label: "Delete release…", destructive: true, onSelect: askDelete }] : []),
      ],
    },
    ...(others.length > 0 || session.user.can?.edit ? [{ kind: "label" as const, label: active ? "Other releases" : "Releases" }] : []),
    ...others.map((r): MenuItem => ({ label: r.name, ...(r.sub ? { sub: r.sub } : {}), dot: dot(r.slug), onSelect: () => choose(r.slug) })),
    ...(session.user.can?.edit ? [{ label: "New release…", dot: "var(--faint)", icon: <Plus size={12} />, onSelect: () => store.set({ modal: { kind: "newRelease" } }) } satisfies MenuItem] : []),
    // What went live, to undo or roll back to before: the menu's last row.
    ...(session.releases.some((r) => r.published) || session.live ? [{ kind: "separator" as const }] : []),
    ...(session.releases.some((r) => r.published) ? [{ label: "Past releases…", onSelect: openPastReleases } satisfies MenuItem] : []),
    // This page as a visitor sees it, whatever release you're in: a new tab without the dock.
    ...(session.live ? [{ label: "Open live site", icon: <ArrowUpRight size={12} />, onSelect: () => openLiveSite(session.live!) } satisfies MenuItem] : []),
  ];

  return (
    <div className="dock__head">
      <button ref={btn} type="button" className="dock__rel" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={name}>
        <span className="dot" aria-hidden="true" />
        <span className="dock__initials" aria-hidden="true">
          {initialsOf(name)}
        </span>
        <span className="dock__name">{name}</span>
        <span className="sr-only">, {label}</span>
        <ChevronDown size={12} />
      </button>
      <span className="dock__end">
        {/* Who else is in Outboard, in any release, and agents at work here: on the dock's top, not one panel's head. */}
        <PresenceStack />
        {/* A draft with pages to step through shows them in the badge's place; the review, which lists them, gets the badge back. */}
        <PageStepper off={state !== "draft" || reviewing}>
          <span className={`state state--${state}`} aria-hidden="true">
            {(state === "building" || state === "publishing") && <span className="state__dot" />}
            <span className="state__t">{label}</span>
          </span>
        </PageStepper>
        {showPublish && (
          <button type="button" className="publish" onClick={() => openRelease(scope)}>
            Review
          </button>
        )}
      </span>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} box={dockBox(btn)} gap={8} prefer={side} align="start" label="Release" items={items} />
    </div>
  );
}

// ------------------------------------------------ where the dock stands
// Floating, the dock stands at the left, the centre or the right of the
// bottom edge, closed or open: open, its panel rises straight up out of the
// closed dock, the same width and the same bottom. Its grip moves it — let
// go in a third of the window and it settles there — and, open, sets its
// height: the top edge follows the pointer.

/** While a handle drags: nothing selects, and a shield keeps the site's frame from swallowing the pointer. */
export function beginDrag(cursor: string): () => void {
  const shield = document.createElement("div");
  shield.className = "drag-shield";
  shield.style.cursor = cursor;
  layerEl().appendChild(shield);
  const stop = (e: Event) => e.preventDefault();
  document.addEventListener("selectstart", stop, true);
  window.getSelection()?.removeAllRanges();
  return () => {
    shield.remove();
    document.removeEventListener("selectstart", stop, true);
  };
}

/** The third of the window a point is in: where a dock let go there settles. */
export function dockZone(x: number, width: number): DockAt {
  return x < width / 3 ? "left" : x > (width * 2) / 3 ? "right" : "center";
}

const PLACES: DockAt[] = ["left", "center", "right"];
/** One place over, toward `dir`, for the arrow keys. */
export function stepDock(at: DockAt, dir: -1 | 1): DockAt {
  return PLACES[Math.max(0, Math.min(2, PLACES.indexOf(at) + dir))]!;
}

/**
 * Put the dock at `at`, gliding from wherever it shows now — under the
 * pointer that let it go, or its old place — never back by way of where it
 * started: the new place is laid out first, unanimated, and the dock is
 * offset to where it was and eased to nothing.
 */
function placeDock(el: HTMLElement | null, at: DockAt): void {
  if (!el) {
    setPrefs({ dock: at });
    return;
  }
  const from = el.getBoundingClientRect().left;
  el.style.transition = "none";
  flushSync(() => setPrefs({ dock: at }));
  el.style.translate = "";
  const to = el.getBoundingClientRect().left;
  el.style.translate = `${from - to}px 0`;
  void el.offsetWidth;
  el.style.transition = "";
  el.style.translate = "";
}

/** How near a window edge the dragged dock's centre (its grip) comes before it offers split there. */
const SPLIT_REACH = 120;

/**
 * The drop zone a dragged dock offers near a window edge: a grey
 * column the width the split panel will be, on that side, and a label above
 * everything — the dock included — saying what letting go does. Built once
 * per drag and shown or hidden by class, so the pointer never waits on React.
 */
function splitZone(): { show: (side: "left" | "right" | null) => void; remove: () => void } {
  const zone = document.createElement("div");
  zone.className = "split-zone";
  const w = `${u(store.get().prefs.splitWidth)}px`;
  zone.style.width = w;
  zone.setAttribute("aria-hidden", "true");
  const label = document.createElement("div");
  label.className = "split-label";
  label.style.width = w;
  label.setAttribute("aria-hidden", "true");
  const pill = document.createElement("span");
  pill.className = "split-label__pill";
  pill.textContent = "Switch to split layout";
  label.append(pill);
  layerEl().append(zone, label);
  let at: "left" | "right" | null = null;
  return {
    show(side) {
      if (side === at) return;
      at = side;
      if (side) {
        zone.dataset.side = side;
        label.dataset.side = side;
      }
      zone.classList.toggle("is-on", !!side);
      label.classList.toggle("is-on", !!side);
    },
    remove() {
      zone.remove();
      label.remove();
    },
  };
}

/** Split fits beside the site in this window, with a mouse (a desktop gesture: the sheet is a phone's). */
function canSplitHere(e: RPointerEvent): boolean {
  return e.pointerType !== "touch" && !isCompact({ w: window.innerWidth, h: window.innerHeight }) && window.innerWidth - u(store.get().prefs.splitWidth) >= MIN_SITE;
}

/**
 * Drag the dock by its grip. Sideways it follows the pointer and settles in
 * the third of the window it is let go in; `onRise` hears the vertical
 * travel (the open dock's top follows it). Carried to a window edge on a
 * desktop, it offers split on that side, and let go there, becomes it.
 */
export function dragDock(e: RPointerEvent, el: HTMLElement | null, onRise?: (dy: number) => void, minimizes = false): void {
  if (!el || e.button !== 0) return;
  e.preventDefault();
  const sx = e.clientX;
  const sy = e.clientY;
  const box = el.getBoundingClientRect();
  const centre = box.left + box.width / 2;
  (e.target as HTMLElement).setPointerCapture(e.pointerId);
  const end = beginDrag("grabbing");
  const zone = canSplitHere(e) ? splitZone() : null;
  let side: "left" | "right" | null = null;
  el.classList.add("is-dragging");
  el.style.transition = "none";
  let down = 0;
  const move = (ev: PointerEvent) => {
    // The closed dock follows the pointer down too: let go there, it minimizes.
    down = minimizes ? Math.max(0, ev.clientY - sy) : 0;
    el.style.translate = `${ev.clientX - sx}px ${down}px`;
    onRise?.(ev.clientY - sy);
    if (!zone) return;
    const x = centre + ev.clientX - sx;
    const reach = u(SPLIT_REACH);
    side = x < reach ? "left" : x > window.innerWidth - reach ? "right" : null;
    zone.show(side);
  };
  const up = (ev: PointerEvent) => {
    end();
    zone?.remove();
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    el.classList.remove("is-dragging");
    if (side) {
      el.style.translate = "";
      el.style.transition = "";
      setPrefs({ layout: "split", side });
      if (!store.get().sidebarOpen) setSidebar(true);
      announce(`Split layout, on the ${side}`);
      return;
    }
    // Pulled down more than across: minimized, from where it was let go.
    if (ev.type === "pointerup" && down > u(MINIMIZE_PULL) && down > Math.abs(ev.clientX - sx)) {
      setMinimized(true);
      return;
    }
    placeDock(el, dockZone(centre + ev.clientX - sx, window.innerWidth));
  };
  const cancel = (ev: PointerEvent) => {
    side = null;
    up(ev);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
}

/** The arrow keys on the grip: Left and Right move the dock a place; `onRise` takes Up and Down. */
export function dockKey(e: RKeyboardEvent, el: HTMLElement | null, onRise?: (d: number) => void): void {
  const step = e.shiftKey ? 64 : 16;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    placeDock(el, stepDock(store.get().prefs.dock, e.key === "ArrowLeft" ? -1 : 1));
  } else if (onRise && (e.key === "ArrowUp" || e.key === "ArrowDown")) onRise(e.key === "ArrowUp" ? step : -step);
  else return;
  e.preventDefault();
}

const PLACE_NAME: Record<DockAt, string> = { left: "on the left", center: "in the centre", right: "on the right" };
export const gripLabel = (at: DockAt, open: boolean) => `Move the dock${open ? " or change its height" : ""}. Left and Right arrows move it${open ? "; Up and Down change its height" : "; drag it down to minimize the dock"}. It is ${PLACE_NAME[at]}.`;

/** The dock with no panel open: the release row over the pill, where the dock stands. */
export function ClosedDock({ style, at, onHeight, head = true, part = "all", className = "", swipe = false }: { style: CSSProperties; at: DockAt | null; onHeight?: (px: number) => void; head?: boolean; part?: PillPart; className?: string; swipe?: boolean }) {
  const vars = useDockVars();
  const ref = useRef<HTMLDivElement>(null);
  // Its height, for the room a split phone's page keeps below it.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !onHeight) return;
    const ro = new ResizeObserver(() => onHeight(Math.round(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeight]);
  return (
    <div ref={ref} className={`dock dock--closed${at ? ` is-${at}` : ""}${className ? ` ${className}` : ""}${swipe ? " dock--swipe" : ""}`} style={{ ...style, ...vars }} {...(swipe ? { onPointerDown: (e: RPointerEvent) => swipeDock(e, ref.current) } : {})}>
      {at && (
        <button type="button" className="grip" aria-label={gripLabel(at, false)} onPointerDown={(e) => dragDock(e, ref.current, undefined, true)} onKeyDown={(e) => dockKey(e, ref.current)}>
          <span className="grip__bar" />
        </button>
      )}
      {head && <DockTop />}
      <div className="dock__card">
        <Pill part={part} />
      </div>
    </div>
  );
}

// ------------------------------------------------ the release apart from the tools (themes)
// Dial draws the release as a slim bar across the top of the window, the
// window outlined in its colour; Capsule as an island of its own. Either way
// it is the same release row, so its menu, state and Review are the dock's.

/** The release row on its own: Dial's top bar, Capsule's left island. */
export function ReleaseShape({ className }: { className: string }) {
  const vars = useDockVars();
  return (
    <div className={`dock dock--release ${className}`} style={vars}>
      <DockTop />
    </div>
  );
}

/** The window outlined in the release's colour (Dial): which release you're in, at the edge of everything. */
export function ReleaseOutline() {
  const vars = useDockVars();
  return <div className="release-outline" style={vars} aria-hidden="true" />;
}

/** A release's initials, for a shape with no room for its name (Capsule on a phone). */
export function initialsOf(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "•";
  return (words.length === 1 ? words[0]!.slice(0, 2) : words[0]![0]! + words[1]![0]!).toUpperCase();
}
