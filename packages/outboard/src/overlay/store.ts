// One small store for the whole overlay: a plain object, replaced on every
// change, read through useSyncExternalStore with a selector. No state
// library. Selectors must return a stable value (a field, a primitive) —
// derive lists in components with useMemo.

import type { SkillsView } from "../server/types.js";
import { useSyncExternalStore } from "react";
import type { Present } from "../server/presence.js";
import type { Anchor, EditableSettings, EntryDoc, NotificationKind, UserEntry, Thread, ThreadMeta } from "../server/types.js";
import type { ListTab } from "./list.js";
import type { Session } from "./api.js";
import type { SortOrder } from "./list.js";
import type { CanvasPage } from "./canvas-layout.js";
import type { Preview } from "./device.js";
import type { ReleasePagesState } from "./release-list.js";
import type { PendingFile } from "./files.js";
import type { Publishing } from "./publishing.js";
import { loadHead, loadPrefs, loadOpened, loadRead, loadSeen, type Prefs } from "./prefs.js";

/** A flash's mark: done, a check; info, an i that claims nothing happened; problem, the red i of a notice that still runs out. */
export type FlashTone = "done" | "info" | "problem";

/** The dock's panel shows comments (the list or a thread), pages and
 *  content (the navigator or one entry in the fallback editor), the
 *  notifications, or a release's review — each opened from the pill. */
export type View =
  | { kind: "list" }
  /** `from`: the notification it was opened from, which Back returns to. */
  | { kind: "thread"; id: string; from?: string }
  /** One notification in full. */
  | { kind: "alert"; id: string }
  | { kind: "content" } | { kind: "entry"; id: string } | { kind: "release"; slug: string } | { kind: "alerts" } | { kind: "search" }
  /** Every published release, to undo one. */
  | { kind: "past" }
  /** Settings: the panel, or one of its pages — your profile, the users, the agents (one by
   *  its handle, or "new"), the prompts (one by its id). */
  /** A tab a site added in outboard/mods/, by its handle. */
  | { kind: "site"; id: string }
  | { kind: "settings"; sub?: "agents" | "tasks" | "skills" | "users" | "profile" | "mcp" | "theme" | "notifications" | "site"; id?: string };

export interface Draft {
  anchor: Anchor;
  page: Thread["page"];
  meta: ThreadMeta;
  /** The element the pin attaches to, while it is on the page. */
  element: Element | null;
  /** The selected words, for a comment on text (anchor.quote). */
  range: Range | null;
  label: string;
  text: string;
  /** Collapsed by Escape or a click outside: the draft pin stays, the text kept. */
  open: boolean;
  shot: Promise<string | null>;
  /** Files to send with it. */
  files: PendingFile[];
  error: string | null;
  /** Not a comment but an ask for other words: the same box, its
   *  words sent to the writer's quick model and nothing saved. */
  suggest?: boolean;
  /** Opened by a press that held: its box starts listening. */
  dictate?: "now";
  /** When that press lifted: what it said is all, or it said nothing yet and the box listens on. */
  lifted?: number;
}

/** Something on the page picked for a message from its box: what a
 *  comment's pin would mark there, and the picture taken as it was picked. */
export interface PageRef {
  id: number;
  anchor: Anchor;
  page: Thread["page"];
  meta: ThreadMeta;
  label: string;
  shot: Promise<string | null>;
  /** The picture, once taken: the box's chip shows it. */
  thumb: string | null;
}

/** Suggested rewrites for the words being edited: what was asked
 *  about, the options that came back, and which one the page shows now
 *  (-1: the words as they were). Lives as long as the edit does, so the
 *  bar on the page can step through them after the box is closed. */
export interface Suggestions {
  /** The words asked about, how they are written, and the passage they are part of when only a selection is. */
  text: string;
  kind: "plain" | "inline" | "label";
  within?: string;
  /** Where they sit: the page, and the heading above them. */
  page?: string;
  context?: string;
  phase: "idle" | "loading" | "ready" | "failed";
  options: string[];
  active: number;
  /** An option under the pointer: shown while it is, without becoming the choice. */
  hover: number | null;
  error?: string;
}

export type Popover = null | "mode" | "qa";

/** Commenting pins comments; editing changes the words in place (Edit mode). */
export type Mode = "idle" | "commenting" | "editing";

/** One thing in the viewer: a screenshot, a before or after, an attached
 *  image, or any attached file, previewed as what it is. */
export interface Shot {
  src: string;
  alt: string;
  title?: string;
  download?: string;
  /** What it previews as; a picture when left out. "file" has no preview: its name and a download. */
  kind?: "image" | "video" | "audio" | "pdf" | "text" | "file";
}

export type Modal =
  | null
  | { kind: "shot"; images: Shot[]; index: number }
  | { kind: "confirm"; title: string; message: string; confirm: string; run: () => Promise<void> | void; destructive?: boolean; busyLabel?: string }
  | { kind: "newRelease" };

export interface State {
  /** Bumped when a panel registers after the first draw (a site's own), so the pill draws it. */
  panelsAt: number;
  session: Session | null;
  /** A sentence for the person when loading fails. */
  error: string | null;
  scope: string;
  threads: Thread[];
  /** General feedback, kept for notifications while a release is active. */
  mainThreads: Thread[];
  loaded: boolean;
  mode: Mode;
  /** The mode the pill's button toggles: the last one chosen from its menu. */
  modeChoice: "commenting" | "editing";
  sidebarOpen: boolean;
  view: View;
  /** Outboard's settings as Settings last read or saved them; null until asked. */
  settings: EditableSettings | null;
  /** The site's instructions and skills as the active draft holds them, and that draft's scope; null until asked. */
  skills: { scope: string; view: SkillsView } | null;
  /** Everyone who can sign in, as an admin's Users page last read or saved them; null until asked. */
  people: UserEntry[] | null;
  tab: ListTab;
  /** Resolved shows General updates' published comments too. */
  showPublished: boolean;
  query: string;
  sort: SortOrder;
  tagFilter: string[];
  /** The panel's search bar is out: one bar, toggled from the panel's head, for chat, pages and notifications. */
  finding: boolean;
  /** What Pages and Notifications are filtered by; the chat's is `query`. */
  pageQuery: string;
  /** Where Content is: a section's id, then the folders gone into; empty is its list of sections. Kept for the tab. */
  contentAt: string[];
  /** Content's level is being arranged: grips to drag, things open on Done. */
  arranging: boolean;
  /** A hand-made folder whose name is being typed, a new one's first. */
  renamingFolder: string | null;
  alertQuery: string;
  /** The Inbox shows one kind of notification; null shows them all, newest first. */
  alertKind: NotificationKind | null;
  draft: Draft | null;
  /** A box picking something on the page: Comment mode is on for it,
   *  and `back` is the mode to return to. `box` is "chat" or a thread's id. */
  picking: { box: string; back: Mode } | null;
  /** What each box has picked, waiting to go with its message. */
  picked: Record<string, PageRef>;
  suggest: Suggestions | null;
  /** Words put in the chat's box for the person to read and send — a review's "Resolve with"; the nonce repeats it. */
  chatDraft: { text: string; nonce: number } | null;
  /** What the chat box's next message is about, shown as a chip in it: Outboard's settings, from Settings › Ask an agent. */
  chatAbout: "settings" | null;
  /** The card and pin shown as current. */
  selected: string | null;
  /** A pulse request for a pin: the nonce restarts the animation. */
  pulse: { id: string; nonce: number } | null;
  /** Threads on this page whose element is gone. */
  orphans: string[];
  popover: Popover;
  /** The search panel (⌘K): searching, or naming a new page. */
  palette: null | "search" | "newPage";
  /** Who else is in Outboard now (presence beats; never committed). */
  present: Present[];
  modal: Modal;
  /** The comment being edited in place: `<thread id>/<comment id>`. */
  editing: string | null;
  /** Upload progress (0–1) of files on their way, by the stand-in names their comment lists. */
  uploads: Record<string, number>;
  prefs: Prefs;
  read: string[];
  /** Threads opened here: thread id → its newest comment's time when last open. */
  opened: Record<string, string>;
  seen: string;
  /** The polite live region's sentence. */
  announce: string;
  /** A short visible confirmation (Link copied), shown in the dock until it runs out or is dismissed; each new one has a new id. */
  /** A confirmation in the dock; its tone sets its mark: a check only for what went through. */
  flash: { text: string; id: number; tone?: FlashTone };
  /** A problem that stays on screen until dismissed (a save that failed). */
  notice: string | null;
  /** Edits to entries not yet saved, by entry id — leaving the editor never loses them. `base` is the entry as the edits started from it, for merging with a teammate's save. */
  unsaved: Record<string, { version: string; doc: EntryDoc; base?: EntryDoc }>;
  /** The list's scroll offset, restored when a thread closes; null keeps it at the end, by the newest message. */
  listScroll: number | null;
  /** A deep link to a thread outside the active scope. */
  elsewhere: string | null;
  /** The site shown as the other kind of device; null shows it as this one. */
  preview: Preview | null;
  /** The canvas a touch device's preview was opened from, by a tap on a page: its Back returns to it. */
  behind: CanvasState | null;
  /** The canvas: pages side by side, the one being worked in, and where to go next. */
  canvas: CanvasState | null;
  /** The active release's pages: Pages lists them first, the canvas lays them out. */
  releasePages: ReleasePagesState | null;
  /** A change saved here is still building: Publish waits for it (the build it publishes). */
  building: boolean;
  /** The release just chosen in the dock, shown at once while its page is on the way. */
  switching: { scope: string; name: string; hue: string } | null;
  /** A publish on its way to the live site: the dock shows each step. */
  publishing: Publishing | null;
}

export interface CanvasState {
  /** The pages it shows when it isn't the release's; the release's come from `releasePages`, so pages added show at once. */
  pages: CanvasPage[];
  release: boolean;
  /** What the pages are, for the canvas's bar: "Draft pages", "All pages". */
  label: string;
  /** The tile whose page takes clicks, comments and edits; null when none does. */
  active: string | null;
  /** A request to bring a tile into view (the nonce repeats it), and a comment to show once its page is up. */
  focus: { id: string; nonce: number; thread?: string } | null;
  /** The device preview it was opened from, shown again when it closes. */
  from?: Preview | null;
  /** The page being looked at when it opened: a phone's canvas opens on it. */
  here?: string;
}

type Listener = () => void;

function createStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<Listener>();
  return {
    get: () => state,
    set(patch: Partial<T> | ((s: T) => Partial<T>)) {
      const next = typeof patch === "function" ? patch(state) : patch;
      let changed = false;
      for (const k in next) if (!Object.is(state[k], next[k])) changed = true;
      if (!changed) return;
      state = { ...state, ...next };
      for (const l of listeners) l();
    },
    subscribe(l: Listener) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

const firstRead = loadRead();

/** The mode survives a reload in the same tab — a save in Edit mode reloads the page under you. */
const MODE_KEY = "outboard-mode";
function savedMode(): Mode {
  try {
    const m = sessionStorage.getItem(MODE_KEY);
    return m === "commenting" || m === "editing" ? m : "idle";
  } catch {
    return "idle";
  }
}
export function rememberMode(mode: Mode): void {
  try {
    sessionStorage.setItem(MODE_KEY, mode);
  } catch {
    /* private mode: forget it */
  }
}
const startMode = savedMode();

/** Where Content was left survives a reload in the tab, as the mode does. */
const CONTENT_AT_KEY = "outboard-content-at";
function savedContentAt(): string[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(CONTENT_AT_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) && raw.every((x) => typeof x === "string") ? raw : [];
  } catch {
    return [];
  }
}
export function rememberContentAt(at: string[]): void {
  try {
    if (at.length) sessionStorage.setItem(CONTENT_AT_KEY, JSON.stringify(at));
    else sessionStorage.removeItem(CONTENT_AT_KEY);
  } catch {
    /* private mode: kept in memory only */
  }
}

/** The dock's panel survives a page change in the tab, as Content's place does: a page
 *  opened from Pages lands with Pages still open where it was. Only the panels'
 *  own pages come back; a thread, an entry or a notification starts at its list. */
const VIEW_KEY = "outboard-view";
function savedView(): View {
  try {
    const v = JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? "null") as View | null;
    if (!v || typeof v !== "object") return { kind: "list" };
    switch (v.kind) {
      case "content":
      case "alerts":
      case "past":
        return { kind: v.kind };
      case "release":
        return typeof v.slug === "string" ? { kind: "release", slug: v.slug } : { kind: "list" };
      case "site":
        return typeof v.id === "string" ? { kind: "site", id: v.id } : { kind: "list" };
      case "settings":
        return { kind: "settings", ...(typeof v.sub === "string" ? { sub: v.sub } : {}), ...(typeof v.id === "string" ? { id: v.id } : {}) };
      default:
        return { kind: "list" };
    }
  } catch {
    return { kind: "list" };
  }
}
function rememberViewKind(view: View): void {
  try {
    if (view.kind === "list") sessionStorage.removeItem(VIEW_KEY);
    else sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {
    /* private mode: the dock opens on chat */
  }
}

/** The session as this tab last read it: a page change draws the dock with it at
 *  once, open where it was, rather than a loading state, while the fresh read follows. It
 *  holds nothing the page couldn't ask for itself; signing out forgets it. */
const SESSION_KEY = "outboard-session";
function savedSession(): Session | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as Session | null;
    if (!s || typeof s !== "object" || !s.user || typeof s.scope !== "string") return null;
    // A release switch saves the head it goes to: a session of another scope is stale.
    const head = loadHead();
    return head && head.scope !== s.scope ? null : s;
  } catch {
    return null;
  }
}
export function rememberSession(session: Session | null): void {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* private mode, or too big: the next page reads it first */
  }
}
const startSession = savedSession();
const startPrefs = loadPrefs();

/** Unsaved entry edits survive a reload in the tab too (a save elsewhere reloads the page). */
const UNSAVED_KEY = "outboard-unsaved";
function savedUnsaved(): State["unsaved"] {
  try {
    const raw = sessionStorage.getItem(UNSAVED_KEY);
    return raw ? (JSON.parse(raw) as State["unsaved"]) : {};
  } catch {
    return {};
  }
}
export function rememberUnsaved(unsaved: State["unsaved"]): void {
  try {
    if (Object.keys(unsaved).length) sessionStorage.setItem(UNSAVED_KEY, JSON.stringify(unsaved));
    else sessionStorage.removeItem(UNSAVED_KEY);
  } catch {
    /* private mode: kept in memory only */
  }
}

export const store = createStore<State>({
  session: startSession,
  error: null,
  scope: startSession?.scope ?? "main",
  skills: null,
  threads: [],
  mainThreads: [],
  present: [],
  loaded: false,
  mode: startMode,
  modeChoice: startMode === "editing" ? "editing" : "commenting",
  // With the session remembered, the dock opens as it was left at once; else when the session answers.
  sidebarOpen: !!startSession && startPrefs.sidebarOpen,
  view: savedView(),
  panelsAt: 0,
  settings: null,
  people: null,
  tab: "open",
  showPublished: false,
  query: "",
  sort: "oldest",
  tagFilter: [],
  finding: false,
  pageQuery: "",
  contentAt: savedContentAt(),
  arranging: false,
  renamingFolder: null,
  alertQuery: "",
  alertKind: null,
  draft: null,
  picking: null,
  picked: {},
  suggest: null,
  chatDraft: null,
  chatAbout: null,
  selected: null,
  pulse: null,
  orphans: [],
  popover: null,
  palette: null,
  modal: null,
  editing: null,
  uploads: {},
  prefs: startPrefs,
  read: firstRead ?? [],
  opened: loadOpened(),
  seen: loadSeen(),
  announce: "",
  building: false,
  switching: null,
  publishing: null,
  flash: { text: "", id: 0 },
  notice: null,
  unsaved: savedUnsaved(),
  listScroll: null,
  elsewhere: null,
  preview: null,
  canvas: null,
  behind: null,
  releasePages: null,
});

// The panel showing and the session are kept for the tab as they change.
{
  let last = store.get();
  store.subscribe(() => {
    const s = store.get();
    if (s.view !== last.view) rememberViewKind(s.view);
    if (s.session !== last.session) rememberSession(s.session);
    last = s;
  });
}

/** True on a browser's first visit, so existing notifications start read. */
export const FIRST_VISIT = firstRead === null;

export function useApp<R>(select: (s: State) => R): R {
  return useSyncExternalStore(store.subscribe, () => select(store.get()), () => select(store.get()));
}
