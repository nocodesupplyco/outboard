// What this browser remembers (never committed): the sidebar's layout, the
// floating dock's place, width and height, the split side and width, each
// person's text size, whether the sidebar was open, and which notifications
// have been read. Every access is
// guarded — storage can throw (private windows, blocked site data).

import { textSizeOf } from "./scale.js";

export type Layout = "split" | "floating";
/** The site keeps at least this much width beside a split sidebar (design-brief §3b). */
export const MIN_SITE = 768;
export type Side = "left" | "right";
/** Where the floating dock stands along the bottom, closed or open. */
/** The phone sheet's two heights: about half the screen, or nearly all of it. */
export type SheetDetent = "medium" | "large";
export type DockAt = "left" | "center" | "right";
/** The view picked: a preview at its size, or the canvas. Null is this device's own. */
export type SavedView = { device: "phone" | "desktop"; width: number; height: number } | "canvas" | null;

export interface Prefs {
  layout: Layout;
  /** Split: the side the sidebar docks to. */
  side: Side;
  /** Floating: where the dock stands; open, its panel rises straight up from there. */
  dock: DockAt;
  /** Floating: the open dock's height, px; 0 means "up to near the top". */
  floatHeight: number;
  /** Floating: the dock's width in the design's px (FLOAT_MIN–FLOAT_MAX); 0 is its own width. */
  floatWidth: number;
  /** Split: the sidebar's width, px (320–560). */
  splitWidth: number;
  /** The page editor's width in the design's px, floating or split; 0 is its own (EDITOR_WIDTH). */
  editorWidth: number;
  sidebarOpen: boolean;
  /** A phone: the sheet's detent, kept so a panel reopens where it was left. */
  sheet: SheetDetent;
  /** The desktop text size in use: the last person signed in here's, so a reload draws at it at once. */
  textSize: number;
  /** Each person's text size, by handle: whoever signs in on this browser gets their own. */
  textSizes: Record<string, number>;
  /** Kept across reloads and release switches, so a switch doesn't drop the view. */
  view: SavedView;
  /** Each theme's settings as this person set them (themes), by theme then setting. */
  themeSettings: Record<string, Record<string, string>>;
  /** Dial, dragged anywhere: where its centre was let go, as fractions of the window. */
  dialAt: { x: number; y: number } | null;
  /** The dock put away: only its release shows, as a small tab at the window's edge, until it is opened again. */
  minimized: boolean;
}

export const DEFAULT_PREFS: Prefs = { layout: "floating", side: "right", dock: "center", floatHeight: 0, floatWidth: 0, splitWidth: 380, editorWidth: 0, sidebarOpen: false, sheet: "large", textSize: 1, textSizes: {}, view: null, themeSettings: {}, dialAt: null, minimized: false };

/** The floating dock's widths, in the design's px: its own (the closed dock's) and how far an edge takes it. */
export const FLOAT_WIDTH = 350;
export const FLOAT_MIN = 340;
export const FLOAT_MAX = 640;
/** The page editor's own width, a comfortable line length, and how wide it can be dragged. */
export const EDITOR_WIDTH = 640;
export const EDITOR_MAX = 1200;
/** The width the page editor opens at: the one it was last dragged to, else its own. */
export const editorWidthOf = (p: { editorWidth: number }): number => p.editorWidth || EDITOR_WIDTH;

const PREFS_KEY = "outboard.prefs";
const READ_KEY = "outboard.read";
const SEEN_KEY = "outboard.seen";
const OPENED_KEY = "outboard.opened";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the setting lasts for this page */
  }
}

// A hosted release lives on its own preview's address, and each
// address keeps its own storage: a switch carries the layout along in the
// link's fragment (a redirect keeps it), never sent to a server.
// A pin to land on may follow it (`&outboard-pin=…`), left in the address for the overlay.
const CARRY = /^#outboard-prefs=([^&]*)(?:&(outboard-pin=[^&]*))?$/;

/** `href` with this browser's layout carried along to another address. */
export function carryPrefs(href: string, prefs: Prefs): string {
  return `${href.replace(/#.*$/, "")}#outboard-prefs=${encodeURIComponent(JSON.stringify(prefs))}`;
}

/** The layout a link carried here, kept and taken out of the address. */
function carried(): string | null {
  try {
    const m = CARRY.exec(window.location.hash);
    if (!m) return null;
    history.replaceState(history.state, "", window.location.pathname + window.location.search + (m[2] ? `#${m[2]}` : ""));
    const raw = decodeURIComponent(m[1]!);
    JSON.parse(raw);
    write(PREFS_KEY, raw);
    return raw;
  } catch {
    return null;
  }
}

export function loadPrefs(): Prefs {
  const raw = carried() ?? read(PREFS_KEY);
  if (!raw) return { ...DEFAULT_PREFS };
  try {
    const p = JSON.parse(raw) as Partial<Prefs>;
    return {
      layout: p.layout === "split" ? "split" : "floating",
      side: p.side === "left" ? "left" : "right",
      dock: p.dock === "left" || p.dock === "right" ? p.dock : "center",
      floatHeight: typeof p.floatHeight === "number" ? p.floatHeight : 0,
      floatWidth: typeof p.floatWidth === "number" && p.floatWidth > 0 ? Math.min(FLOAT_MAX, Math.max(FLOAT_MIN, p.floatWidth)) : 0,
      splitWidth: typeof p.splitWidth === "number" ? Math.min(560, Math.max(320, p.splitWidth)) : DEFAULT_PREFS.splitWidth,
      editorWidth: typeof p.editorWidth === "number" && p.editorWidth > 0 ? Math.min(EDITOR_MAX, Math.max(FLOAT_MIN, p.editorWidth)) : 0,
      sidebarOpen: p.sidebarOpen === true,
      sheet: p.sheet === "medium" ? "medium" : "large",
      textSize: textSizeOf(p.textSize),
      textSizes: textSizes(p.textSizes),
      view: savedView(p.view),
      themeSettings: themeSettings(p.themeSettings),
      dialAt: p.dialAt && typeof p.dialAt.x === "number" && typeof p.dialAt.y === "number" ? { x: Math.min(1, Math.max(0, p.dialAt.x)), y: Math.min(1, Math.max(0, p.dialAt.y)) } : null,
      minimized: p.minimized === true,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function textSizes(v: unknown): Record<string, number> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v).map(([k, n]) => [k, textSizeOf(n)]));
}

function themeSettings(v: unknown): Record<string, Record<string, string>> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, Record<string, string>> = {};
  for (const [id, set] of Object.entries(v)) {
    if (!set || typeof set !== "object" || Array.isArray(set)) continue;
    out[id] = Object.fromEntries(Object.entries(set).filter((e): e is [string, string] => typeof e[1] === "string"));
  }
  return out;
}

function savedView(v: unknown): SavedView {
  if (v === "canvas") return v;
  if (!v || typeof v !== "object") return null;
  const { device, width, height } = v as Record<string, unknown>;
  return (device === "phone" || device === "desktop") && typeof width === "number" && typeof height === "number" ? { device, width, height } : null;
}

export function savePrefs(prefs: Prefs): void {
  write(PREFS_KEY, JSON.stringify(prefs));
}

/** Notification ids read here; null on a first visit. */
export function loadRead(): string[] | null {
  const raw = read(READ_KEY);
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function saveRead(ids: string[]): void {
  write(READ_KEY, JSON.stringify(ids.slice(-300)));
}

/** Each thread opened here, with its newest comment's time when it was last open. */
export function loadOpened(): Record<string, string> {
  try {
    const v = JSON.parse(read(OPENED_KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

export function saveOpened(opened: Record<string, string>): void {
  write(OPENED_KEY, JSON.stringify(Object.fromEntries(Object.entries(opened).slice(-500))));
}

/** The newest notification time seen when the bell was last opened: the badge counts what is newer. */
export function loadSeen(): string {
  return read(SEEN_KEY) ?? "";
}
export function saveSeen(at: string): void {
  write(SEEN_KEY, at);
}

/** The release this address last showed: the dock's row stands on it
 *  at once while the session loads, and follows the session when it comes. */
export interface LastHead {
  scope: string;
  name: string;
  hue: string;
}
const HEAD_KEY = "outboard.head";
export function loadHead(): LastHead | null {
  try {
    const h = JSON.parse(read(HEAD_KEY) ?? "null") as LastHead | null;
    return h && typeof h.scope === "string" && typeof h.name === "string" && typeof h.hue === "string" ? h : null;
  } catch {
    return null;
  }
}
export function saveHead(head: LastHead): void {
  write(HEAD_KEY, JSON.stringify(head));
}
