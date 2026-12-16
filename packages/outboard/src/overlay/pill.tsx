// The pill, along the dock's bottom edge (design-brief §3a): a toolbar, not a
// tab bar. Two groups — the mode control [Comment │ ▾], lifted, and the tools
// [chat, content, search, inbox, settings] sitting straight
// on the dock. The mode button is a toggle ("Comment" ↔ "Commenting", "Edit" ↔ "Editing":
// aria-pressed; on, the whole control fills) of the mode last chosen from ▾,
// a pop-up of the modes with the current one checked and each one's key.
// Edit needs a role that edits; QA… opens its check above the pill (qa.tsx)
// — a one-off action, so it sits apart from the modes. Unavailable entries
// are listed dimmed (menus.md › "Show people when a menu item is
// unavailable"). Chat, content, search (⌘K), inbox and settings
// each open their panel in the dock; the open one is lifted, and pressing it
// again closes the panel. The device preview is a toggle.
// Tools the dock has no width for fold into a last ⋯ button, a menu of the
// rest; they come back as the dock widens.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { notifications, openCanvas, panelOf, setMode, showDevice, togglePanel } from "./actions.js";
import { useIndex } from "./content.js";
import { useReleasePages } from "./release-pages.js";
import { activeInside, isCompact, useCoarse, useViewport } from "./layers.js";
import { shortcutOf, usePill, type PanelDef } from "./panel-registry.js";
import { store, useApp } from "./store.js";
import { CanvasIcon, ChevronDown, CommentAdd, DesktopIcon, More, Pencil, PhoneIcon } from "./ui/icons.js";
import { useTheme, useThemeSettings } from "./themes/index.js";
import { QaPopover } from "./qa.js";
import { Menu, Tip } from "./ui/primitives.js";
import type { Notification } from "../server/types.js";

/** The mode keys, shown in the menu and taken on the page (app.tsx). */
export const MODE_KEYS = { commenting: "C", editing: "E", qa: "Q" } as const;

/** What the dock's menus line up with: the closed dock's own edge, as the gallery has them; open, the dock fills the screen's height, so the trigger itself. */
export function dockBox(trigger: RefObject<HTMLElement | null>, open: RefObject<HTMLElement | null> = trigger): RefObject<HTMLElement | null> {
  return {
    get current() {
      const dock = trigger.current?.closest<HTMLElement>(".dock");
      // A shape that is the whole closed dock (the Dial's ring too) lines its menus up with itself.
      return dock?.matches(".dock--closed, .dial") ? dock : (open.current ?? trigger.current);
    },
  };
}

export function useUnread(): { items: Notification[]; unread: number } {
  const threads = useApp((s) => s.threads);
  const mainThreads = useApp((s) => s.mainThreads);
  const session = useApp((s) => s.session);
  const seen = useApp((s) => s.seen);
  const read = useApp((s) => s.read);
  const muted = useApp((s) => s.session?.user.muted);
  const items = useMemo(() => notifications(), [threads, mainThreads, session, muted]); // eslint-disable-line react-hooks/exhaustive-deps
  return { items, unread: items.filter((n) => n.at > seen && !read.includes(n.id)).length };
}

/** Which of the pill's groups to draw (themes): all of them, as the dock has them; or, where a theme
 *  sets them apart (Capsule's islands), the mode alone or the view and tools alone. */
export type PillPart = "all" | "mode" | "tools";

/** Where the dock's menus open from the pill: away from the edge the theme's dock stands at. */
export function useMenuSide(): "top" | "bottom" | "left" | "right" {
  const theme = useTheme();
  const set = useThemeSettings();
  const compact = isCompact(useViewport());
  // A phone's rail stands at the thumb's side, low on the right; with a panel open its pill is the sheet's row.
  if (compact) return theme.layout === "rail" ? "left" : "top";
  if (theme.layout === "rail") return set.edge === "right" ? "left" : set.edge === "bottom" ? "top" : "right";
  if (theme.layout === "bar") return set.edge === "bottom" ? "top" : "bottom";
  if (theme.layout === "dial") return "top";
  return "top";
}

export function Pill({ part = "all" }: { part?: PillPart }) {
  const mode = useApp((s) => s.mode);
  const popover = useApp((s) => s.popover);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const view = useApp((s) => s.view);
  const session = useApp((s) => s.session);
  const chevron = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const pillRow = useRef<HTMLDivElement>(null);
  const modeChoice = useApp((s) => s.modeChoice);
  const side = useMenuSide();
  const theme = useTheme();
  const labelled = theme.labels === "always";
  const seg = theme.layout === "bar";
  const on = mode !== "idle";
  const editing = modeChoice === "editing";
  // Every site can be edited in place: corpus fields, or a page's own words.
  const canEdit = !!session?.user.can?.edit;
  const canQa = !!session && session.user.can?.agent !== "none";
  // A phone's dock has no room for a fifth tool: Search opens from Settings there, which
  // stays lifted over it, and each panel has its own search.
  // Past four tools a phone's pill keeps the first three and Settings, which lists the rest.
  const compact = isCompact(useViewport());
  const shown = sidebarOpen ? panelOf(view) : null;
  const labels = editing ? ["Edit", "Editing"] : ["Comment", "Commenting"];
  const { shown: tabs, over } = usePill(compact);
  const keyOf = shortcutOf;
  const panel = shown && over.some((t) => t.panel.id === shown) ? "settings" : shown;
  // What the row has width for: every tool, or all but the last few and a ⋯ for them.
  const fit = useToolsFit(pillRow, tabs.length, labelled);
  const inRow = fit >= tabs.length ? tabs : tabs.slice(0, Math.max(0, fit - 1));
  const folded = tabs.slice(inRow.length);

  return (
    <div
      ref={pillRow}
      className={`pill${part !== "all" ? ` pill--${part}` : ""}`}
      role="toolbar"
      aria-label="Outboard"
      onKeyDown={(e) => {
        // A toolbar moves focus between its controls with the arrow keys.
        // A pill laid on its side (Rail) moves with Up and Down as well.
        const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!next) return;
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button"));
        const i = items.indexOf(activeInside() as HTMLElement);
        if (i < 0) return;
        e.preventDefault();
        items[(i + next + items.length) % items.length]!.focus();
      }}
    >
      {/* The mode and the view together: one group, which a theme may lift as a card of its own (Rail). */}
      <div className="pill__lead">
      {part !== "tools" && seg && (
        // Banner (themes): the modes side by side, each a press away; the one that is on pressed again turns it off.
        <div ref={group} className="pill__seg" role="group" aria-label="Mode">
          <button type="button" className={`pill__segbtn${on && !editing ? " is-on" : ""}`} aria-pressed={on && !editing} aria-keyshortcuts={MODE_KEYS.commenting} onClick={() => setMode(on && !editing ? "idle" : "commenting")}>
            Comment
            <kbd className="pill__key mono" aria-hidden="true">{MODE_KEYS.commenting}</kbd>
          </button>
          <button type="button" className={`pill__segbtn${on && editing ? " is-on" : ""}`} aria-pressed={on && editing} disabled={!canEdit} aria-keyshortcuts={MODE_KEYS.editing} onClick={() => setMode(on && editing ? "idle" : "editing")}>
            Edit
            <kbd className="pill__key mono" aria-hidden="true">{MODE_KEYS.editing}</kbd>
          </button>
          <button ref={chevron} type="button" className={`pill__segbtn${popover === "qa" ? " is-open" : ""}`} aria-haspopup="dialog" aria-expanded={popover === "qa"} disabled={!canQa} aria-keyshortcuts={MODE_KEYS.qa} onClick={() => store.set({ popover: popover === "qa" ? null : "qa" })}>
            QA
            <kbd className="pill__key mono" aria-hidden="true">{MODE_KEYS.qa}</kbd>
          </button>
        </div>
      )}
      {part !== "tools" && !seg && (
      <div ref={group} className={`pill__group${on ? " is-on" : ""}`}>
        <button type="button" className="pill__mode" aria-pressed={on} onClick={() => setMode(on ? "idle" : modeChoice)} aria-keyshortcuts={editing ? MODE_KEYS.editing : MODE_KEYS.commenting} aria-label={on ? labels[1] : labels[0]}>
          {/* A theme that draws the mode as an icon (Rail, Dial) shows this in place of the words. */}
          <span className="pill__icon" aria-hidden="true">
            {editing ? <Pencil /> : <CommentAdd />}
          </span>
          {/* Both words share one cell, so the button keeps its width either way. */}
          <span className="pill__label">
            <span className={on ? "" : "is-shown"} aria-hidden={on}>
              {labels[0]}
            </span>
            <span className={on ? "is-shown" : ""} aria-hidden={!on}>
              {labels[1]}
            </span>
          </span>
        </button>
        <Tip text="Choose a mode">
          {(tip) => (
            <button
              {...tip}
              ref={(el) => {
                chevron.current = el;
                tip.ref(el);
              }}
              type="button"
              className="pill__chev"
              aria-haspopup="menu"
              aria-expanded={popover === "mode"}
              onClick={() => store.set({ popover: popover === "mode" ? null : "mode" })}
            >
              <ChevronDown size={12} />
            </button>
          )}
        </Tip>
      </div>
      )}
      {part === "all" && <span className="pill__sep" aria-hidden="true" />}
      {part !== "mode" && <ViewMenu side={side} labelled={labelled} />}
      </div>
      {part !== "mode" && (
        <>
          <div className="pill__tools">
            {inRow.map(({ panel: p, label }) => (
              <PanelTool key={p.id} panel={p} label={label} open={panel === p.id} shortcut={keyOf(p)} labelled={labelled} />
            ))}
            {folded.length > 0 && <FoldedTools tools={folded} open={panel} row={pillRow} keyOf={keyOf} side={side} />}
          </div>
        </>
      )}
      {part !== "tools" && (
        <>
      <Menu
        open={popover === "mode"}
        onClose={() => {
          store.set({ popover: null });
          chevron.current?.focus({ preventScroll: true });
        }}
        anchor={group}
        box={dockBox(group, pillRow)}
        gap={8}
        returnFocus={false}
        prefer={side}
        align="start"
        label="Mode"
        items={[
          { kind: "label", label: "Mode" },
          {
            kind: "card",
            items: [
              // A drag marks out an area: said where commenting starts (HIG › Gestures).
              { label: "Comment", checked: !editing, onSelect: () => setMode("commenting"), hint: MODE_KEYS.commenting },
              { label: "Edit", checked: editing, disabled: !canEdit, onSelect: () => setMode("editing"), hint: canEdit ? MODE_KEYS.editing : "Not for your role" },
            ],
          },
          // A one-off action, on the shell below the modes.
          { label: "QA…", disabled: !canQa, onSelect: () => store.set({ popover: "qa" }), hint: canQa ? MODE_KEYS.qa : "Not for your role" },
        ]}
      />
          {popover === "qa" && <QaPopover anchor={chevron} />}
        </>
      )}
    </div>
  );
}

/** One panel's button on the pill: its own hooks for its tip and count, under the name outboard.json gives it. */
export function PanelTool({ panel, label: name, open, shortcut, labelled }: { panel: PanelDef; label: string; open: boolean; shortcut: { label: string; aria: string } | null; labelled: boolean }) {
  // A tab renamed in outboard.json is its name, with the panel's count after it as its own tip has it, and its shortcut in brackets.
  const own = panel.useTip?.(open, name) ?? name;
  const tip = shortcut ? `${own} (${shortcut.label})` : own;
  const badge = panel.useBadge?.() ?? 0;
  return (
    <Tip text={tip}>
      {(tip) => (
        <button {...tip} type="button" className={`pill__btn${open ? " is-active" : ""}${labelled ? " pill__btn--labelled" : ""}`} aria-expanded={open} aria-keyshortcuts={shortcut?.aria} onClick={() => togglePanel(panel.id)}>
          {panel.icon()}
          {labelled && (
            <span className="pill__name" aria-hidden="true">
              {name}
            </span>
          )}
          {badge > 0 && (
            <span className="badge" aria-hidden="true">
              {badge > 99 ? "99+" : badge}
            </span>
          )}
        </button>
      )}
    </Tip>
  );
}

/**
 * How many tool buttons the pill's row has width for: the row's
 * width less the mode, the view and their gaps, in buttons. Measured again
 * whenever the dock's width changes, so a tool folds away as it narrows and
 * comes back as it widens. Layout pixels throughout (offsetWidth), so the
 * text size and the dock's own transform don't skew it.
 */
function useToolsFit(row: RefObject<HTMLDivElement | null>, count: number, labelled = false): number {
  const [fit, setFit] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const tools = el.querySelector<HTMLElement>(":scope > .pill__tools");
      if (!tools) return;
      // A pill laid on its side (Rail), round a ring (Dial) or on an island as wide as its tools (Capsule) fits every tool.
      if (getComputedStyle(el).flexDirection === "column" || el.closest(".dial, .dock--island, .dock--rail, .sb--rail")) {
        setFit((was) => (was === Number.POSITIVE_INFINITY ? was : Number.POSITIVE_INFINITY));
        return;
      }
      const cs = getComputedStyle(el);
      const gap = parseFloat(cs.columnGap) || 0;
      let free = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      // The mode and the view are in a group that lays out as if it weren't there (display: contents).
      const kids = (Array.from(el.children) as HTMLElement[]).flatMap((k) => (k.classList.contains("pill__lead") && getComputedStyle(k).display === "contents" ? (Array.from(k.children) as HTMLElement[]) : [k]));
      for (const kid of kids) {
        if (kid === tools || !kid.offsetWidth) continue;
        const k = getComputedStyle(kid);
        if (k.position === "fixed" || k.position === "absolute") continue;
        free -= kid.offsetWidth + gap + (parseFloat(k.marginLeft) || 0) + (parseFloat(k.marginRight) || 0);
      }
      // Labelled tools differ in width: the widest stands for each.
      const btns = Array.from(tools.querySelectorAll<HTMLElement>(".pill__btn"));
      const slot = Math.max(30, ...btns.map((b) => b.offsetWidth));
      const between = parseFloat(getComputedStyle(tools).columnGap) || 0;
      const n = Math.max(1, Math.floor((free + between) / (slot + between)));
      setFit((was) => (was === n ? was : n));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    // A theme's font arriving changes every word's width without changing the row's.
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.addEventListener?.("loadingdone", measure);
    return () => {
      ro.disconnect();
      fonts?.removeEventListener?.("loadingdone", measure);
    };
  }, [row, count, labelled]);
  return fit;
}

/** The tools the row has no width for, behind one ⋯: lifted while one of them is open, with their counts added up. */
export function FoldedTools({ tools, open, row, keyOf, side = "top" }: { tools: { panel: PanelDef; label: string }[]; open: string | null; row: RefObject<HTMLDivElement | null>; keyOf: (p: PanelDef) => { label: string } | null; side?: "top" | "bottom" | "left" | "right" }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const active = tools.some((t) => t.panel.id === open);
  const total = tools.reduce((n, t) => n + (counts[t.panel.id] ?? 0), 0);
  return (
    <>
      {/* Each folded tool's count, from its own hook, as its button would show it. */}
      {tools.map((t) => t.panel.useBadge && <BadgeProbe key={t.panel.id} panel={t.panel} onCount={(n) => setCounts((c) => (c[t.panel.id] === n ? c : { ...c, [t.panel.id]: n }))} />)}
      <Tip text="More">
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el;
              tip.ref(el);
            }}
            type="button"
            className={`pill__btn${active || menu ? " is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-label={total > 0 ? `More, ${total} new` : "More"}
            onClick={() => setMenu((m) => !m)}
          >
            <More />
            {total > 0 && (
              <span className="badge" aria-hidden="true">
                {total > 99 ? "99+" : total}
              </span>
            )}
          </button>
        )}
      </Tip>
      <Menu
        open={menu}
        onClose={() => setMenu(false)}
        anchor={btn}
        box={dockBox(btn, row)}
        gap={8}
        prefer={side}
        align="end"
        label="More"
        items={tools.map((t) => ({
          label: t.label,
          lead: t.panel.icon(),
          checked: t.panel.id === open,
          // Its shortcut on the right, as the modes menu has theirs; its count is on the ⋯.
          ...(keyOf(t.panel) ? { hint: keyOf(t.panel)!.label } : {}),
          onSelect: () => togglePanel(t.panel.id),
        }))}
      />
    </>
  );
}

function BadgeProbe({ panel, onCount }: { panel: PanelDef; onCount: (n: number) => void }) {
  const n = panel.useBadge?.() ?? 0;
  useEffect(() => onCount(n), [n, onCount]);
  return null;
}

const VIEW_ICON = { phone: PhoneIcon, desktop: DesktopIcon, canvas: CanvasIcon } as const;

/**
 * What the page shows as, beside the mode: Mobile, Desktop or the
 * Canvas — a view, not a panel, so it sits apart from the tools. It reads
 * this device's own kind until another is picked; that one is no preview.
 */
export function ViewMenu({ side = "top", labelled = false }: { side?: "top" | "bottom" | "left" | "right"; labelled?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null);
  const pillRow = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const preview = useApp((s) => s.preview);
  const canvas = useApp((s) => !!s.canvas);
  const native = isCompact(useViewport()) ? "phone" : "desktop";
  const shown = canvas ? "canvas" : (preview?.device ?? native);
  const coarse = useCoarse();
  const rel = useReleasePages();
  const name = useApp((s) => s.session?.release?.name ?? "");
  const index = useIndex();
  const pages = (index?.pages ?? []).map((p) => ({ path: p.id, title: p.title }));
  const Icon = VIEW_ICON[shown];
  const label = { phone: "Mobile", desktop: "Desktop", canvas: "Canvas" }[shown];
  return (
    <>
      <Tip text={`View: ${label}`}>
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el;
              pillRow.current = el?.closest<HTMLElement>(".pill") ?? null;
              tip.ref(el);
            }}
            type="button"
            className={`pill__view${shown !== native ? " is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`View: ${label}`}
            onClick={() => setOpen((o) => !o)}
          >
            <Icon />
            {labelled && (
              <span className="pill__name" aria-hidden="true">
                {label}
              </span>
            )}
            <ChevronDown size={12} />
          </button>
        )}
      </Tip>
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        box={dockBox(btn, pillRow)}
        gap={8}
        prefer={side}
        align="start"
        label="View"
        items={[
          { kind: "label", label: "View" },
          {
            kind: "card",
            items: [
              { label: "Mobile", icon: <PhoneIcon />, checked: shown === "phone", onSelect: () => showDevice("phone") },
              { label: "Desktop", icon: <DesktopIcon />, checked: shown === "desktop", onSelect: () => showDevice("desktop") },
            ],
          },
          // The release's pages side by side; every page, outside
          // one. On the shell below the devices, as QA sits below the modes.
          // Not on a touch device, which holds one desktop page at a time: Desktop is its canvas.
          ...(coarse ? [] : [{ label: "Canvas", icon: <CanvasIcon />, checked: shown === "canvas", disabled: !rel.on && pages.length === 0, onSelect: () => (canvas ? undefined : rel.on ? openCanvas([], name, true) : openCanvas(pages, "All pages")) }]),
        ]}
      />
    </>
  );
}
