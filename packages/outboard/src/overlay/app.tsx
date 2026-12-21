// The overlay's root: picks the sidebar's layout from the viewport and the
// person's setting, hosts the split-mode frame, and renders the two pieces
// of chrome (pill, sidebar) plus what floats over the site — pins, the
// composer, menus, modals — and one polite live region.

import { u } from "./scale.js";
import { editorWidthOf, MIN_SITE } from "./prefs.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { activateTile, apiBase, closeCanvas, handleHash, navigateTo, setMode, setPreview, stopPicking, takeLeaveStay, takeLeaveTo, togglePanel } from "./actions.js";
import { onTabKey, tabsOf } from "./panel-registry.js";
import { Composer } from "./composer.js";
import { escapeTop, isCompact, shadow, useViewport } from "./layers.js";
import { onPageChange, page, setFramePage } from "./page.js";
import { PageLayer } from "./pagelayer.js";
import { onPaletteKey } from "./palette.js";
import { NewPageCanvas } from "./newpage.js";
import { EditLayer } from "./editmode.js";
import { PeerOutlines } from "./peers.js";
import { ClosedDock, ReleaseOutline, ReleaseShape } from "./dock.js";
import { Dial, useDialBox } from "./dial.js";
import { useTheme, useThemeSettings } from "./themes/index.js";
import { framePlacement } from "./device.js";
import { Canvas, DeviceStage, MoveLayer } from "./lazy.js";
import { MODE_KEYS } from "./pill.js";
import { MINIMIZE_KEY, MinTab, setMinimized } from "./minimize.js";
import { SelectionButton } from "./selection.js";
import { NewReleaseDialog, overlayDrawn, Sidebar, type Layout } from "./sidebar.js";
import { store, useApp, type Shot } from "./store.js";
import { Dialog } from "./ui/primitives.js";
import { ChevronLeft, ChevronRight, Close, DownloadIcon, ExternalIcon, FileIcon, PickIcon } from "./ui/icons.js";

/** The path the top document actually loaded, before any frame navigation rewrote the URL. */
const LOADED_PATH = window.location.pathname + window.location.search;

/** How far down a document is scrolled, 0–1: a page shown at another width keeps its place by proportion. */
function scrolledShare(w: Window): number {
  const room = w.document.documentElement.scrollHeight - w.innerHeight;
  return room > 0 ? Math.min(1, w.scrollY / room) : 0;
}
function scrollToShare(w: Window, share: number): void {
  w.scrollTo(0, share * Math.max(0, w.document.documentElement.scrollHeight - w.innerHeight));
}

/**
 * The site in a same-origin frame: beside a split sidebar, and as another
 * device. One frame for both, so switching between them never
 * reloads the page; it comes up showing the page the top window shows.
 */
function SiteFrame({ style, device, src: openOn, onFrame }: { style: React.CSSProperties; device: "phone" | "desktop" | null; src: string | undefined; onFrame: (f: HTMLIFrameElement | null) => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [src] = useState(() => openOn ?? window.location.href.split("#")[0]!);
  const last = useRef<{ path: string; x: number; y: number; share: number }>({ path: LOADED_PATH, x: window.scrollX, y: window.scrollY, share: scrolledShare(window) });
  const first = useRef(true);
  /** Shown at another width now: a scroll position carries over by proportion, not by pixels. */
  const resized = useRef(device !== null);
  resized.current = device !== null;

  useLayoutEffect(() => {
    const f = ref.current!;
    onFrame(f);
    let detachScroll = () => {};
    const onLoad = () => {
      const w = f.contentWindow;
      if (!w) return;
      if (first.current) {
        first.current = false;
        if (openOn) {
          /* a comment's page: its pin is revealed once it loads */
        } else if (resized.current) scrollToShare(w, last.current.share);
        else w.scrollTo(last.current.x, last.current.y);
      }
      const path = w.location.pathname + w.location.search;
      last.current = { path, x: w.scrollX, y: w.scrollY, share: scrolledShare(w) };
      try {
        history.replaceState(history.state, "", path + w.location.hash);
        if (w.document.title) document.title = w.document.title;
      } catch {
        /* keep the top URL */
      }
      const onScroll = () => {
        last.current.x = w.scrollX;
        last.current.y = w.scrollY;
        last.current.share = scrolledShare(w);
      };
      detachScroll();
      w.addEventListener("scroll", onScroll, { passive: true });
      detachScroll = () => w.removeEventListener("scroll", onScroll);
      setFramePage(f);
      handleHash();
    };
    f.addEventListener("load", onLoad);
    return () => {
      f.removeEventListener("load", onLoad);
      detachScroll();
      setFramePage(null);
      onFrame(null);
      // Leaving the frame: the top document shows again. If the frame wandered to
      // another page (or a comment waits on one), load that page for real;
      // otherwise keep the place.
      const to = takeLeaveTo();
      const stay = takeLeaveStay();
      if (to) window.location.assign(to);
      else if (stay) window.scrollTo(last.current.x, last.current.y);
      else if (last.current.path !== LOADED_PATH) window.location.assign(last.current.path);
      else if (resized.current) scrollToShare(window, last.current.share);
      else window.scrollTo(last.current.x, last.current.y);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A preview closed on the way to a comment while the frame stays (split): the frame goes there.
  useEffect(() => {
    if (device) return;
    const to = takeLeaveTo();
    if (to) navigateTo(to);
  }, [device]);

  useEffect(() => {
    window.dispatchEvent(new Event("outboard-layout"));
  }, [style.left, style.top, style.width, style.height, style.transform]);

  return <iframe ref={ref} data-outboard-frame="" className={`split-frame${device ? ` split-frame--${device}` : ""}`} style={style} src={src} title="Site" />;
}

/** A horizontal swipe on a touch screen: what the viewer shows follows the
 *  finger, and a drag past a fifth of its width, or a flick, steps to the
 *  next or previous one; a shorter drag springs back. The frame also scrolls
 *  a tall picture, so the gesture's first few pixels decide whose it
 *  is: mostly sideways and it's the swipe's for the rest of the touch (the
 *  frame doesn't scroll), mostly up or down and it's the frame's scroll.
 *  Touch events, not pointer events: only a non-passive touchmove can keep
 *  a scroller from taking the gesture on iOS, where pointer events lose it
 *  to a pointercancel the moment the frame starts to scroll. A
 *  second finger is a pinch and never swipes; a mouse never swipes. */
function useSwipe(go: ((step: number) => void) | null, key: string) {
  const ref = useRef<HTMLDivElement>(null);
  const goRef = useRef(go);
  goRef.current = go;
  const on = !!go;
  useEffect(() => {
    const frame = ref.current;
    if (!frame || !on) return;
    let t: { x: number; y: number; t: number; dx: number; axis: "x" | "y" | null } | null = null;
    // What moves: the picture, text or file card inside the frame.
    const piece = () => frame.firstElementChild as HTMLElement | null;
    const settle = (dx: number) => {
      const el = piece();
      if (el) {
        el.style.transition = "";
        el.style.transform = "";
        el.style.opacity = "";
      }
      if (dx) goRef.current?.(dx < 0 ? 1 : -1);
    };
    const start = (e: TouchEvent) => {
      const p = e.touches[0];
      if (e.touches.length !== 1 || !p) {
        // A second finger: a pinch, so any swipe under way springs back.
        if (t?.axis === "x") settle(0);
        t = null;
        return;
      }
      t = { x: p.clientX, y: p.clientY, t: e.timeStamp, dx: 0, axis: null };
    };
    const move = (e: TouchEvent) => {
      const p = e.touches[0];
      if (!t || !p) return;
      const dx = p.clientX - t.x;
      const dy = p.clientY - t.y;
      if (!t.axis) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) {
          // Too short to tell yet; a sideways start keeps the frame from scrolling meanwhile.
          if (Math.abs(dx) > Math.abs(dy) && e.cancelable) e.preventDefault();
          return;
        }
        // Already scrolling (the browser said so first): the frame keeps it.
        t.axis = Math.abs(dx) > Math.abs(dy) && e.cancelable ? "x" : "y";
        if (t.axis === "x") {
          const el = piece();
          if (el) el.style.transition = "none";
        }
      }
      if (t.axis !== "x") return;
      if (e.cancelable) e.preventDefault();
      t.dx = dx;
      const el = piece();
      if (!el) return;
      const w = frame.clientWidth || 1;
      el.style.transform = `translateX(${dx}px)`;
      el.style.opacity = String(1 - Math.min(0.4, (Math.abs(dx) / w) * 0.6));
    };
    const end = (e: TouchEvent) => {
      const d = t;
      t = null;
      if (!d || d.axis !== "x") return;
      const w = frame.clientWidth || 1;
      const speed = Math.abs(d.dx) / Math.max(1, e.timeStamp - d.t);
      settle(Math.abs(d.dx) > w / 5 || (speed > 0.5 && Math.abs(d.dx) > 24) ? d.dx : 0);
    };
    const cancel = () => {
      const d = t;
      t = null;
      if (d?.axis === "x") settle(0);
    };
    frame.addEventListener("touchstart", start, { passive: true });
    frame.addEventListener("touchmove", move, { passive: false });
    frame.addEventListener("touchend", end);
    frame.addEventListener("touchcancel", cancel);
    return () => {
      frame.removeEventListener("touchstart", start);
      frame.removeEventListener("touchmove", move);
      frame.removeEventListener("touchend", end);
      frame.removeEventListener("touchcancel", cancel);
    };
  }, [on, key]);
  return ref;
}

/** The viewer: one picture large, and when it's one of several —
 *  a change's Before and After, a comment's images — ‹ › beside Close and
 *  the arrow keys step through them, as Slack's viewer does, and a
 *  finger swipes between them. A step crossfades in place.
 *  An attached file previews here as what it is: video and audio
 *  play, a PDF shows in its frame, text reads as text, and anything else is
 *  its name and a download. */
function ShotModal({ images, index }: { images: Shot[]; index: number }) {
  const close = () => store.set({ modal: null });
  const closeBtn = useRef<HTMLButtonElement>(null);
  const many = images.length > 1;
  // Stepped to from another picture: the new one fades in where it stands.
  const [stepped, setStepped] = useState(false);
  const go = (step: number) => {
    setStepped(true);
    store.set({ modal: { kind: "shot", images, index: (index + step + images.length) % images.length } });
  };
  const shot = images[index]!;
  const kind = shot.kind ?? "image";
  // Pictures, text and files swipe; a player, whose own drag seeks, and a PDF's frame, which scrolls itself, don't.
  const swipes = many && (kind === "image" || kind === "text" || kind === "file");
  const swipe = useSwipe(swipes ? go : null, shot.src);
  useEffect(() => {
    if (!many) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      // A player's own arrows seek, and a field's move the caret.
      const at = e.composedPath()[0];
      if (at instanceof HTMLElement && at.closest("video, audio, input, textarea, [contenteditable]")) return;
      e.preventDefault();
      go(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const title = shot.title ?? "Screenshot";
  // A portrait picture (a phone's page) shows at a phone's width and scrolls in its
  // frame; stretched to the viewer's full width on a desktop it would blow up.
  const [tall, setTall] = useState<Record<string, boolean>>({});
  const size = kind === "image" ? (tall[shot.src] ? " dialog--tall" : "") : kind === "video" ? "" : kind === "pdf" ? " dialog--doc" : kind === "text" ? " dialog--text" : " dialog--small";
  return (
    <Dialog title={many ? `${title} · ${index + 1} of ${images.length}` : title} onClose={close} className={`dialog--shot${size}`} initial={closeBtn}>
      <div className="dialog__close shot__tools">
        {/* A phone's browser shows only a PDF's first page in a frame: the whole of it opens in a tab. */}
        {kind === "pdf" && shot.download && (
          <a className="icon-btn" href={shot.download.replace(/\?download$/, "")} target="_blank" rel="noopener" aria-label={`Open ${title} in a new tab`} title="Open in a new tab">
            <ExternalIcon />
          </a>
        )}
        {shot.download && (
          <a className="icon-btn" href={shot.download} download={title} aria-label={`Download ${title}`} title="Download">
            <DownloadIcon />
          </a>
        )}
        {many && (
          <>
            <button type="button" className="icon-btn" aria-label="Previous (Left Arrow)" title="Previous (←)" onClick={() => go(-1)}>
              <ChevronLeft />
            </button>
            <button type="button" className="icon-btn" aria-label="Next (Right Arrow)" title="Next (→)" onClick={() => go(1)}>
              <ChevronRight />
            </button>
          </>
        )}
        <button ref={closeBtn} type="button" className="icon-btn" aria-label="Close" onClick={close}>
          <Close />
        </button>
      </div>
      {/* Keyed by what it shows, so stepping on starts the next at its top, and stops a player. */}
      <div key={shot.src} ref={swipe} className={`shot__frame is-${kind}${swipes ? " shot__frame--swipe" : ""}${stepped ? " shot--in" : ""}`}>
        {kind === "image" && (
          <img className={`shot${stepped ? " shot--in" : ""}`} src={shot.src} alt={shot.alt} draggable={false} onLoad={(e) => {
              const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
              if (h > w && !tall[shot.src]) setTall((t) => ({ ...t, [shot.src]: true }));
            }} />
        )}
        {kind === "video" && <video className="shot__media" src={shot.src} controls playsInline preload="metadata" aria-label={shot.alt} />}
        {kind === "audio" && <audio className="shot__media" src={shot.src} controls preload="metadata" aria-label={shot.alt} />}
        {kind === "pdf" && <iframe className="shot__doc" src={shot.src} title={title} />}
        {kind === "text" && <TextPreview src={shot.src} />}
        {kind === "file" && (
          <div className="shot__file">
            <span className="shot__fileicon" aria-hidden="true">
              <FileIcon size={22} />
              <span className="mono">{title.split(".").pop()}</span>
            </span>
            <span className="shot__filenote">{shot.download ? "This kind of file doesn’t preview here. Download it to open it." : "This kind of file doesn’t preview here. It goes with the comment as it is."}</span>
            {shot.download && (
              <a className="btn btn--sm shot__dl" href={shot.download} download={title}>
                <DownloadIcon size={12} /> Download
              </a>
            )}
          </div>
        )}
      </div>
      <p className="shot__caption">{shot.alt}</p>
    </Dialog>
  );
}

/** A text file's words, read when it opens; the first 200,000 characters of a long one. */
function TextPreview({ src }: { src: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch(src, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => live && setText(t.length > 200_000 ? `${t.slice(0, 200_000)}\n…` : t))
      .catch(() => live && setText("This file couldn’t be read. Download it to open it."));
    return () => {
      live = false;
    };
  }, [src]);
  return <pre className="shot__text" aria-busy={text === null}>{text ?? ""}</pre>;
}

function ConfirmModal({ title, message, confirm, run, destructive, busyLabel }: { title: string; message: string; confirm: string; run: () => Promise<void> | void; destructive: boolean; busyLabel?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  const close = () => store.set({ modal: null });
  return (
    // Cancel is focused, never the confirming button (alerts.md › Buttons); a
    // confirmation that destroys nothing (Publish) is the default style, not red.
    <Dialog title={title} onClose={close} alert initial={cancelBtn} describedBy="outboard-confirm-msg" className="dialog--alert">
      <p id="outboard-confirm-msg" className="dialog__msg">
        {message}
      </p>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog__actions">
        <button ref={cancelBtn} type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className={destructive ? "btn btn--danger" : "btn btn--primary"}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await run();
              close();
            } catch (e) {
              setError(e instanceof Error ? e.message : "That didn’t work.");
              setBusy(false);
            }
          }}
        >
          {busy && busyLabel ? busyLabel : confirm}
        </button>
      </div>
    </Dialog>
  );
}

/** Move mode's layer, in Edit mode on a corpus for someone who edits: its chunk loads then. */
function MoveGate() {
  const on = useApp((s) => s.mode === "editing" && !!s.session?.corpus && !!s.session?.user.can?.edit);
  return on ? <MoveLayer /> : null;
}

/** The site's own code in outboard/mods/: fetched once the session names a build of it, never otherwise. */
let siteModsLoaded: string | null = null;
function useSiteMods(): void {
  const version = useApp((s) => s.session?.extension ?? null);
  useEffect(() => {
    if (!version || siteModsLoaded === version) return;
    siteModsLoaded = version;
    import("./site-mods.js")
      .then((m) => m.loadSiteMods(apiBase(), version))
      .catch((e: unknown) => console.error("[outboard] outboard/mods/ didn't load:", e));
  }, [version]);
}

/** While a message's box picks something on the page: what to do,
 *  and Cancel, over the bottom of the site, where the dock was. */
function PickBar({ left, compact }: { left: number | null; compact: boolean }) {
  return (
    <div className="pickbar" role="status" style={left !== null ? { left } : {}}>
      <span className="pickbar__icon" aria-hidden="true">
        <PickIcon />
      </span>
      <span className="pickbar__text">{compact ? "Tap something on the page" : "Click something, or drag over an area"}</span>
      <button type="button" className="btn btn--mini" onClick={stopPicking}>
        Cancel
      </button>
    </div>
  );
}

export function App() {
  useSiteMods();
  const viewport = useViewport();
  const prefs = useApp((s) => s.prefs);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const modal = useApp((s) => s.modal);
  const view = useApp((s) => s.view);
  const announce = useApp((s) => s.announce);
  const session = useApp((s) => s.session);
  const error = useApp((s) => s.error);
  const picking = useApp((s) => s.picking !== null);
  const [framed, setFramed] = useState(false);
  // After the first draw, a dock that opens grows out of the pill; one drawn with it was already open.
  useEffect(() => {
    const t = requestAnimationFrame(overlayDrawn);
    return () => cancelAnimationFrame(t);
  }, []);

  const compact = isCompact(viewport);
  // The split width is in the design's px, drawn at the text size; the site's room is the screen's.
  const splitPossible = viewport.w - u(prefs.splitWidth) >= MIN_SITE;
  // The theme (themes): where the dock's controls stand. Only the dock floats or splits;
  // every other layout has a shape of its own, and on a phone every panel is the sheet.
  const theme = useTheme();
  const themeSet = useThemeSettings();
  const kind = theme.layout;
  const layout: Layout = compact ? "sheet" : kind === "dock" && prefs.layout === "split" && splitPossible ? "split" : "floating";
  // The frame comes up when split opens and stays (full width) while the sidebar is hidden,
  // so hiding the sidebar never reloads the page.
  const [frameKept, setFrameKept] = useState(false);
  const preview = useApp((s) => s.preview);
  const canvas = useApp((s) => s.canvas);
  // Split on a phone: the dock is attached to the bottom edge, and the site is a
  // frame above it, as a desktop's split site is beside its column, so the page's
  // end scrolls up clear of the dock. A panel opens over the frame, which
  // keeps its size, so opening one never moves the page.
  const attached = compact && kind === "dock" && prefs.layout === "split";
  const [attachedHeight, setAttachedHeight] = useState(0);
  // The canvas holds its own frames, one per page.
  const wantFrame = !canvas && ((layout === "split" && (sidebarOpen || frameKept)) || attached || !!preview);
  useEffect(() => {
    if (layout === "split" && sidebarOpen) setFrameKept(true);
    else if (layout !== "split") setFrameKept(false);
  }, [sidebarOpen, layout]);
  const [frameEl, setFrameEl] = useState<HTMLIFrameElement | null>(null);
  useEffect(() => onPageChange(() => setFramed(page().framed)), []);

  // Only a page open in the editor widens the panel, to a comfortable line length;
  // every other panel, Review release among them, keeps the dock's own width, and the editor's
  // width is its own to drag.
  const wide = view.kind === "entry";
  const width = wide && layout === "split" ? Math.min(u(editorWidthOf(prefs)), Math.max(u(320), viewport.w - MIN_SITE)) : u(prefs.splitWidth);
  // A panel open last time opens with the dock, waiting in its loading state until the session answers.
  const showSidebar = (sidebarOpen && (session || error)) || (!session && !error && prefs.sidebarOpen);
  // Closing, the panel folds back down into the closed dock before it goes,
  // as it grew up out of it opening; split has no closed shape to fold to.
  const [leaving, setLeaving] = useState(false);
  const wasShown = useRef(false);
  useLayoutEffect(() => {
    if (showSidebar) setLeaving(false);
    else if (wasShown.current && layout !== "split") setLeaving(true);
    wasShown.current = !!showSidebar;
  }, [showSidebar, layout]);
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => setLeaving(false), 600);
    return () => window.clearTimeout(t);
  }, [leaving]);
  // The render that closes it already folds (before the effect above runs): the panel
  // stays mounted, at the height it had, rather than mounting again at its default.
  const folding = leaving || (!showSidebar && wasShown.current && layout !== "split");
  // Minimized: the theme's shapes are put away, and its release stands as a tab at the edge (minimize.tsx).
  const min = prefs.minimized && !showSidebar;
  // Something went wrong while the dock is away: it comes back to say so.
  const problem = useApp((s) => (s.flash.tone === "problem" ? s.flash.id : 0));
  useEffect(() => {
    if (problem && store.get().prefs.minimized) setMinimized(false);
  }, [problem]);
  const onLeft = useCallback(() => setLeaving(false), []);
  const frameLeft = layout === "split" && showSidebar && prefs.side === "left" ? width : 0;
  const frameWidth = layout === "split" && showSidebar ? viewport.w - width : viewport.w;

  // Escape: one layer at a time, from the top window and from the framed page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A pick for a message stops first, the box as it was.
      if (store.get().picking) {
        e.preventDefault();
        e.stopPropagation();
        stopPicking();
        return;
      }
      if (escapeTop()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (store.get().mode !== "idle") {
        e.preventDefault();
        setMode("idle");
      } else if (store.get().canvas) {
        // Let go of the page worked in, then close the canvas.
        e.preventDefault();
        if (store.get().canvas!.active) activateTile(null);
        else closeCanvas();
      } else if (store.get().preview) {
        e.preventDefault();
        setPreview(null);
      }
    };
    // The modes' keys, as the mode menu lists them: C comments, E edits, Q opens QA.
    // Never while typing, with a modifier, or behind a dialog or the search panel.
    const onModeKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const key = e.key.toUpperCase();
      if (key !== MODE_KEYS.commenting && key !== MODE_KEYS.editing && key !== MODE_KEYS.qa && key !== MINIMIZE_KEY) return;
      const s = store.get();
      if (!s.session || s.modal || (s.sidebarOpen && s.view.kind === "search") || s.draft?.open || s.mode === "editing") return;
      const target = e.composedPath()[0];
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
      const can = s.session.user.can;
      // H minimizes the dock and opens it again, unless a site's own tab took the key.
      if (key === MINIMIZE_KEY) {
        if (tabsOf(s.session.ui?.tabs).some((t) => t.panel.key === MINIMIZE_KEY)) return;
        setMinimized(!s.prefs.minimized);
      } else if (key === MODE_KEYS.commenting) setMode(s.mode === "commenting" ? "idle" : "commenting");
      else if (key === MODE_KEYS.editing && can?.edit) setMode("editing");
      else if (key === MODE_KEYS.qa && can?.agent !== "none") store.set({ popover: "qa" });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onModeKey);
    window.addEventListener("keydown", onPaletteKey, true);
    // A tab's own key, alone, as the modes': M is Chat, its box focused.
    const onTab = (e: KeyboardEvent) =>
      onTabKey(e, togglePanel, () => {
        const at = performance.now();
        const go = () => {
          const box = shadow().querySelector<HTMLElement>('.sb [aria-label^="Message "]');
          if (box) box.focus();
          else if (performance.now() - at < 1000) requestAnimationFrame(go);
        };
        requestAnimationFrame(go);
      });
    window.addEventListener("keydown", onTab);
    const pw = framed ? page().win : null;
    pw?.addEventListener("keydown", onTab);
    pw?.addEventListener("keydown", onKey);
    pw?.addEventListener("keydown", onModeKey);
    pw?.addEventListener("keydown", onPaletteKey, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onModeKey);
      window.removeEventListener("keydown", onPaletteKey, true);
      window.removeEventListener("keydown", onTab);
      pw?.removeEventListener("keydown", onTab);
      pw?.removeEventListener("keydown", onKey);
      pw?.removeEventListener("keydown", onModeKey);
      pw?.removeEventListener("keydown", onPaletteKey, true);
    };
  }, [framed]);

  // The closed dock stands where it was put — centred over the site,
  // not over a sidebar beside it — and an open floating dock rises from there.
  // Astro's dev toolbar also sits bottom centre: stand above it rather than on it.
  // A previewed page's own toolbar is inside its frame, not under the dock.
  const devToolbar = !compact && !preview && !canvas && !!page().doc.querySelector("astro-dev-toolbar");
  const at = compact || kind !== "dock" ? null : prefs.dock;
  const centred = at === null || at === "center";
  const pillStyle: React.CSSProperties = !compact && centred && (framed || (layout === "split" && showSidebar)) ? { left: frameLeft + frameWidth / 2 } : {};
  const dockBottom = devToolbar ? `calc(var(--safe-bottom) + ${u(52)}px)` : "var(--safe-bottom)";

  const onSite = !canvas || framed;

  // A bar across the top of the window (Banner, Dial's release) pushes the site down, never over it.
  const topBar = !min && ((kind === "bar" && (compact || themeSet.edge !== "bottom")) || kind === "dial");
  const topRoom = topBar ? u(kind === "dial" ? 32 : 44) : 0;
  useLayoutEffect(() => {
    if (!topRoom) return;
    const root = document.documentElement;
    const before = root.style.paddingTop;
    root.style.paddingTop = `${topRoom}px`;
    window.dispatchEvent(new Event("outboard-reposition"));
    return () => {
      root.style.paddingTop = before;
      window.dispatchEvent(new Event("outboard-reposition"));
    };
  }, [topRoom]);
  const dial = useDialBox();

  // While the site shows in a frame (split, a device preview, the canvas), the
  // window under it is held still: its scroll bar would stand beside the
  // frame's, and a wheel over the backdrop would scroll a page nobody sees.
  // The one style Outboard puts on the host page, put back as it was.
  const holdWindow = wantFrame || !!canvas;
  useEffect(() => {
    if (!holdWindow) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    // Held at the top. A phone's browser restores a reloaded page's scroll,
    // sometimes after Outboard has come up: a window held part way down leaves
    // the fixed layer measured against a collapsed toolbar and shifted under
    // the browser's own, the size bar above the screen and the dock below it.
    // Leaving the frame puts the page's place back (SiteFrame).
    const top = () => {
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    };
    top();
    window.addEventListener("scroll", top, { passive: true });
    return () => {
      window.removeEventListener("scroll", top);
      root.style.overflow = before;
    };
  }, [holdWindow]);

  // Device preview: the frame stands in the site's area, above the closed dock.
  const stage = { left: frameLeft, top: 0, width: frameWidth, height: viewport.h };
  const dockRoom = u(compact ? 104 : 96) + (devToolbar ? u(52) : 0);
  const placed = preview ? framePlacement(preview, stage, dockRoom) : null;
  const frameStyle: React.CSSProperties = placed
    ? { left: placed.box.left, top: placed.box.top, width: placed.box.width, height: placed.box.height, ...(preview?.device === "phone" ? { transform: placed.scale < 1 ? `scale(${placed.scale})` : "none" } : {}) }
    : attached
      ? { left: 0, width: viewport.w, ...(attachedHeight > 0 && !min ? { height: `calc(100dvh - ${attachedHeight}px)` } : {}) }
      : { left: frameLeft, width: frameWidth };

  return (
    <div
      className={`app lay-${kind} theme-${theme.id} surf-${theme.surface}${(compact ? [] : Object.entries(themeSet))
        .map(([k, v]) => ` t-${k}-${v}`)
        .join("")}${kind === "dial" ? (dial.left + dial.size / 2 > viewport.w / 2 ? " dial-pl" : " dial-pr") : ""}${compact ? " is-compact" : ""}${attached ? " is-attached" : ""}${min ? " is-min" : ""}${picking ? ` is-picking${layout === "split" ? "" : " is-picking-hidden"}` : ""}`}
      style={{ "--dock-bottom": dockBottom, ...(prefs.floatWidth > 0 ? { "--float-w": `${u(prefs.floatWidth)}px` } : {}), "--wide-w": `${u(editorWidthOf(prefs))}px`, "--top-room": `${topRoom}px`, "--dial-left": `${dial.left}px`, "--dial-top": `${dial.top}px`, "--dial-size": `${dial.size}px` } as React.CSSProperties}
    >
      {canvas && <Canvas stage={stage} bottom={dockRoom} />}
      {preview && !canvas && <DeviceStage preview={preview} stage={stage} bottom={dockRoom} frame={frameEl} />}
      {wantFrame && <SiteFrame style={frameStyle} device={preview?.device ?? null} src={preview?.src} onFrame={setFrameEl} />}
      {/* On the canvas, only the page worked in has pins and edits: the site under it is hidden. */}
      {onSite && <PageLayer />}
      {onSite && <EditLayer />}
      {onSite && <PeerOutlines />}
      {onSite && <MoveGate />}
      {onSite && <NewPageCanvas />}
      {(showSidebar || folding) && <Sidebar layout={layout} splitPossible={splitPossible} side={prefs.side} frameWidth={frameWidth} width={width} wide={wide} leaving={folding && !showSidebar} onLeft={onLeft} kind={kind} />}
      {/* The theme's shapes (themes): the closed dock where it has one, and what stays while a panel is open. */}
      {!min && kind === "dock" && !showSidebar && !folding && <ClosedDock style={pillStyle} at={at} swipe {...(attached ? { onHeight: setAttachedHeight } : {})} />}
      {!min && kind === "rail" && !showSidebar && !folding && <ClosedDock style={{}} at={null} className="dock--rail" />}
      {!min && kind === "bar" && !compact && <ClosedDock style={{}} at={null} className="dock--bar" />}
      {/* A phone: the release and the mode along the top, the tools as a labelled tab bar along the bottom; both stay with a panel open. */}
      {!min && kind === "bar" && compact && <ClosedDock style={{}} at={null} part="mode" className="dock--bar dock--bartop" />}
      {!min && kind === "bar" && compact && <ClosedDock style={{}} at={null} head={false} part="tools" className="dock--bar dock--tabbar" />}
      {!min && kind === "dial" && <ReleaseOutline />}
      {!min && kind === "dial" && <ReleaseShape className="dock--topbar" />}
      {!min && kind === "dial" && (!compact || (!showSidebar && !folding)) && <Dial />}
      {!min && kind === "islands" && compact && !showSidebar && !folding && <ClosedDock style={{}} at={null} className="dock--capsule" swipe />}
      {!min && kind === "islands" && !compact && <ReleaseShape className="dock--island dock--island-release" />}
      {!min && kind === "islands" && !compact && <ClosedDock style={{}} at={null} head={false} part="mode" className="dock--island dock--island-mode" />}
      {!min && kind === "islands" && !compact && !showSidebar && !folding && <ClosedDock style={{}} at={null} head={false} part="tools" className="dock--island dock--island-tools" />}
      {min && !folding && <MinTab />}
      {onSite && <SelectionButton />}
      {picking && <PickBar compact={compact} left={!compact && (framed || (layout === "split" && showSidebar)) ? frameLeft + frameWidth / 2 : null} />}
      <Composer />
      {modal?.kind === "shot" && <ShotModal images={modal.images} index={modal.index} />}
      {modal?.kind === "confirm" && <ConfirmModal title={modal.title} message={modal.message} confirm={modal.confirm} run={modal.run} destructive={modal.destructive !== false} {...(modal.busyLabel ? { busyLabel: modal.busyLabel } : {})} />}
      {modal?.kind === "newRelease" && <NewReleaseDialog />}
      <div className="sr-only" role="status" aria-live="polite">
        {announce}
      </div>
    </div>
  );
}
