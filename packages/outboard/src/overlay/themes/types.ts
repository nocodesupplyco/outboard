// What a theme is (themes): a level above the ten base tokens. A
// theme picks where the dock's controls stand (its layout), how its layers
// are told apart (its surface), whether tools carry words, its icons and its
// fonts, then sets the tokens. Outboard ships six; a site adds its own as a
// mod in outboard/mods/themes/<name>/ (defineTheme). outboard.json's
// `theme.name` picks one for everyone; the settings a theme declares are
// each person's own, kept in this browser like the layout always was.

import type { Theme } from "../../server/theme.js";

/** Where the dock's controls stand.
 *  dock     the release row over the pill, bottom centre (Harbor, today's)
 *  rail     one slim column at a side; a panel widens the same shape
 *  dial     a ring of tools round the mode, in a corner; a release bar on top
 *  bar      one full-width bar with words beside the icons; a panel is a drawer
 *  islands  release, mode and tools as three islands; each grows into its panel */
export type ThemeLayout = "dock" | "rail" | "dial" | "bar" | "islands";
/** How a theme tells its layers apart: lines (today), fills, or flat tones with no lines. */
export type ThemeSurface = "outlined" | "shaded" | "flat";
/** Words beside the tools' icons. */
export type ThemeLabels = "never" | "room" | "always";

/** One icon, in the pack's own drawing: its viewBox, its markup, and a stroke width when it is drawn in lines. */
export interface PackIcon {
  v: string;
  b: string;
  /** Drawn as lines this wide (in its viewBox's units); filled when absent. */
  s?: number;
}
/** Icons by the Lucide name each stands in for; a name left out is Lucide's. */
export type IconPack = Record<string, PackIcon>;

/** A font a theme brings: its family and the woff2 Outboard serves for it. */
export interface ThemeFont {
  family: string;
  /** A file under Outboard's /fonts/ (built in), or an address (a mod's, served by the site). */
  file: string;
  /** Its weights, "100 900" for a variable font. Default "400". */
  weight?: string;
}

/** A setting a theme declares (themes): Outboard draws it under Theme in Settings with its own controls. */
export interface ThemeSettingDef {
  label: string;
  /** Each choice's value and its words. */
  choices: Record<string, string>;
  default: string;
  /** Shown only while other settings have these values. */
  when?: Record<string, string>;
}

export interface ThemeDef {
  /** Its handle, as outboard.json's `theme.name` has it. */
  id: string;
  /** Its name in Settings. */
  name: string;
  /** One line under its name in Settings. */
  blurb?: string;
  layout: ThemeLayout;
  surface: ThemeSurface;
  labels: ThemeLabels;
  icons?: IconPack;
  fonts?: { primary?: ThemeFont; accent?: ThemeFont };
  /** Base tokens under the site's own: outboard.json's theme block still wins. */
  tokens?: Theme;
  /** CSS for the shadow root, read under `:host([data-theme="<id>"])`. */
  css?: string;
  settings?: Record<string, ThemeSettingDef>;
}
