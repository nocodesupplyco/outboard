// Moving things on the page: in Edit mode, a block the content
// keeps in a list — a group's cards, a page's sections, a section's blocks —
// can be moved among its siblings where it stands. Its order is content, so
// a move is one commit as the person that reorders the list, ids kept, and the page shows it at once: the site's own elements are moved,
// nothing is drawn in their place.
//
// What can move: each list `/api/moves` names whose blocks the page draws
// (`data-block="<id>"`) in the content's order — a group's items always,
// since a group is drawn as a list; any other list only inside an element
// that says it follows the content (`data-outboard-order="<parent id>"`, or
// the entry's id for a page's own blocks), because a page may place its
// sections by hand. Where order lives in a template's code (Category below
// a card's description) a move is a request for @Claude: not here yet.
//
// How: the block under the pointer shows a Move tab at its corner. Drag it,
// and the block dims where it stands while a label follows the pointer and
// one line marks the gap it would land in; nothing on the page moves until
// the drop, which saves. A list taller than the window is shrunk into view
// for the drag, the page scrolls near an edge, and Escape puts it back. Press it (or tap it on a phone, where a drag would fight
// the scroll) and the block is picked: arrows on a small bar, or the arrow
// keys, step it, and Done or Escape puts it down. From a field, ⌥ with an
// arrow moves the block it's in. Holding ⌥, the pointer is an open
// hand over any block that can move, the smallest one under it ringed, and
// a drag from anywhere on it moves it, no tab needed. A save that fails puts
// the order back and says why.

import { u } from "./scale.js";
import { memo, useEffect, useRef, useState } from "react";
import { announce, flash, getApi, notify } from "./actions.js";
import { host, isCompact, prefersReducedMotion, useViewport } from "./layers.js";
import { onPageChange, onTop, page } from "./page.js";
import { store, useApp } from "./store.js";
import { altHeld, onAlt, setCursor } from "./cursors.js";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp } from "./ui/icons.js";

/** One list the page shows: the units are the elements that move, in order. */
interface List {
  entry: string;
  /** The parent's block id (`""`: the page's own blocks). */
  parent: string;
  parentEl: Element;
  units: HTMLElement[];
  /** Each unit's block id. */
  ids: Map<HTMLElement, string>;
  /** The order last saved (or loaded), by id. */
  saved: string[];
  /** Laid out side by side: ← → rather than ↑ ↓. */
  across: boolean;
}

const sel = (v: string) => v.replace(/["\\]/g, "\\$&");

/** Every list on the page that can be reordered, from the content's lists. */
export function findLists(doc: Document, entry: string, lists: Record<string, string[]>, isGroup: (parent: string) => boolean): List[] {
  const out: List[] = [];
  for (const [parent, order] of Object.entries(lists)) {
    if (order.length < 2) continue;
    const scope: Element | null = parent === "" ? doc.body : doc.querySelector(`[data-block="${sel(parent)}"]`);
    if (!scope) continue;
    const els: HTMLElement[] = [];
    const ids = new Map<HTMLElement, string>();
    for (const id of order) {
      const el = scope.querySelector<HTMLElement>(`[data-block="${sel(id)}"]`);
      if (el && el.getClientRects().length > 0) {
        els.push(el);
        ids.set(el, id);
      }
    }
    // A block drawn inside its sibling (a hero's picture) isn't one of the row.
    const row = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
    if (row.length < 2) continue;
    // Drawn in the content's order, or it isn't the content's order the page shows.
    if (row.some((el, i) => i > 0 && !(row[i - 1]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))) continue;
    // The elements that move: each one's ancestor sitting directly in the row's common parent.
    let common: Element | null = row[0]!.parentElement;
    while (common && !row.every((el) => common!.contains(el) && common !== el)) common = common.parentElement;
    if (!common) continue;
    const units = row.map((el) => {
      let at: HTMLElement = el;
      while (at.parentElement && at.parentElement !== common) at = at.parentElement;
      return at;
    });
    if (new Set(units).size !== units.length) continue;
    // Only a group's items are always drawn as a list; any other list says so.
    if (!isGroup(parent)) {
      const marked = units[0]!.closest(`[data-outboard-order="${sel(parent === "" ? entry : parent)}"]`);
      if (!marked || !units.every((u) => marked.contains(u))) continue;
    }
    const unitIds = new Map<HTMLElement, string>();
    units.forEach((u, i) => unitIds.set(u, ids.get(row[i]!)!));
    const a = units[0]!.getBoundingClientRect();
    const b = units[1]!.getBoundingClientRect();
    out.push({ entry, parent, parentEl: common, units, ids: unitIds, saved: [...order], across: Math.abs(a.top - b.top) < 4 && a.left !== b.left });
  }
  return out;
}

/** The unit's name, for the tab and a screen reader: its heading, else its first words. */
function nameOf(el: HTMLElement): string {
  const h = el.querySelector("h1,h2,h3,h4,h5,h6");
  const text = (h?.textContent || el.textContent || "").replace(/\s+/g, " ").trim();
  return text.length > 40 ? `${text.slice(0, 39)}…` : text || "this";
}

/** Move `unit` to `to` among its list's units, sliding the others to their new places. */
function place(list: List, unit: HTMLElement, to: number, slide = true): boolean {
  const from = list.units.indexOf(unit);
  if (from < 0 || to < 0 || to >= list.units.length || to === from) return false;
  const before = new Map(list.units.map((el) => [el, el.getBoundingClientRect()]));
  const next = list.units.filter((el) => el !== unit);
  next.splice(to, 0, unit);
  // Into the DOM after the unit it now follows (or before the first).
  const anchor = to === 0 ? next[1]! : null;
  if (anchor) list.parentEl.insertBefore(unit, anchor);
  else next[to - 1]!.after(unit);
  list.units = next;
  if (slide && !prefersReducedMotion()) {
    for (const el of next) {
      const was = before.get(el)!;
      const now = el.getBoundingClientRect();
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      if (!dx && !dy) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 180, easing: "cubic-bezier(.2,.7,.2,1)" });
    }
  }
  return true;
}

/** Saves one list's order: one commit for one block moved, however many steps it took; anything more, a commit for each block put in place. */
async function save(list: List, moved?: string): Promise<void> {
  const now = list.units.map((el) => list.ids.get(el)!);
  const shown = (order: string[]) => order.filter((id) => now.includes(id));
  if (shown(list.saved).join("\n") === now.join("\n")) return;
  const without = (order: string[], id: string) => order.filter((x) => x !== id).join("\n");
  // The block that was moved, when moving it alone accounts for the new order; else any that does (two neighbours swapped).
  const alone = (id: string) => without(shown(list.saved), id) === without(now, id);
  const one = moved !== undefined && alone(moved) ? moved : now.find(alone);
  if (one !== undefined) {
    const i = now.indexOf(one);
    list.saved = (await getApi().moveItem(list.entry, one, i === 0 ? null : now[i - 1]!)).order;
    return;
  }
  for (let i = 0; i < now.length; i++) {
    const order = shown(list.saved);
    if (order[i] === now[i]) continue;
    list.saved = (await getApi().moveItem(list.entry, now[i]!, i === 0 ? null : now[i - 1]!)).order;
  }
}

/** Puts a list back in its saved order, as drawn. */
function restore(list: List): void {
  const want = list.saved.filter((id) => [...list.ids.values()].includes(id));
  const byId = new Map([...list.ids].map(([el, id]) => [id, el]));
  want.forEach((id, i) => {
    const el = byId.get(id)!;
    place(list, el, i);
  });
}

function MoveLayerView() {
  const mode = useApp((s) => s.mode);
  const corpus = useApp((s) => !!s.session?.corpus);
  const canEdit = useApp((s) => !!s.session?.user.can?.edit);
  const compact = isCompact(useViewport());
  const [ctx, setCtx] = useState(0);
  const [hover, setHover] = useState<{ list: List; unit: HTMLElement } | null>(null);
  const [picked, setPicked] = useState<{ list: List; unit: HTMLElement } | null>(null);
  const [dragging, setDragging] = useState(false);
  /** ⌥ is down: blocks grab from anywhere on them. */
  const [alt, setAlt] = useState(altHeld);
  useEffect(() => onAlt(setAlt), []);
  const tabRef = useRef<HTMLButtonElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const lists = useRef<List[]>([]);
  const state = useRef({ hover, picked, dragging, alt });
  state.current = { hover, picked, dragging, alt };
  const beginRef = useRef<(target: { list: List; unit: HTMLElement }, e: PointerEvent, source: EventTarget, toTop: (ev: PointerEvent) => { x: number; y: number }) => void>(() => {});
  const placeRef = useRef<() => void>(() => {});
  const stepRef = useRef<(by: number) => void>(() => {});
  const timers = useRef(new Map<List, number>());
  const lastMoved = useRef(new Map<List, string>());

  useEffect(() => onPageChange(() => setCtx((v) => v + 1)), []);

  // Saving, a beat after the last step, so a run of steps is one commit.
  const commit = (list: List, now = false, moved?: HTMLElement) => {
    clearTimeout(timers.current.get(list));
    if (moved) lastMoved.current.set(list, list.ids.get(moved)!);
    const go = () => {
      timers.current.delete(list);
      const id = lastMoved.current.get(list);
      lastMoved.current.delete(list);
      save(list, id).then(
        () => {
          const release = store.get().session?.release?.name;
          flash(`Moved · saved to ${release ? `the release “${release}”` : "the live site"}`);
        },
        (e: unknown) => {
          restore(list);
          placeRef.current();
          notify(e instanceof Error ? e.message : "Couldn’t save that move. It’s back where it was.");
        },
      );
    };
    if (now) go();
    else timers.current.set(list, window.setTimeout(go, 700));
  };

  useEffect(() => {
    if (mode !== "editing" || !corpus || !canEdit) return;
    const { doc, win } = page();
    let alive = true;
    let frame = 0;
    // The page's entries, from the fields it marks.
    const entries = new Set<string>();
    for (const el of Array.from(doc.querySelectorAll("[data-outboard-field]"))) {
      const f = el.getAttribute("data-outboard-field") ?? "";
      const at = f.indexOf("#");
      if (at > 0 && f.startsWith("pages/")) entries.add(f.slice(0, at));
    }
    void Promise.all(
      [...entries].map((entry) =>
        getApi()
          .orders(entry)
          .then(
            (r) => {
              const groups = new Set(r.groups);
              return findLists(doc, entry, r.lists, (p) => groups.has(p));
            },
            () => [] as List[],
          ),
      ),
    ).then((found) => {
      if (alive) lists.current = found.flat();
    });

    const ours = (e: Event) => e.composedPath().includes(host());
    const unitAt = (target: EventTarget | null): { list: List; unit: HTMLElement } | null => {
      const el = target instanceof Element ? target : (target as Node | null)?.parentElement ?? null;
      if (!el) return null;
      // The innermost unit holding it.
      let best: { list: List; unit: HTMLElement } | null = null;
      for (const list of lists.current)
        for (const unit of list.units) if (unit.contains(el) && (!best || best.unit.contains(unit))) best = { list, unit };
      return best;
    };

    const placeAll = () => {
      frame = 0;
      const off = page().offset();
      const { hover: h, picked: p } = state.current;
      const target = p ?? h;
      const tab = tabRef.current;
      const ring = ringRef.current;
      if (tab) {
        if (!target || !target.unit.isConnected || state.current.dragging || (state.current.alt && !p)) tab.style.display = "none";
        else {
          const r = onTop(target.unit.getBoundingClientRect(), off);
          tab.style.display = "";
          // Above its leading corner; a block as wide as the window (a section, a card on a
          // phone) has no corner to sit by, so the tab straddles its top edge at the trailing
          // end, clear of the heading that starts it.
          const wide = r.width > window.innerWidth * 0.8;
          const w = tab.offsetWidth || u(64);
          const h = tab.offsetHeight || u(24);
          const left = wide ? r.right - w - u(12) : r.left - u(2);
          const top = wide ? r.top - h / 2 : r.top - h - u(6);
          tab.style.transform = `translate(${Math.round(Math.min(Math.max(u(4), left), window.innerWidth - w - u(4)))}px, ${Math.round(Math.max(u(4), top))}px)`;
        }
      }
      if (ring) {
        const ringed = p ?? (state.current.alt ? h : null);
        const show = ringed && ringed.unit.isConnected && !state.current.dragging ? ringed.unit : null;
        if (!show) ring.style.display = "none";
        else {
          const r = onTop(show.getBoundingClientRect(), off);
          ring.style.display = "";
          ring.style.transform = `translate(${r.left - u(4)}px, ${r.top - u(4)}px)`;
          ring.style.width = `${r.width + u(8)}px`;
          ring.style.height = `${r.height + u(8)}px`;
        }
      }
      const bar = barRef.current;
      if (bar && p && p.unit.isConnected) {
        const r = onTop(p.unit.getBoundingClientRect(), off);
        const hgt = bar.offsetHeight || u(40);
        const below = r.bottom + u(10);
        const top = below + hgt > window.innerHeight - u(8) ? Math.max(u(8), Math.min(r.top - hgt - u(10), window.innerHeight - hgt - u(8))) : below;
        const left = Math.min(Math.max(u(8), r.left + r.width / 2 - bar.offsetWidth / 2), window.innerWidth - bar.offsetWidth - u(8));
        bar.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
        bar.style.visibility = "";
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(placeAll);
    };
    placeRef.current = schedule;

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || state.current.dragging || state.current.picked) return;
      if (ours(e)) return;
      const next = unitAt(doc.elementFromPoint(e.clientX, e.clientY));
      const cur = state.current.hover;
      if (next?.unit === cur?.unit) return;
      // Keep the tab while the pointer crosses from the block up to it.
      if (!next && cur) {
        const r = cur.unit.getBoundingClientRect();
        if (e.clientX >= r.left - 12 && e.clientX <= r.left + 140 && e.clientY >= r.top - 40 && e.clientY <= r.bottom) return;
      }
      setHover(next);
      schedule();
    };
    // On touch nothing hovers: the block last touched shows its tab.
    const onDown = (e: PointerEvent) => {
      if (ours(e) || state.current.dragging) return;
      const at = unitAt(e.target);
      // ⌥ and a press anywhere on a block: the drag the tab would start.
      if (e.altKey && e.button === 0 && e.pointerType === "mouse" && at) {
        e.preventDefault();
        if (state.current.picked) {
          commit(state.current.picked.list, true);
          setPicked(null);
        }
        const toTop = (ev: PointerEvent) => {
          if (win === window) return { x: ev.clientX, y: ev.clientY };
          const off = page().offset();
          return { x: off.x + ev.clientX * off.scale, y: off.y + ev.clientY * off.scale };
        };
        beginRef.current(at, e, doc, toTop);
        return;
      }
      if (state.current.picked && (!at || at.unit !== state.current.picked.unit)) {
        commit(state.current.picked.list, true);
        setPicked(null);
      }
      if (e.pointerType === "touch") setHover(at);
      schedule();
    };
    // ⌥ with an arrow, from a field or a picked block: one step.
    const onKey = (e: KeyboardEvent) => {
      const p = state.current.picked;
      if (p) {
        if (e.key === "Escape" || e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commit(p.list, true);
          setPicked(null);
          tabRef.current?.focus({ preventScroll: true });
          return;
        }
      }
      if (!e.key.startsWith("Arrow") || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (!p && (!e.altKey || !t || t.isContentEditable)) return;
      const at = p ?? unitAt(t);
      if (!at) return;
      e.preventDefault();
      e.stopPropagation();
      const by = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1;
      if (!p) {
        state.current.picked = at;
        stepRef.current(by);
        state.current.picked = null;
        t?.focus({ preventScroll: true });
      } else stepRef.current(by);
    };
    doc.addEventListener("pointermove", onMove, { capture: true, passive: true });
    win.addEventListener("pointerdown", onDown, true);
    win.addEventListener("keydown", onKey, true);
    if (win !== window) window.addEventListener("keydown", onKey, true);
    win.addEventListener("scroll", schedule, { capture: true, passive: true });
    win.addEventListener("resize", schedule);
    window.addEventListener("outboard-layout", schedule);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      placeRef.current = () => {};
      // Leaving Edit mode with a move not yet saved saves it.
      for (const [list, t] of timers.current) {
        clearTimeout(t);
        commit(list, true);
      }
      lists.current = [];
      setHover(null);
      setPicked(null);
      doc.removeEventListener("pointermove", onMove, { capture: true });
      win.removeEventListener("pointerdown", onDown, true);
      win.removeEventListener("keydown", onKey, true);
      if (win !== window) window.removeEventListener("keydown", onKey, true);
      win.removeEventListener("scroll", schedule, { capture: true });
      win.removeEventListener("resize", schedule);
      window.removeEventListener("outboard-layout", schedule);
    };
  }, [mode, ctx, corpus, canEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => placeRef.current(), [hover, picked, dragging, alt]);
  // While a block is picked or dragged, or ⌥ rings one, Edit mode's ring on the words under the pointer steps aside.
  useEffect(() => {
    const el = host();
    if (picked || dragging || (alt && hover)) el.setAttribute("data-moving", "");
    else el.removeAttribute("data-moving");
    return () => el.removeAttribute("data-moving");
  }, [picked, dragging, alt, hover]);
  // The open hand only where a drag would move something.
  useEffect(() => setCursor({ movable: mode === "editing" && !!hover }), [hover, mode]);
  useEffect(() => setCursor({ grabbing: dragging }), [dragging]);

  // One step: the picked block one place along its list.
  stepRef.current = (by: number) => {
    const p = state.current.picked;
    if (!p) return;
    const i = p.list.units.indexOf(p.unit);
    if (!place(p.list, p.unit, i + by)) return;
    const n = p.list.units.length;
    announce(`${nameOf(p.unit)}: place ${i + by + 1} of ${n}.`);
    try {
      p.unit.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    } catch {
      /* a page that won't scroll */
    }
    placeRef.current();
    commit(p.list, false, p.unit);
  };

  // A drag from the tab: the block lifts and follows the pointer; its siblings make room.
  const startDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const target = state.current.picked ?? state.current.hover;
    if (!target || e.button !== 0) return;
    const btn = e.currentTarget;
    btn.setPointerCapture(e.pointerId);
    beginDrag(target, e.nativeEvent, btn, (ev) => ({ x: ev.clientX, y: ev.clientY }));
  };

  /** A drag of `target` that started with `e`, its moves heard on `source`; `toTop` gives a move in the overlay's window. Nothing on the page moves until the drop: the block dims where it stands, a label follows the pointer and one line marks the gap it would land in. From the tab, a press without a drag picks the block; with ⌥ on the page it does nothing. */
  const beginDrag = (target: { list: List; unit: HTMLElement }, e: PointerEvent, source: EventTarget, toTop: (ev: PointerEvent) => { x: number; y: number }) => {
    const fromTab = source instanceof HTMLButtonElement;
    const { doc, win } = page();
    const { list, unit } = target;
    const start = toTop(e);
    const from = list.units.indexOf(unit);
    let last = start;
    let moved = false;
    let frame = 0;
    let to = from;
    let across = list.across;
    let zoom: Zoom | null = null;
    let opacity = "";
    const onPage = (at: { x: number; y: number }) => {
      const off = page().offset();
      return { x: (at.x - off.x) / off.scale, y: (at.y - off.y) / off.scale };
    };
    const lift = () => {
      moved = true;
      setDragging(true);
      setPicked(null);
      const rects = list.units.map((el) => el.getBoundingClientRect());
      across = isAcross(rects);
      opacity = unit.style.opacity;
      unit.style.opacity = "0.35";
      const chip = chipRef.current;
      if (chip) {
        chip.lastElementChild!.textContent = nameOf(unit);
        chip.style.display = "";
      }
      // A list taller than the window is seen whole while one of its blocks moves.
      if (!across && rects[rects.length - 1]!.bottom - rects[0]!.top > win.innerHeight) zoom = zoomOut(doc, win, onPage(start).y);
      frame = requestAnimationFrame(tick);
    };
    // Each frame, moving or not: the page scrolls near an edge, and the line and the label follow.
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const { x, y } = onPage(last);
      const edge = 60;
      const by = y < edge ? -Math.ceil((edge - y) / 5) : y > win.innerHeight - edge ? Math.ceil((y - (win.innerHeight - edge)) / 5) : 0;
      if (by) {
        const max = zoom ? zoom.max : Infinity;
        const next = Math.max(0, Math.min(max, win.scrollY + Math.max(-14, Math.min(14, by))));
        if (next !== win.scrollY) win.scrollTo(0, next);
      }
      const rects = list.units.map((el) => el.getBoundingClientRect());
      const gap = nearestGap(rects, across, x, y);
      to = gap.index > from ? gap.index - 1 : gap.index;
      const off = page().offset();
      const chip = chipRef.current;
      if (chip) chip.style.transform = `translate(${Math.round(Math.min(last.x + u(14), window.innerWidth - chip.offsetWidth - u(4)))}px, ${Math.round(Math.min(last.y + u(12), window.innerHeight - chip.offsetHeight - u(4)))}px)`;
      const slot = slotRef.current;
      if (slot) {
        const r = onTop(rects[from]!, off);
        slot.style.display = "";
        slot.style.transform = `translate(${r.left}px, ${r.top}px)`;
        slot.style.width = `${r.width}px`;
        slot.style.height = `${r.height}px`;
      }
      const line = lineRef.current;
      if (!line) return;
      if (to === from) {
        line.style.display = "none";
        return;
      }
      const w = u(3);
      const r = across ? onTop({ left: gap.at, top: gap.lo, width: 0, height: gap.hi - gap.lo }, off) : onTop({ left: gap.lo, top: gap.at, width: gap.hi - gap.lo, height: 0 }, off);
      line.style.display = "";
      line.style.transform = across ? `translate(${Math.round(r.left - w / 2)}px, ${Math.round(r.top)}px)` : `translate(${Math.round(r.left)}px, ${Math.round(Math.max(off.y + u(2), Math.min(r.top - w / 2, window.innerHeight - w - u(2))))}px)`;
      line.style.width = across ? `${w}px` : `${Math.round(r.width)}px`;
      line.style.height = across ? `${Math.round(r.height)}px` : `${w}px`;
    };
    const onMove = (raw: Event) => {
      const ev = raw as PointerEvent;
      if (ev.pointerId !== e.pointerId) return;
      last = toTop(ev);
      if (!moved && Math.hypot(last.x - start.x, last.y - start.y) >= 5) lift();
    };
    const wins = win === window ? [window] : [window, win];
    const finish = (drop: boolean) => {
      source.removeEventListener("pointermove", onMove, true);
      source.removeEventListener("pointerup", end, true);
      source.removeEventListener("pointercancel", cancel, true);
      for (const w of wins) w.removeEventListener("keydown", onEscape, true);
      if (!moved) {
        if (!fromTab || !drop) return;
        // A press without a drag picks the block: arrows and the bar step it.
        setPicked(target);
        setHover(null);
        announce(`${nameOf(unit)} picked. Arrow keys move it, Return puts it down.`);
        return;
      }
      cancelAnimationFrame(frame);
      unit.style.opacity = opacity;
      for (const ref of [slotRef, lineRef, chipRef]) if (ref.current) ref.current.style.display = "none";
      const change = drop && to !== from;
      const zoomed = !!zoom;
      zoom?.undo(!change);
      zoom = null;
      setDragging(false);
      setHover(target);
      if (!change) {
        if (!drop) announce(`${nameOf(unit)} is back where it was.`);
        return;
      }
      // From the shrunk page there is nowhere to slide from: the block is put in place and brought to the middle of the window.
      place(list, unit, to, !zoomed);
      if (zoomed) {
        try {
          unit.scrollIntoView({ block: unit.getBoundingClientRect().height > win.innerHeight ? "start" : "center", behavior: "instant" });
        } catch {
          /* a page that won't scroll */
        }
      }
      if (!prefersReducedMotion()) unit.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
      announce(`${nameOf(unit)}: place ${to + 1} of ${list.units.length}.`);
      commit(list, true, unit);
    };
    const end = (raw: Event) => {
      if ((raw as PointerEvent).pointerId === e.pointerId) finish(true);
    };
    const cancel = (raw: Event) => {
      if ((raw as PointerEvent).pointerId === e.pointerId) finish(false);
    };
    const onEscape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    source.addEventListener("pointermove", onMove, true);
    source.addEventListener("pointerup", end, true);
    source.addEventListener("pointercancel", cancel, true);
    for (const w of wins) w.addEventListener("keydown", onEscape, true);
  };
  beginRef.current = beginDrag;

  if (mode !== "editing" || !corpus || !canEdit) return null;
  const target = picked ?? hover;
  const across = !!target?.list.across;
  const Prev = across ? ArrowLeft : ChevronUp;
  const Next = across ? ArrowRight : ChevronDown;
  const name = target ? nameOf(target.unit) : "";
  return (
    <>
      <div ref={slotRef} className="move-slot" style={{ display: "none" }} aria-hidden="true" />
      <div ref={lineRef} className="move-line" style={{ display: "none" }} aria-hidden="true" />
      <div ref={chipRef} className="move-chip" style={{ display: "none" }} aria-hidden="true">
        <Grip />
        <span />
      </div>
      <div ref={ringRef} className="hover move-ring" style={{ display: "none" }} aria-hidden="true" />
      <button
        ref={tabRef}
        type="button"
        className={`move-tab${picked ? " is-on" : ""}`}
        style={{ display: "none" }}
        aria-label={`Move ${name}`}
        aria-pressed={!!picked}
        onPointerDown={startDrag}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (picked) {
              commit(picked.list, true);
              setPicked(null);
            } else if (target) setPicked(target);
          }
        }}
      >
        <Grip />
        <span>Move</span>
      </button>
      {picked && (
        <div ref={barRef} className={`edit-bar move-bar${compact ? " is-compact" : ""}`} style={{ visibility: "hidden" }} role="group" aria-label={`Move ${name}`}>
          <button type="button" className="btn btn--sm move-bar__step" aria-label={across ? "Move left" : "Move up"} disabled={picked.list.units.indexOf(picked.unit) === 0} onClick={() => stepRef.current(-1)}>
            <Prev size={14} />
          </button>
          <button type="button" className="btn btn--sm move-bar__step" aria-label={across ? "Move right" : "Move down"} disabled={picked.list.units.indexOf(picked.unit) === picked.list.units.length - 1} onClick={() => stepRef.current(1)}>
            <Next size={14} />
          </button>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={() => {
              commit(picked.list, true);
              setPicked(null);
            }}
          >
            Done
          </button>
        </div>
      )}
    </>
  );
}

/** The six dots that say a thing can be dragged. */
const Grip = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="9" cy="5" r="1.7" />
    <circle cx="15" cy="5" r="1.7" />
    <circle cx="9" cy="12" r="1.7" />
    <circle cx="15" cy="12" r="1.7" />
    <circle cx="9" cy="19" r="1.7" />
    <circle cx="15" cy="19" r="1.7" />
  </svg>
);

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Laid out side by side, as drawn now: the first two share a row. */
export const isAcross = (rects: Box[]): boolean => rects.length > 1 && Math.abs(rects[0]!.top - rects[1]!.top) < 4 && rects[0]!.left !== rects[1]!.left;

/** The gap among a list's boxes nearest a point: `index` is the box it sits before (the list's length: after the last), `at` where its line is drawn along the list's direction, `lo` to `hi` the line's reach across it. A row that wraps has a gap at the end of one row and the start of the next. */
export function nearestGap(rects: Box[], across: boolean, x: number, y: number): { index: number; at: number; lo: number; hi: number } {
  let best = { index: 0, at: 0, lo: 0, hi: 0 };
  let near = Infinity;
  const tryGap = (index: number, at: number, r: Box) => {
    const lo = across ? r.top : r.left;
    const hi = across ? r.bottom : r.right;
    // Along the list, how far the point is from the gap; across a row, also how far off that row it is.
    const d = across ? Math.hypot(x - at, Math.max(lo - y, 0, y - hi)) : Math.abs(y - at);
    if (d < near) {
      near = d;
      best = { index, at, lo, hi };
    }
  };
  for (let i = 0; i <= rects.length; i++) {
    const a = rects[i - 1];
    const b = rects[i];
    if (!across) tryGap(i, a && b ? (a.bottom + b.top) / 2 : b ? b.top : a!.bottom, (b ?? a)!);
    else if (a && b && Math.abs(a.top - b.top) < 4) tryGap(i, (a.right + b.left) / 2, b);
    else {
      // Where the row wraps, the same place in the order is the end of one row and the start of the next.
      if (a) tryGap(i, a.right + 6, a);
      if (b) tryGap(i, b.left - 6, b);
    }
  }
  return best;
}

interface Zoom {
  /** The furthest the page scrolls while it is shrunk. */
  max: number;
  /** Back to full size; `back` returns the page to where it was scrolled. */
  undo(back: boolean): void;
}

/** Shrinks the page about its top so a long list is seen whole (or as much of it as stays legible), keeping what was under the pointer near it. Everything in the body shrinks but the overlay's own element; null when the page already fits. */
export function zoomOut(doc: Document, win: Window, pointerY: number): Zoom | null {
  const height = doc.documentElement.scrollHeight;
  const vh = win.innerHeight;
  const z = Math.max(0.35, vh / height);
  if (z > 0.9) return null;
  const scrolled = win.scrollY;
  const cx = doc.documentElement.clientWidth / 2;
  const parts: { el: HTMLElement; transform: string; origin: string; transition: string }[] = [];
  for (const el of Array.from(doc.body.children)) {
    if (!(el instanceof HTMLElement) || el === host() || el.getClientRects().length === 0) continue;
    // What is pinned to the window stays as it is.
    if (getComputedStyle(el).position === "fixed") continue;
    const r = el.getBoundingClientRect();
    parts.push({ el, transform: el.style.transform, origin: el.style.transformOrigin, transition: el.style.transition });
    el.style.transformOrigin = `${cx - r.left}px ${-(r.top + scrolled)}px`;
    if (!prefersReducedMotion()) el.style.transition = "transform 160ms cubic-bezier(.2,.7,.2,1)";
    el.style.transform = `scale(${z})`;
  }
  if (!parts.length) return null;
  const max = Math.max(0, height * z - vh);
  win.scrollTo(0, Math.max(0, Math.min(max, (scrolled + pointerY) * z - pointerY)));
  return {
    max,
    undo(back) {
      for (const p of parts) {
        p.el.style.transition = "none";
        p.el.style.transform = p.transform;
        p.el.style.transformOrigin = p.origin;
        void p.el.offsetWidth;
        p.el.style.transition = p.transition;
      }
      if (back) win.scrollTo(0, scrolled);
    },
  };
}

/** Its own store reads draw it, not the app's. */
export const MoveLayer = memo(MoveLayerView);
