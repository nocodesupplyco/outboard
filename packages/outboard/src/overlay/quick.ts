// An agent's quick change, shown at once: when an agent's
// reply carries the change its quick turn made — a block taken out or
// moved among its siblings, a line's new words — the page on screen shows
// it the moment the reply arrives, as a person's own move does,
// before any reload or build. The site's own elements are moved, hidden or
// reworded; nothing is drawn in their place. Each change is shown once per
// page load, and only one made after the page loaded: an older one is
// already in the page.

import type { QuickChange, Thread } from "../server/types.js";
import { prefersReducedMotion } from "./layers.js";

const loadedAt = Date.now();
const shown = new Set<string>();
/** Entries whose change this page already shows, until the live layer has counted it. */
const onPage = new Set<string>();

/** Whether the page already shows an agent's quick change to this entry
 *  that the live layer hasn't counted yet — asked once per change:
 *  the answer is used up, so a later change by someone else isn't taken
 *  for it. */
export function takeShown(entry: string): boolean {
  return onPage.delete(entry);
}

const sel = (v: string) => v.replace(/["\\]/g, "\\$&");

/** The element that stands for a block among its siblings: its own, or the
 *  ancestor that sits beside theirs (a card's grid cell). */
function unitOf(doc: Document, id: string, sibling?: string): HTMLElement | null {
  const el = doc.querySelector<HTMLElement>(`[data-block="${sel(id)}"]`);
  if (!el || !sibling) return el;
  const other = doc.querySelector<HTMLElement>(`[data-block="${sel(sibling)}"]`);
  if (!other) return el;
  let common: Element | null = el.parentElement;
  while (common && !common.contains(other)) common = common.parentElement;
  if (!common) return el;
  let at: HTMLElement = el;
  while (at.parentElement && at.parentElement !== common) at = at.parentElement;
  return at;
}

/** A block's whole place in its row (a grid's cell): up to the element that also holds another block, or is one. */
function cellOf(doc: Document, block: HTMLElement): HTMLElement {
  let el = block;
  while (el.parentElement && el.parentElement !== doc.body && !el.parentElement.hasAttribute("data-block") && ![...el.parentElement.querySelectorAll("[data-block]")].some((o) => !el.contains(o))) el = el.parentElement;
  return el;
}

function fadeOut(el: HTMLElement): void {
  const finish = () => {
    el.hidden = true;
    el.style.display = "none";
  };
  if (prefersReducedMotion() || typeof el.animate !== "function") finish();
  else el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out" }).finished.then(finish, finish);
}

/** Show one change on the page; false when the page doesn't draw the block. */
export function showChange(doc: Document, change: QuickChange, siblings?: string[]): boolean {
  if (change.kind === "edit") {
    // A block's lines as edited: the words of each that changed,
    // where an element shows that line and nothing else; each taken out.
    // The live layer swaps in the rest when it reads the change,
    // so this never stands for the whole of it.
    const fieldEls = (key: string) => [...doc.querySelectorAll<HTMLElement>(`[data-outboard-field="${sel(`${change.entry}#${change.id}.${key}`)}"]`)];
    for (const [key, words] of Object.entries(change.set ?? {})) for (const el of fieldEls(key)) if (el.childElementCount === 0 && el.textContent !== words) el.textContent = words;
    for (const key of change.drop ?? []) for (const el of fieldEls(key)) fadeOut(el);
    return false;
  }
  if (change.kind === "remove" && change.field !== undefined) {
    // One line of a block: each element that shows the field.
    const els = [...doc.querySelectorAll<HTMLElement>(`[data-outboard-field="${sel(`${change.entry}#${change.id}.${change.field}`)}"]`)];
    for (const el of els) fadeOut(el);
    return els.length > 0;
  }
  if (change.kind === "remove") {
    const block = doc.querySelector<HTMLElement>(`[data-block="${sel(change.id)}"]`);
    if (!block) return false;
    fadeOut(cellOf(doc, block));
    return true;
  }
  const neighbour = change.after ?? siblings?.find((s) => s !== change.id);
  const own = doc.querySelector<HTMLElement>(`[data-block="${sel(change.id)}"]`);
  // With no neighbour named (first, and the siblings unknown), its place in the row is its cell.
  const unit = neighbour || !own ? unitOf(doc, change.id, neighbour) : cellOf(doc, own);
  if (!unit) return false;
  if (change.after === null || change.after === undefined) {
    // First: before the first sibling the page draws; unnamed, the first beside it that holds a block.
    const first = siblings
      ? siblings.map((s) => (s === change.id ? null : unitOf(doc, s, change.id))).find((e): e is HTMLElement => !!e && e.parentElement === unit.parentElement)
      : [...(unit.parentElement?.children ?? [])].find((e): e is HTMLElement => e !== unit && e instanceof HTMLElement && (e.hasAttribute("data-block") || !!e.querySelector("[data-block]")));
    if (!first) return false;
    if (!(first.compareDocumentPosition(unit) & Node.DOCUMENT_POSITION_FOLLOWING)) return true;
    first.before(unit);
  } else {
    const after = unitOf(doc, change.after, change.id);
    if (!after || after.parentElement !== unit.parentElement) return false;
    after.after(unit);
  }
  if (!prefersReducedMotion() && typeof unit.animate === "function") unit.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
  return true;
}

/** Changes shown ahead of their reply, by thread: the reply's own isn't shown again. */
const ahead = new Map<string, string>();

/** Every change in these threads not yet shown on this page: show it, once. */
export function showChanges(threads: Thread[], doc: Document = document): void {
  for (const t of threads) {
    // What the agent's quick turn made, before its commit.
    if (t.coming && !ahead.has(t.id)) {
      ahead.set(t.id, JSON.stringify(t.coming));
      if (showChange(doc, t.coming)) onPage.add(t.coming.entry);
    }
    for (const c of t.comments) {
      if (!c.change) continue;
      const key = `${t.id}/${c.id}`;
      if (shown.has(key)) continue;
      shown.add(key);
      if (ahead.get(t.id) === JSON.stringify(c.change)) continue;
      if (Date.parse(c.at) < loadedAt) continue;
      if (showChange(doc, c.change)) onPage.add(c.change.entry);
    }
  }
}
