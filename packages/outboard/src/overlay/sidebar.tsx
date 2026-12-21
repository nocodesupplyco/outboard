// The open dock (design-brief §3b): the panel rises
// out of the pill, and the dock's shell stays around both — the release row
// on top, the pill along the bottom. An inspector with the same functions at
// every size, the viewport choosing how it appears —
//   split     docked beside the site, which renders in a frame (README › Split mode)
//   floating  over the site, rising straight up out of the closed dock where
//             it stands — left, centre or right; its grip moves it
//             and sets its height, its top edge sets its height

//   sheet     a phone or a small window: a bottom sheet with medium and large detents,
//             floating inside a gutter or, split, attached to the bottom edge
// The panel shows what the pill opened: the release's chat (search + sort,
// tag filters, and the resolved check beside them — the messages
// and pinned comments oldest first, and a field to post at the foot
// — or a thread in its place), pages and content, notifications, or a release's review.

import { scale, u } from "./scale.js";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent, type KeyboardEvent as RKeyboardEvent } from "react";
import type { Thread } from "../server/types.js";
import { apiBase, createRelease, openThread, panelOf, postMessage, setPrefs, setSidebar, switchRelease, flash } from "./actions.js";
import { closeFind, FindBar } from "./panel-tools.js";
import { panelById, panelFor, useTabLabel, type PanelDef } from "./panel-registry.js";
import { Card } from "./card.js";
import { useKeyboardInset, WriteBox } from "./composer.js";
import type { PendingFile } from "./files.js";
import { publishedGroups, splitPublished, visibleThreads, type ListTab } from "./list.js";
import { useEscape, useViewport } from "./layers.js";
import { EDITOR_MAX, FLOAT_MAX, FLOAT_MIN, FLOAT_WIDTH, editorWidthOf, type SheetDetent } from "./prefs.js";
import { setBottomInset, page, pagePath } from "./page.js";
import { beginDrag, dockKey, DockTop, dragDock, gripLabel, useDockVars } from "./dock.js";
import { Pill } from "./pill.js";
import type { ThemeLayout } from "./themes/index.js";
import { GENERAL_NAME, publishTime } from "./format.js";
import { store, useApp, type PageRef } from "./store.js";
import { ChevronDown, ChevronUp, Close, CommentAdd } from "./ui/icons.js";
import { PastReleasesView } from "./past.js";
import { ReleaseView } from "./release.js";
import { Dialog, Loading, Tip } from "./ui/primitives.js";
import { ApiError } from "./api.js";

export type Layout = "split" | "floating" | "sheet";
/** The sheet's top rows: each drags the sheet, as its grabber does. */
const SHEET_TOP = ".dock__head, .sb__head, .thread__bar, .ed__bar";

export const FLOAT_INSET = 12;
export const MIN_FLOAT_HEIGHT = 320;

/** The floating dock's height: its own, or up to near the top; never under the minimum. */
function floatHeight(prefs: { floatHeight: number }): number | string {
  return prefs.floatHeight > 0 ? Math.max(u(MIN_FLOAT_HEIGHT), prefs.floatHeight) : `calc(100vh - var(--dock-bottom, var(--safe-bottom)) - ${u(FLOAT_INSET)}px)`;
}

// ------------------------------------------------------------- header

export function NewReleaseDialog() {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const close = () => store.set({ modal: null });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim() === "" || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createRelease(name.trim());
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : "Couldn’t create the release.");
      setBusy(false);
    }
  };
  return (
    <Dialog title="New release" onClose={close} initial={input} describedBy="outboard-release-help">
      <form onSubmit={(e) => void submit(e)} className="form">
        <label className="field">
          <span className="field__label">Name</span>
          <input ref={input} className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Q1 launch" autoComplete="off" maxLength={80} />
        </label>
        <p className="form__help" id="outboard-release-help">
          A release is a draft of the site: comments and changes made while it is active land on it, and it publishes as one.
        </p>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={name.trim() === "" || busy}>
            {busy ? "Creating…" : "Create release"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------- list

export function ListView({ layout }: { layout: Layout }) {
  const threads = useApp((s) => s.threads);
  const session = useApp((s) => s.session);
  const tab = useApp((s) => s.tab);
  const query = useApp((s) => s.query);
  const sort = useApp((s) => s.sort);
  const tagFilter = useApp((s) => s.tagFilter);
  const orphans = useApp((s) => s.orphans);
  const loaded = useApp((s) => s.loaded);
  const releaseName = useApp((s) => (s.session?.release && !s.session.release.published ? s.session.release.name : GENERAL_NAME));
  const scroller = useRef<HTMLDivElement>(null);
  const names = useMemo(() => Object.fromEntries((session?.users ?? []).map((u) => [u.handle, u.name]).concat((session?.agents ?? []).map((a) => [a.id, a.name]))), [session]);
  const controls = { tab, query, sort, tags: tagFilter };
  // What General updates published leaves the tabs for the history under Resolved.
  const general = session?.scope === "main" ? session.release : null;
  const split = useMemo(() => splitPublished(threads, general), [threads, general]);
  const list = useMemo(() => visibleThreads(split.current, controls, names), [split, tab, query, sort, tagFilter, names]); // eslint-disable-line react-hooks/exhaustive-deps
  const history = useMemo(() => (tab === "resolved" ? publishedGroups(split.published, general, { query, sort, tags: tagFilter }, names) : []), [split, general, tab, query, sort, tagFilter, names]);
  const showPublished = useApp((s) => s.showPublished) && history.length > 0;
  const path = pagePath();

  // A chat reads up from the field: it opens at the end, by the
  // newest message, and stays there as messages arrive while you're at the
  // end. Back from a thread lands where the list was.
  const atEnd = useRef(true);
  const toEnd = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    atEnd.current = true;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    const saved = store.get().listScroll;
    if (!el) return;
    if (saved === null) toEnd();
    else {
      el.scrollTop = saved;
      atEnd.current = false;
    }
  }, []);
  useLayoutEffect(() => {
    if (atEnd.current) toEnd();
  }, [list.length, tab]);
  useEffect(() => {
    const el = scroller.current;
    return () => {
      if (el) store.set({ listScroll: atEnd.current ? null : el.scrollTop });
    };
  }, []);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
  };
  // The message shows at once: follow it to the end, then wait for its save.
  // A drafted "Resolve with" message opens its thread once sent, where the agent answers.
  const chatDraft = useApp((s) => s.chatDraft);
  const send = (text: string, files: PendingFile[], picked: PageRef | null) => {
    const drafted = store.get().chatDraft !== null;
    if (drafted) store.set({ chatDraft: null });
    // What the box said the message is about goes with it, and comes back with the words if it can't be saved.
    const about = store.get().chatAbout;
    if (about) store.set({ chatAbout: null });
    const before = store.get().selected;
    const saved = postMessage(text, files, picked, about);
    if (about) saved.catch(() => store.set((s) => (s.chatAbout ? {} : { chatAbout: about })));
    const sent = store.get().selected;
    if (drafted && sent && sent !== before) openThread(sent);
    else requestAnimationFrame(toEnd);
    return saved;
  };

  const filtering = query.trim() !== "" || tagFilter.length > 0;

  return (
    <>
      <div ref={scroller} className={`sb__list${!loaded || (list.length === 0 && !showPublished) ? " is-empty" : ""}`} id="outboard-list" role="region" aria-label={tab === "resolved" ? "Resolved messages" : "Messages"} tabIndex={-1} onScroll={onScroll}>
        {!loaded ? (
          <Loading label="Loading messages…" />
        ) : (
          <>
            {showPublished && list.length > 0 && <p className="nav__label sb__since">Not yet published</p>}
            {list.length === 0 ? (
              <EmptyState tab={tab} filtering={filtering} layout={layout} drafts={session?.scope === "main" && !!session.release} />
            ) : (
              list.map((t) => <Card key={t.id} thread={t} orphan={orphans.includes(t.id) && t.page.path !== undefined && path !== undefined} />)
            )}
            {history.length > 0 && <PublishedHistory groups={history} shown={showPublished} names={names} />}
          </>
        )}
      </div>
      <WriteBox box="chat" send={send} seed={chatDraft} placeholder={`Message ${releaseName}`} label={`Message ${releaseName}`} failed="Couldn’t post the message." />
    </>
  );
}

/** General updates' published comments, at the foot of Resolved:
 *  what the draft still holds comes first, then one button that
 *  shows them below it, by the publish each went live with. */
function PublishedHistory({ groups, shown, names }: { groups: { publish: { by: string; at: string } | "live"; threads: Thread[] }[]; shown: boolean; names: Record<string, string> }) {
  const count = groups.reduce((n, g) => n + g.threads.length, 0);
  return (
    <>
      <button
        type="button"
        className="btn btn--mini sb__history"
        aria-expanded={shown}
        onClick={(e) => {
          const button = e.currentTarget;
          store.set({ showPublished: !shown });
          // Opening reveals what it opened: the history starts below the button.
          if (!shown) requestAnimationFrame(() => button.nextElementSibling?.scrollIntoView({ block: "nearest" }));
        }}
      >
        {shown ? "Hide published" : "Show published"}
        <span className="seg__count mono">{count}</span>
        {/* A disclosure button: down while hidden, up while shown (disclosure-controls.md). */}
        {shown ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
      </button>
      {shown &&
        groups.map((g) => {
          // Live with no publish recorded: resolved while nothing was in draft.
          const label = g.publish === "live" ? "Already live" : `Published ${publishTime(g.publish.at)}${g.publish.by ? ` · ${names[g.publish.by] ?? g.publish.by}` : ""}`;
          return (
          <section key={g.publish === "live" ? "live" : g.publish.at} className="sb__published" aria-label={label}>
            <p className="nav__label">{label}</p>
            {g.threads.map((t) => (
              <Card key={t.id} thread={t} orphan={false} />
            ))}
          </section>
          );
        })}
    </>
  );
}

function EmptyState({ tab, filtering, layout, drafts }: { tab: ListTab; filtering: boolean; layout: Layout; drafts?: boolean }) {
  const mode = useApp((s) => s.mode);
  if (filtering)
    return (
      <div className="empty">
        <p>No {tab} messages match.</p>
        <button type="button" className="btn btn--sm" onClick={() => store.set({ query: "", tagFilter: [] })}>
          Clear search and tags
        </button>
      </div>
    );
  if (tab === "resolved") return <p className="empty">{drafts ? `Resolved messages collect here until ${GENERAL_NAME} publish.` : "Resolved messages collect here."}</p>;
  // The message box is right below: nothing more to start with. The icon is
  // the one that starts a comment, drawn large with a 1.5px line.
  return (
    <div className="empty">
      <CommentAdd className="empty__icon" size={28} strokeWidth={(1.5 * 22) / 28} />
      <p>Post a message below, or pin a comment to something on the page.</p>
    </div>
  );
}

function Elsewhere({ id }: { id: string }) {
  const session = useApp((s) => s.session);
  const [scope, n] = id.split("/");
  const name = scope === "main" ? GENERAL_NAME : (session?.releases.find((r) => r.slug === scope)?.name ?? scope);
  return (
    <div className="notice" role="status">
      <p>
        Comment #{n} is in <strong>{name}</strong>.
      </p>
      <div className="notice__actions">
        <button type="button" className="btn btn--sm" onClick={() => store.set({ elsewhere: null })}>
          Not now
        </button>
        <button type="button" className="btn btn--sm btn--primary" onClick={() => switchRelease(scope!).catch((e) => flash(e instanceof Error ? e.message : "Couldn’t switch.", "problem"))}>
          Switch to {name}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- the panel

/** False until the overlay's first draw is on screen: an open dock drawn with it was open on the
 *  page before (a page change, a reload) and is simply there, with no growing out of the pill. */
let pageDrawn = false;
export function overlayDrawn(): void {
  pageDrawn = true;
}

/** The phone sheet's gap above it at full height: three times its 8px side gap. */
const SHEET_GAP_TOP = 24;

function SidebarView({ layout, splitPossible, side, frameWidth, width, wide, leaving = false, onLeft, kind = "dock" }: { layout: Layout; splitPossible: boolean; side: "left" | "right"; frameWidth: number; width: number; wide: boolean; leaving?: boolean; onLeft?: () => void; kind?: ThemeLayout }) {
  const view = useApp((s) => s.view);
  const threads = useApp((s) => s.threads);
  const error = useApp((s) => s.error);
  // Opened before the session answers (the panel was open last time): it waits in the loading state.
  const booting = useApp((s) => !s.session && !s.error);
  const prefs = useApp((s) => s.prefs);
  const elsewhere = useApp((s) => s.elsewhere);
  const draftOpen = useApp((s) => !!s.draft?.open);
  const dockVars = useDockVars();
  const mainThreads = useApp((s) => s.mainThreads);
  // A thread opened from the inbox may be general feedback's while a release is active.
  const thread = view.kind === "thread" ? (threads.find((t) => t.id === view.id) ?? (view.from ? mainThreads.find((t) => t.id === view.id) : undefined)) : undefined;
  const panel = useRef<HTMLElement>(null);
  // The sheet keeps the detent it was left at: closed at half height and opened
  // again, or moved to another panel, it stands at half height; it starts large.
  const detent = prefs.sheet;
  const setDetent = (d: SheetDetent | ((d: SheetDetent) => SheetDetent)) => setPrefs({ sheet: typeof d === "function" ? d(store.get().prefs.sheet) : d });
  const [sheetDrag, setSheetDrag] = useState<number | null>(null);
  // Read through the store so the sheet follows the window: a keyboard that
  // shrinks it and closes again gives the height back.
  const vh = useViewport().h;
  const keyboard = useKeyboardInset(layout === "sheet");
  // Split on a phone: the sheet is attached to the screen's bottom edge, edge to
  // edge, and at full height it fills the screen, for more room inside it than floating's gutters leave.
  const attached = layout === "sheet" && prefs.layout === "split";

  useEffect(() => {
    if (view.kind === "thread" && !thread) store.set({ view: { kind: "list" } });
  }, [view, thread]);

  const panelNow = panelOf(view);
  // So does a message drafted for the person to read before sending.
  // Only a new draft raises it: one already there when the sheet opens leaves the kept detent.
  const drafted = useApp((s) => s.chatDraft?.nonce);
  const draftedAt = useRef(drafted);
  useEffect(() => {
    if (drafted === draftedAt.current) return;
    draftedAt.current = drafted;
    if (layout === "sheet" && drafted !== undefined) setDetent("large");
  }, [layout, drafted]);
  // The search bar belongs to the panel it was opened in: moving to another puts it away.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (store.get().finding) closeFind();
  }, [panelNow]);

  // Full height leaves three times the sheet's 8px side gap above it: its
  // bottom (the safe area's, measured off the shell) and 24px come off the window.
  const [sheetBottom, setSheetBottom] = useState(16);
  useLayoutEffect(() => {
    const host = panel.current?.parentElement;
    if (layout !== "sheet" || attached || keyboard > 0 || !host) return;
    // Read off a still probe, never the sheet: the sheet's bottom is mid-transition back
    // down from above the keyboard when this runs, and reading it there kept the keyboard's
    // height as the sheet's bottom, so full height stopped at half and no drag could pass it.
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;bottom:var(--sheet-bottom, var(--safe-bottom));height:0;width:0;visibility:hidden;pointer-events:none";
    host.appendChild(probe);
    const b = parseFloat(getComputedStyle(probe).bottom);
    probe.remove();
    if (Number.isFinite(b) && b !== sheetBottom) setSheetBottom(b);
  }, [layout, attached, keyboard, vh]);
  // A theme's bar across the top (Banner, Dial's release) stays clear above the sheet at full height.
  const sheetLarge = attached ? vh : vh - sheetBottom - (kind === "bar" ? u(44) + SHEET_GAP_TOP / 3 : kind === "dial" ? u(32) + SHEET_GAP_TOP / 2 : SHEET_GAP_TOP);
  const sheetHeight = layout === "sheet" ? Math.round(detent === "large" ? sheetLarge : 0.55 * vh) : 0;
  useEffect(() => {
    setBottomInset(layout === "sheet" ? sheetHeight : 0);
    return () => setBottomInset(0);
  }, [layout, sheetHeight]);

  // Escape: back out of a thread first. Closing the panel is the pill's job.
  useEscape(view.kind === "thread" && !draftOpen, () => store.set({ view: { kind: "list" } }));
  // Content's own head takes Escape: back up a level, and closing at the top.
  useEscape(!!panelFor(view)?.escapeCloses?.(view), () => setSidebar(false));
  useEscape(layout === "sheet", () => setSidebar(false));

  // ------------------------------------------------ floating: place and height
  // The bottom stays where the closed dock's is; the top edge and the grip move the top.
  const rise = (start: number, max: number) => (dy: number) => setPrefs({ floatHeight: Math.round(Math.max(u(MIN_FLOAT_HEIGHT), Math.min(max, start - dy))) });
  const measure = () => {
    const r = panel.current?.getBoundingClientRect();
    return { height: r?.height ?? u(MIN_FLOAT_HEIGHT), max: r ? r.bottom - u(FLOAT_INSET) : vh };
  };
  const startMove = (e: RPointerEvent) => {
    if (layout !== "floating") return;
    const { height, max } = measure();
    dragDock(e, panel.current, rise(height, max));
  };
  const moveKey = (e: RKeyboardEvent) => {
    const { height, max } = measure();
    dockKey(e, panel.current, (d) => rise(height, max)(-d));
  };
  const startResize = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const sy = e.clientY;
    const { height, max } = measure();
    const set = rise(height, max);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const end = beginDrag("ns-resize");
    const move = (ev: PointerEvent) => set(ev.clientY - sy);
    const up = () => {
      end();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resizeKey = (e: RKeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const { height, max } = measure();
    const step = e.shiftKey ? 64 : 16;
    rise(height, max)(e.key === "ArrowUp" ? step : -step);
  };

  // ------------------------------------------------ floating: width
  // A side edge sets the width, in the design's px as the text size draws it;
  // centred, the dock grows from both sides, so an edge moves half as far as the width grows.
  // The page editor keeps a width of its own, so widening it never widens every other panel.
  const floatMax = wide ? EDITOR_MAX : FLOAT_MAX;
  const floatNow = () => (wide ? editorWidthOf(prefs) : prefs.floatWidth || FLOAT_WIDTH);
  const setFloat = (w: number) => {
    const max = Math.min(floatMax, (window.innerWidth - u(24)) / scale());
    const next = Math.round(Math.max(FLOAT_MIN, Math.min(max, w)));
    setPrefs(wide ? { editorWidth: next } : { floatWidth: next });
  };
  const startFloatWidth = (e: RPointerEvent, edge: "l" | "r") => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const start = floatNow();
    const both = prefs.dock === "center" ? 2 : 1;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const end = beginDrag("ew-resize");
    const move = (ev: PointerEvent) => setFloat(start + ((edge === "r" ? ev.clientX - sx : sx - ev.clientX) * both) / scale());
    const up = () => {
      end();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const floatWidthKey = (e: RKeyboardEvent, edge: "l" | "r") => {
    const grow = edge === "r" ? "ArrowRight" : "ArrowLeft";
    const shrink = edge === "r" ? "ArrowLeft" : "ArrowRight";
    const step = e.shiftKey ? 64 : 16;
    if (e.key === grow) setFloat(floatNow() + step);
    else if (e.key === shrink) setFloat(floatNow() - step);
    else return;
    e.preventDefault();
  };
  // The edges that can move: both, centred; the free one, against a side.
  const floatEdges: ("l" | "r")[] = prefs.dock === "left" ? ["r"] : prefs.dock === "right" ? ["l"] : ["l", "r"];

  // ------------------------------------------------ split: width
  // In the design's px, as the text size draws it. The page editor's width is its own.
  const splitMax = () => Math.min(wide ? EDITOR_MAX : 560, (window.innerWidth - 768) / scale());
  const splitNow = () => (wide ? width / scale() : prefs.splitWidth);
  const setSplit = (w: number) => {
    const next = Math.round(Math.max(320, Math.min(splitMax(), w)));
    setPrefs(wide ? { editorWidth: next } : { splitWidth: next });
  };
  const startWidth = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX;
    const start = splitNow();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const end = beginDrag("ew-resize");
    const move = (ev: PointerEvent) => {
      const d = (side === "right" ? sx - ev.clientX : ev.clientX - sx) / scale();
      setSplit(start + d);
      window.dispatchEvent(new Event("outboard-layout"));
    };
    const up = () => {
      end();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const widthKey = (e: RKeyboardEvent) => {
    const grow = side === "right" ? "ArrowLeft" : "ArrowRight";
    const shrink = side === "right" ? "ArrowRight" : "ArrowLeft";
    const step = e.shiftKey ? 64 : 16;
    if (e.key === grow) setSplit(splitNow() + step);
    else if (e.key === shrink) setSplit(splitNow() - step);
    else return;
    e.preventDefault();
  };

  // ------------------------------------------------ sheet: grabber
  // The grabber, the release row and the panel's head all drag the sheet, as
  // an iOS sheet drags from its top (sheets.md); none of them scrolls the site
  // behind it (overlay.css: touch-action). The grabber takes the pointer at
  // once and a tap on it flips the detent; the rows take it only once it
  // travels, so a tap still reaches their buttons.
  const startSheet = (e: RPointerEvent, grab: boolean) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    if (!grab) {
      const t = e.target as HTMLElement;
      if (!t.closest(SHEET_TOP) || t.closest("input, textarea, [contenteditable]")) return;
    } else e.preventDefault();
    const sy = e.clientY;
    const id = e.pointerId;
    const start = sheetHeight;
    let end: (() => void) | null = null;
    const take = () => {
      el.setPointerCapture(id);
      end = beginDrag("grabbing");
    };
    if (grab) take();
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (!end) {
        if (Math.abs(ev.clientY - sy) < 6) return;
        take();
      }
      setSheetDrag(Math.max(u(80), Math.min(sheetLarge, start - (ev.clientY - sy))));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const moved = Math.abs(ev.clientY - sy) > 4;
      if (!end) return;
      end();
      setSheetDrag(null);
      if (!moved || ev.type === "pointercancel") {
        if (grab && !moved) setDetent((d) => (d === "medium" ? "large" : "medium"));
        return;
      }
      const h = start - (ev.clientY - sy);
      if (h < vh * 0.3) setSidebar(false);
      else setDetent(h > vh * 0.74 ? "large" : "medium");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // Growing out of the closed dock and folding back into it, the panel is clipped
  // to its moving top edge, and a clip takes a box-shadow with it. While it moves,
  // the shadow is drawn by its layer instead, round whatever shows.
  const [restored] = useState(() => !pageDrawn);
  const [entering, setEntering] = useState(layout !== "split" && !restored);
  useEffect(() => {
    if (!entering) return;
    const t = window.setTimeout(() => setEntering(false), 400);
    return () => window.clearTimeout(t);
  }, [entering]);
  let style: CSSProperties;
  let cls = `dock dock--open sb sb--${layout}${layout === "sheet" && kind !== "dock" ? ` sb--sheet-${kind}` : ""}${wide ? " sb--wide" : ""}${leaving ? " is-leaving" : ""}${restored ? " is-restored" : ""}`;
  if (layout === "split") {
    style = { width, [side]: 0 };
    cls += ` sb--${side}`;
  } else if (layout === "floating" && kind !== "dock") {
    // A theme's own shape (themes): where it stands and how tall it is are its CSS's.
    style = {};
    cls += ` sb--${kind}`;
  } else if (layout === "floating") {
    style = { height: floatHeight(prefs) };
    cls += ` is-${prefs.dock}`;
  } else {
    // The same bottom as the closed dock (overlay.css), or just above the keyboard.
    // With the keyboard up (Search opens focused), it fits between the keyboard and the top.
    // Attached, it sits on the keyboard and can reach the top: no gaps either side.
    const room = keyboard > 0 ? vh - keyboard - (attached ? 0 : u(24)) : Infinity;
    const height = Math.min(sheetDrag ?? sheetHeight, room);
    style = { height, ...(keyboard > 0 ? { bottom: keyboard + (attached ? 0 : u(8)) } : {}), ...(sheetDrag !== null ? { transition: "none" } : {}) };
    if (attached) {
      cls += " sb--attached";
      // Filling the screen, it squares off and clears the status bar, as a split column does the window's edge.
      if (height >= Math.min(sheetLarge, room) - 1) cls += " is-full";
      if (keyboard > 0) cls += " is-typing";
    }
  }
  void frameWidth;

  // The panel's own head, for the lists; a thread, an entry and a review have their own bar.
  // Chat carries no count: the Open tab just below says it.
  const shownPanel = panelFor(view);
  const head = !booting && shownPanel?.isHome(view) ? shownPanel : null;
  const shownName = useTabLabel(shownPanel?.id ?? "");

  const aside = (
    <aside
      ref={panel}
      className={cls}
      style={{ ...style, ...dockVars }}
      inert={leaving || undefined}
      onAnimationEnd={(e) => {
        if (e.target !== e.currentTarget) return;
        if (leaving) onLeft?.();
        else setEntering(false);
      }} onPointerDown={layout === "sheet" ? (e) => startSheet(e, false) : undefined} aria-label={shownPanel ? shownName : view.kind === "past" ? "Past releases" : "Chat"}>
      {layout === "floating" && kind === "dock" && (
        <>
          <div className="edge edge--top" role="separator" aria-orientation="horizontal" aria-label="Height" aria-valuemin={MIN_FLOAT_HEIGHT} tabIndex={0} onPointerDown={startResize} onKeyDown={resizeKey} />
          <button type="button" className="grip" aria-label={gripLabel(prefs.dock, true)} onPointerDown={startMove} onKeyDown={moveKey}>
            <span className="grip__bar" />
          </button>
          {floatEdges.map((edge) => (
            <div key={edge} className={`band band--${edge}`} role="separator" aria-orientation="vertical" aria-label="Width" aria-valuenow={floatNow()} aria-valuemin={FLOAT_MIN} aria-valuemax={floatMax} tabIndex={0} onPointerDown={(e) => startFloatWidth(e, edge)} onKeyDown={(e) => floatWidthKey(e, edge)} />
          ))}
        </>
      )}
      {layout === "split" && <div className={`band band--${side === "right" ? "l" : "r"}`} role="separator" aria-orientation="vertical" aria-label="Resize sidebar" aria-valuenow={Math.round(splitNow())} aria-valuemin={320} aria-valuemax={wide ? EDITOR_MAX : 560} tabIndex={0} onPointerDown={startWidth} onKeyDown={widthKey} />}
      {layout === "sheet" && (
        <button type="button" className="sheet__grab" aria-label={detent === "large" ? "Shrink sheet" : "Expand sheet"} onPointerDown={(e) => (e.stopPropagation(), startSheet(e, true))} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setDetent((d) => (d === "medium" ? "large" : "medium"))}>
          <span className="sheet__grabber" />
        </button>
      )}
      {/* The release row and the pill, where the theme keeps them in the panel's shape (themes):
          Banner's and Dial's stay in their own bars, Capsule's release and mode on their islands. */}
      {(layout === "sheet" ? kind !== "bar" && kind !== "dial" : kind === "dock" || kind === "rail") && <DockTop />}
      {/* One lifted card: the open panel on top, the pill along its foot. */}
      <div className="dock__card">
        <div className="dock__panel">
          {head && (
            <header className="sb__head">
              <PanelTitle key={head.id} panel={head} />
              <div className="sb__headtools">
                {head.Tools && <head.Tools />}
                <Tip text="Close" prefer="bottom">
                  {(tip) => (
                    <button {...tip} type="button" className="icon-btn" onClick={() => setSidebar(false)}>
                      <Close />
                    </button>
                  )}
                </Tip>
              </div>
            </header>
          )}
          {head?.find && <FindBar placeholder={head.find.placeholder} label={head.find.label} />}
          {elsewhere && <Elsewhere id={elsewhere} />}
          {error ? (
            <div className="empty">
              <p>{error}</p>
              <a className="btn btn--sm btn--primary" href={`${apiBase()}?next=${encodeURIComponent(location.pathname + location.search)}`}>
                Sign in
              </a>
            </div>
          ) : booting ? (
            <Loading label="Loading…" />
          ) : view.kind === "release" ? (
            <ReleaseView slug={view.slug} />
          ) : view.kind === "past" ? (
            <PastReleasesView />
          ) : (
            (() => {
              const Body = (shownPanel ?? panelById("chat"))?.Body;
              return Body ? <Body view={view} layout={layout} splitPossible={splitPossible} /> : null;
            })()
          )}
        </div>
        {/* A phone's sheet keeps the whole pill, whatever the theme, so the mode, the view and every tool stay a tap away
            with a panel open; Banner's stay in its own two bars. */}
        {layout === "sheet" ? kind !== "bar" && <Pill /> : kind === "dock" || kind === "rail" ? <Pill /> : kind === "islands" && <Pill part="tools" />}
      </div>
    </aside>
  );
  if (layout === "split") return aside;
  return <div className={`dock-lift${entering || leaving ? " is-moving" : ""}`}>{aside}</div>;
}

/** A panel's head title, with its count: the panel's own hooks, in a component of their own. */
function PanelTitle({ panel }: { panel: PanelDef }) {
  const name = useTabLabel(panel.id);
  const title = panel.useTitle?.(name) ?? name;
  const count = panel.useCount?.() ?? "";
  return (
    <h2 className="sb__title">
      {title}
      {count && <span className="sb__count mono">{count}</span>}
    </h2>
  );
}

/** Drawn again when its props or its own store reads change, not on every draw of the app. */
export const Sidebar = memo(SidebarView);
