// The themes (themes): which one this site uses, each person's settings for
// it, and the parts that load with it. Every built-in theme's shape — its
// layout, surface, labels and the settings it declares — is here, small,
// so the dock is laid out from the first frame; its icons, fonts and CSS are
// a chunk of their own, fetched only when it is the one picked. A mod's theme
// (outboard/mods/themes/, defineTheme) registers with the site's mods.

import type { Theme } from "../../server/theme.js";
import { flash, getApi, setPrefs } from "../actions.js";
import { store, useApp } from "../store.js";
import type { ThemeDef, ThemeFont, ThemeLayout, ThemeSettingDef } from "./types.js";

export type { ThemeDef, ThemeLayout, ThemeSettingDef } from "./types.js";

/** A theme's shape, without the parts that load with it. */
export type ThemeMeta = Omit<ThemeDef, "icons" | "fonts" | "tokens" | "css">;
type Parts = Pick<ThemeDef, "icons" | "fonts" | "tokens" | "css">;

export const DEFAULT_THEME = "harbor";

/** Outboard's own six. Harbor is the dock as it has always been, and the default. */
export const BUILT_IN: ThemeMeta[] = [
  { id: "harbor", name: "Harbor", blurb: "The dock: release row over the tools, outlined in the release’s colour", layout: "dock", surface: "outlined", labels: "never" },
  {
    id: "rail",
    name: "Rail",
    blurb: "Harbor on its side: a slim column that widens into the panel",
    layout: "rail",
    surface: "outlined",
    labels: "never",
    settings: {
      edge: { label: "Edge", choices: { left: "Left", right: "Right", bottom: "Bottom" }, default: "left" },
      length: { label: "Open height", choices: { full: "Full", half: "Half" }, default: "full" },
    },
  },
  {
    id: "dial",
    name: "Dial",
    blurb: "A ring of tools round the mode, with the release across the top",
    layout: "dial",
    surface: "shaded",
    labels: "never",
    settings: {
      placement: { label: "Placement", choices: { corner: "In a corner", free: "Drag anywhere" }, default: "corner" },
      corner: { label: "Corner", choices: { right: "Bottom right", left: "Bottom left" }, default: "right", when: { placement: "corner" } },
    },
  },
  {
    id: "banner",
    name: "Banner",
    blurb: "One full-width bar with words beside the tools; panels open as a drawer",
    layout: "bar",
    surface: "outlined",
    labels: "always",
    settings: { edge: { label: "Edge", choices: { top: "Top", bottom: "Bottom" }, default: "top" } },
  },
  { id: "ledger", name: "Ledger", blurb: "Harbor without lines: toned panels and solid icons", layout: "dock", surface: "flat", labels: "never" },
  { id: "capsule", name: "Capsule", blurb: "Release, mode and tools as three islands that grow into their panels", layout: "islands", surface: "shaded", labels: "never" },
];

const LOADERS: Record<string, () => Promise<{ default: Parts }>> = {
  rail: () => import("./builtin/rail.js"),
  dial: () => import("./builtin/dial.js"),
  banner: () => import("./builtin/banner.js"),
  ledger: () => import("./builtin/ledger.js"),
  capsule: () => import("./builtin/capsule.js"),
};

/** Themes a site's mods added (defineTheme), by id. */
const mods = new Map<string, ThemeDef>();
const listeners = new Set<() => void>();

/** A mod's theme: offered in Settings, and drawn when outboard.json names it. */
export function registerTheme(def: ThemeDef): void {
  mods.set(def.id, def);
  for (const l of listeners) l();
}
export function onThemesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function allThemes(): ThemeMeta[] {
  return [...BUILT_IN, ...[...mods.values()].filter((m) => !BUILT_IN.some((b) => b.id === m.id))];
}

function metaOf(id: string): ThemeMeta | undefined {
  return mods.get(id) ?? BUILT_IN.find((t) => t.id === id);
}

const CACHED_KEY = "outboard.theme";
/** Where the theme drawn last is kept, by name, for the next visit's first frame. */
export const DRAWN_KEY = "outboard.theme.drawn";
/** The theme named when this browser last saw the session, so the dock draws in it from the first frame. */
function cachedName(): string | undefined {
  try {
    // The one drawn last here (this person's own pick, or the site's), else the site's as last seen.
    return localStorage.getItem(DRAWN_KEY) ?? (JSON.parse(localStorage.getItem(CACHED_KEY) ?? "{}") as Theme).name;
  } catch {
    return undefined;
  }
}
const FIRST = cachedName();

/** The theme outboard.json names (or the one remembered, before the session answers), if this overlay knows it. */
export function themeIdOf(theme: Theme | undefined | null, booting = false, mine?: string): string {
  // The person's own pick first, then the site's, then Harbor.
  if (mine && metaOf(mine)) return mine;
  const name = theme?.name ?? (booting ? FIRST : undefined);
  return name && metaOf(name) ? name : DEFAULT_THEME;
}

export function currentThemeId(): string {
  const s = store.get();
  return themeIdOf(s.session?.theme, !s.session, s.session?.user.theme);
}
export function currentTheme(): ThemeMeta {
  return metaOf(currentThemeId()) ?? BUILT_IN[0]!;
}

/** The theme drawn now. Drawn again when it changes. */
export function useTheme(): ThemeMeta {
  const id = useApp((s) => themeIdOf(s.session?.theme, !s.session, s.session?.user.theme));
  return metaOf(id) ?? BUILT_IN[0]!;
}

/** The theme the site sets for anyone who hasn't picked their own. */
export function siteThemeId(): string {
  return themeIdOf(store.get().session?.theme);
}

let themeQueue: Promise<unknown> = Promise.resolve();
/** Pick my theme: at once here, then saved to my entry in users.json, so every device I sign in on follows. */
export function pickTheme(id: string): void {
  const s = store.get();
  if (!s.session || id === currentThemeId()) return;
  const before = s.session.user.theme;
  const { theme: _was, ...user } = s.session.user;
  store.set({ session: { ...s.session, user: { ...user, theme: id } } });
  themeQueue = themeQueue.then(() =>
    getApi()
      .saveMe({ theme: id })
      .catch((e: unknown) => {
        flash(e instanceof Error ? e.message : "Couldn’t save your theme.", "problem");
        const now = store.get().session;
        if (!now) return;
        const { theme: _t, ...u } = now.user;
        store.set({ session: { ...now, user: before ? { ...u, theme: before } : u } });
      }),
  );
}

/** Whether a setting shows: every setting its `when` names has that value. */
export function settingShown(def: ThemeSettingDef, values: Record<string, string>): boolean {
  return !def.when || Object.entries(def.when).every(([k, v]) => values[k] === v);
}

/** Each of a theme's settings as this person set them, or its default. */
export function settingsOf(theme: ThemeMeta, saved: Record<string, Record<string, string>>): Record<string, string> {
  const own = saved[theme.id] ?? {};
  return Object.fromEntries(Object.entries(theme.settings ?? {}).map(([k, d]) => [k, Object.hasOwn(d.choices, own[k] ?? "") ? own[k]! : d.default]));
}

/** My settings for every theme: my account's, which follow me across devices; before the session, this browser's copy. */
function savedSettings(s: { session: { user: { themeSettings?: Record<string, Record<string, string>> } } | null; prefs: { themeSettings: Record<string, Record<string, string>> } }): Record<string, Record<string, string>> {
  return s.session?.user.themeSettings ?? s.prefs.themeSettings;
}

/** This person's settings for the theme drawn now. */
export function useThemeSettings(): Record<string, string> {
  const theme = useTheme();
  const saved = useApp(savedSettings);
  return settingsOf(theme, saved);
}

export function setThemeSetting(id: string, key: string, value: string): void {
  const s = store.get();
  const all = savedSettings(s);
  const themeSettings = { ...all, [id]: { ...all[id], [key]: value } };
  // This browser's copy draws the first frame of the next visit; the account's is the one that travels.
  setPrefs({ themeSettings });
  if (!s.session) return;
  const before = s.session.user.themeSettings;
  store.set({ session: { ...s.session, user: { ...s.session.user, themeSettings } } });
  themeQueue = themeQueue.then(() =>
    getApi()
      .saveMe({ themeSettings })
      .catch((e: unknown) => {
        flash(e instanceof Error ? e.message : "Couldn’t save your theme’s settings.", "problem");
        const now = store.get().session;
        if (!now) return;
        const { themeSettings: _t, ...u } = now.user;
        store.set({ session: { ...now, user: before ? { ...u, themeSettings: before } : u } });
      }),
  );
}

/** The layout drawn now: a phone draws every theme's own phone shape, but its panels are always the sheet. */
export function useLayoutKind(): ThemeLayout {
  return useTheme().layout;
}

// ------------------------------------------------------------- the loaded parts

/** A theme's icons, fonts, tokens and CSS: the built-in themes' from their chunk, a mod's as it gave them. */
export async function loadParts(id: string): Promise<Parts> {
  if (id === DEFAULT_THEME) return {};
  const mod = mods.get(id);
  if (mod) return { icons: mod.icons, fonts: mod.fonts, tokens: mod.tokens, css: mod.css };
  const load = LOADERS[id];
  if (!load) return {};
  try {
    return (await load()).default;
  } catch {
    // A chunk that won't load (offline, a new build mid-visit): Harbor's look, in the theme's layout.
    return {};
  }
}

const added = new Set<string>();
/** A theme's fonts, added to the document (a shadow root's own @font-face is ignored) under names apart from the site's. */
export function addFonts(fonts: ThemeDef["fonts"], base: string): void {
  for (const f of [fonts?.primary, fonts?.accent]) {
    if (!f || added.has(f.family)) continue;
    added.add(f.family);
    try {
      const url = /^(https?:)?\/\//.test(f.file) || f.file.startsWith("/") || f.file.startsWith("data:") ? f.file : `${base}/fonts/${f.file}`;
      const face = new FontFace(fontName(f), `url(${url}) format('woff2')`, { weight: f.weight ?? "400", display: "swap" });
      document.fonts.add(face);
      face.load().catch(() => undefined);
    } catch {
      /* FontFace unsupported, or a host CSP: the fallbacks stand */
    }
  }
}

/** The family a theme's font is added under: apart from any of the site's own. */
export function fontName(f: ThemeFont): string {
  return `Outboard ${f.family}`;
}

/** A theme's tokens with its fonts named as they're added, under the site's own (which win). */
export function mergeTokens(parts: Parts, site: Theme): Theme {
  const t = parts.tokens ?? {};
  const fonts = parts.fonts;
  const font = {
    ...t.font,
    ...(fonts?.primary ? { primary: `"${fontName(fonts.primary)}", system-ui, -apple-system, "Segoe UI", sans-serif` } : {}),
    ...(fonts?.accent ? { accent: `"${fontName(fonts.accent)}", ui-monospace, "SF Mono", Menlo, monospace` } : {}),
  };
  return {
    color: { ...t.color, ...site.color },
    font: { ...font, ...site.font },
    radius: { ...t.radius, ...site.radius },
    space: { ...t.space, ...site.space },
  };
}
