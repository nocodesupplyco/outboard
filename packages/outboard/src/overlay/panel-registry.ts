// The dock's panels as a list: each tool on the pill and the panel it
// opens — its button, the views it owns, its head, its find bar and its body —
// is one entry here, in the pill's order. Outboard's own five (Chat, Content,
// Search, Inbox, Settings) are registered by builtin-panels.tsx, the same way
// a site's own panel will be (docs/outboard/contracts.md › The overlay's
// pieces). Nothing here renders: the pill and the sidebar read the list.

import type { ComponentType, ReactNode } from "react";
import { useMemo } from "react";
import { store, useApp, type State, type View } from "./store.js";

/** What a panel's body is drawn with: the sidebar's layout, for the bodies that change with it. */
export interface PanelBodyProps {
  view: View;
  layout: "split" | "floating" | "sheet";
  splitPossible: boolean;
}

export interface PanelDef {
  /** Its handle: `chat`, `content`, `search`, `inbox`, `settings`, or a site's own. */
  id: string;
  /** Its name, for the panel's accessible label. */
  label: string;
  /** The pill's icon. */
  icon: () => ReactNode;
  /** The pill button's tip and label; a hook, so it may read the store. `open`: this panel is showing; `name`: the name it shows by. */
  useTip?: (open: boolean, name: string) => string;
  /** A count on the pill's button (0 shows none); a hook. */
  useBadge?: () => number;
  /** A chord that opens it, for `aria-keyshortcuts` (Search's ⌘K). */
  keys?: string;
  /** Its one key: a capital letter or a sign, pressed alone outside a field, as the modes have C, E and Q. */
  key?: string;
  /** Left off the pill on a phone, where the dock has room for four tools. */
  wideOnly?: boolean;
  /** The view kinds it shows: an open view of one of these lifts its button. */
  owns: readonly View["kind"][];
  /** Of those, the views that are its own, where several panels share a kind (a site's tabs). */
  match?: (view: View) => boolean;
  /** The view its button opens, from the one showing now. */
  open: (current: View, ownsNow: boolean) => View;
  /** What the store takes beside the view when it opens (Search's palette). */
  opening?: Partial<State>;
  /** Run once it is open (the Inbox marks itself seen). */
  onOpen?: () => void;
  /** The view where the panel's own head shows: its top level, not a thread, an entry or a sub-page. */
  isHome: (view: View) => boolean;
  /** The head's title, when the panel is home; a hook. `name`: the name it shows by. */
  useTitle?: (name: string) => ReactNode;
  /** A count beside the title, in mono; a hook. */
  useCount?: () => string;
  /** Icons in the head beside Close. */
  Tools?: ComponentType;
  /** The search bar under the head, and which query it edits. */
  find?: { placeholder: string; label: string; query: "query" | "pageQuery" | "alertQuery" };
  /** Escape closes the panel from these views (a panel with a head of its own handles its own). */
  escapeCloses?: (view: View) => boolean;
  /** What fills the panel for a view it owns. */
  Body: ComponentType<PanelBodyProps>;
}

const list: PanelDef[] = [];

/** Add a panel, at the end of the pill or before the one named; a second with the same id replaces the first. */
export function registerPanel(def: PanelDef, before?: string): void {
  const at = list.findIndex((p) => p.id === def.id);
  // One registered again (an ejected piece) takes its place, unless told where.
  if (at >= 0 && !before) list[at] = def;
  else {
    if (at >= 0) list.splice(at, 1);
    const i = before ? list.findIndex((p) => p.id === before) : -1;
    if (i >= 0) list.splice(i, 0, def);
    else list.push(def);
  }
  // One added after the overlay drew (a site's own) is drawn too.
  store.set({ panelsAt: store.get().panelsAt + 1 });
}

/** Every panel, in the pill's order. */
export function panels(): readonly PanelDef[] {
  return list;
}

export function panelById(id: string): PanelDef | undefined {
  return list.find((p) => p.id === id);
}

type Tabs = NonNullable<NonNullable<State["session"]>["ui"]>["tabs"];

export function tabsOf(tabs: Tabs | undefined): { panel: PanelDef; label: string }[] {
  if (!tabs) return list.map((panel) => ({ panel, label: panel.label }));
  return tabs.flatMap((t) => {
    const panel = panelById(t.show);
    return panel ? [{ panel, label: t.label ?? panel.label }] : [];
  });
}

/** The pill's tabs: outboard.json's `ui.tabs` in its order, each panel with the name it shows by; every panel when unset. */
export function useTabs(): { panel: PanelDef; label: string }[] {
  const tabs = useApp((s) => s.session?.ui?.tabs);
  const at = useApp((s) => s.panelsAt);
  return useMemo(() => tabsOf(tabs), [tabs, at]);
}

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The keys the page already answers to: the modes (C, E, Q, app.tsx) and Search's slash. A tab can't take one. */
export const TAKEN_KEYS = new Set(["C", "E", "Q", "/"]);

/**
 * A tab's shortcut: one key and no modifier, as the modes have
 * theirs, so one hand reaches it and it never meets the browser's ⌘ keys;
 * in a field it types. A panel that names a chord (Search's ⌘K) shows that.
 */
export function shortcutOf(panel: PanelDef): { label: string; aria: string } | null {
  if (panel.keys?.includes("Meta+K")) return { label: MAC ? "⌘K" : "Ctrl+K", aria: panel.keys };
  if (!panel.key) return null;
  return { label: panel.key, aria: panel.key === "," ? "Comma" : panel.key };
}

/** A tab's key, from anywhere but a field, a dialog or Edit mode (as the mode keys): its panel, and Chat's box focused. */
export function onTabKey(e: KeyboardEvent, toggle: (id: string) => void, focusChat: () => void): void {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.isComposing) return;
  const s = store.get();
  if (!s.session || s.modal || s.draft?.open || s.mode === "editing") return;
  const target = e.composedPath()[0];
  if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
  const key = e.key.length === 1 ? e.key.toUpperCase() : "";
  if (!key) return;
  const tabs = tabsOf(s.session.ui?.tabs);
  const tab = key === "/" ? tabs.find((t) => t.panel.id === "search") : tabs.find((t) => t.panel.key === key);
  if (!tab) return;
  e.preventDefault();
  const showing = s.sidebarOpen && panelFor(s.view)?.id === tab.panel.id;
  // Chat's key always lands in its box: open it if it isn't, and focus the box either way.
  if (tab.panel.id === "chat") {
    if (!showing) toggle("chat");
    focusChat();
    return;
  }
  // Search's slash only opens it; ⌘K toggles.
  if (key === "/" && showing) return;
  toggle(tab.panel.id);
}
/** A phone's pill holds four tools. */
export const COMPACT_TOOLS = 4;

/** The pill's tabs as drawn: on a phone, what fits — Search never, and past four
 *  tools the first three and Settings — and the rest, which Settings lists there. */
export function usePill(compact: boolean): { shown: { panel: PanelDef; label: string }[]; over: { panel: PanelDef; label: string }[] } {
  const tabs = useTabs();
  return useMemo(() => {
    if (!compact) return { shown: tabs, over: [] };
    const fits = tabs.filter((t) => !t.panel.wideOnly);
    if (fits.length <= COMPACT_TOOLS) return { shown: fits, over: tabs.filter((t) => t.panel.wideOnly) };
    const settings = fits.find((t) => t.panel.id === "settings");
    const shown = [...fits.filter((t) => t !== settings).slice(0, settings ? COMPACT_TOOLS - 1 : COMPACT_TOOLS), ...(settings ? [settings] : [])];
    return { shown, over: tabs.filter((t) => !shown.includes(t)) };
  }, [tabs, compact]);
}

/** The name a panel shows by: outboard.json's label for its tab, else its own. */
export function useTabLabel(id: string): string {
  const label = useApp((s) => s.session?.ui?.tabs?.find((t) => t.show === id)?.label);
  return label ?? panelById(id)?.label ?? id;
}

/** The panel a view belongs to; a release's review and Past releases belong to none. */
export function panelFor(view: View): PanelDef | null {
  return list.find((p) => p.owns.includes(view.kind) && (!p.match || p.match(view))) ?? null;
}
