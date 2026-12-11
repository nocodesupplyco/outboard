// @nocodesupplyco/outboard/mods — what a site's own code in `outboard/mods/` builds on.
// A site adds tabs to Outboard's dock:
//
//   // outboard/mods/index.tsx
//   import { defineOutboard, Item, useSession } from "@nocodesupplyco/outboard/mods";
//
//   function Checklist() {
//     const session = useSession();
//     return <Item title="Proofread the pricing page" detail={session?.release.name} />;
//   }
//
//   export default defineOutboard({
//     tabs: [{ id: "checklist", label: "Launch checklist", Panel: Checklist }],
//   });
//
// Outboard builds that folder into the overlay with esbuild, from the
// repository's own files only, and the overlay loads it after its own.
// This module is the stable API: what it names keeps working across Outboard's
// minor versions. It hands a site's code nothing secret — no tokens, no keys,
// no request function — and every change still goes through Outboard's own
// actions, which the server checks against the person's role.
//
// The functions here forward to the overlay that loaded the site's code
// (`globalThis.__outboard`); React is the overlay's own, so hooks work.

import { createElement, type ComponentType, type ReactNode } from "react";

/** A tab a site adds to the dock's pill, and the panel it opens. */
export interface TabDef {
  /** Its handle: lowercase letters, digits and dashes; `ui.tabs` in outboard.json names it. */
  id: string;
  /** Its name: the tip on the pill and the panel's title, unless `ui.tabs` renames it. */
  label: string;
  /** The pill's icon: a 16px SVG drawn with `currentColor` reads best. A plain square when left out. */
  icon?: ReactNode;
  /** What the panel shows. */
  Panel: ComponentType;
  /** A count on the pill's button (0 shows none). A hook: it may use the hooks below. */
  useBadge?: () => number;
  /**
   * Its one key: a letter or a digit, pressed alone outside a field, as
   * Outboard's own tabs have M, P, I and S and the modes C, E and Q. Shown in its
   * tip and on the ⋯ menu. One already taken is left off with a warning.
   */
  key?: string;
}

/** What a site's Settings page is handed: the value it saved, and how to save another. */
export interface SettingsPageProps {
  /** What the page saved last, from outboard.json's `siteSettings.<id>`; undefined before the first save. */
  value: unknown;
  /** Save a new value (plain JSON, at most 16 KB): one commit to outboard.json, as the person. Null clears it. */
  save(value: unknown): void;
  /** Whether this person may save: their role manages Outboard. */
  canSave: boolean;
}

/**
 * A page a site adds to Settings, under the site's name. What it
 * saves is committed to outboard.json for everyone to read: words and choices,
 * never a key or a password, which belong in the deployment's secrets.
 */
export interface SettingsPageDef {
  /** Its handle: lowercase letters, digits and dashes. Also the key its value is saved under. */
  id: string;
  label: string;
  /** A line under its name on the Settings row. */
  detail?: string;
  icon?: ReactNode;
  Page: ComponentType<SettingsPageProps>;
  /** Show it to everyone signed in, read-only for those who don't manage Outboard. Default: only to those who do. */
  everyone?: boolean;
}

/** A command a site adds to ⌘K. */
export interface CommandDef {
  /** Its handle: lowercase letters, digits and dashes. */
  id: string;
  label: string;
  /** A second line, in the palette's own grey. */
  detail?: string;
  icon?: ReactNode;
  /** Other words it is found by. */
  keywords?: string[];
  /** Whether it is offered right now (on this page, for this person); every time ⌘K opens. Default: always. */
  when?: () => boolean;
  /** What it does. The palette closes first. */
  run: () => void | Promise<void>;
}

/** One of a block's fields, as its card in the editor shows it. */
export interface BlockField {
  /** Its key in the embed's `props`. */
  key: string;
  label: string;
  /** Default `text`. `link` is a path on the site or an address; `longtext` takes several lines. */
  type?: "text" | "longtext" | "number" | "boolean" | "select" | "link";
  /** `select`: its choices, as values or with labels. */
  options?: (string | { value: string; label: string })[];
  placeholder?: string;
}

/**
 * A block type a site adds to the editor: one of the site's own
 * components, written as Outboard Data's `embed` block (```` ```embed <component> ````
 * with its props as JSON in Markdown). The editor offers it in the + / menu and
 * edits its props as fields; the site renders it on the page.
 */
export interface BlockDef {
  /** The embed's `component`: what the site renders it by. */
  component: string;
  /** Its name in the menu and on its card. */
  label: string;
  /** A line under its name in the menu. */
  description?: string;
  icon?: ReactNode;
  fields?: BlockField[];
  /** Its props when it is first added. */
  defaults?: Record<string, unknown>;
}

/**
 * A theme a site adds (themes): one of Outboard's layouts, a surface, open-licensed
 * icons and fonts, and the base tokens; Settings offers it beside Outboard's own, and
 * outboard.json's `theme.name` picks it for everyone. Write it in
 * `outboard/mods/themes/<name>/` and hand it to defineOutboard's `themes`.
 */
export interface ThemeModDef {
  /** Its handle, as outboard.json's `theme.name` has it: lowercase letters, digits and dashes. */
  id: string;
  /** Its name in Settings. */
  name: string;
  /** One line under its name in Settings. */
  blurb?: string;
  /** Where the dock's controls stand: `dock` (Harbor's), `rail`, `dial`, `bar` or `islands`. */
  layout: "dock" | "rail" | "dial" | "bar" | "islands";
  /** How layers are told apart: `outlined` (lines), `shaded` (fills) or `flat`. Default `outlined`. */
  surface?: "outlined" | "shaded" | "flat";
  /** Words beside the tools' icons: `never`, `room` or `always`. Default `never`. */
  labels?: "never" | "room" | "always";
  /** Icons by the Lucide name each stands in for (`message-circle-more` is Chat, `file` Content…), as SVG
   *  markup (`import chat from "./chat.svg"`). A name left out is Lucide's. Use an openly licensed set. */
  icons?: Record<string, string>;
  /** Its fonts: a family and its woff2 (`import plex from "./plex.woff2"`, or an address). */
  fonts?: { primary?: { family: string; file: string; weight?: string }; accent?: { family: string; file: string; weight?: string } };
  /** The base tokens, under outboard.json's own: `{ color: { hue: 212, scheme: "dark" }, radius: { base: "6px" } }`. */
  tokens?: { color?: { hue?: number; saturation?: number; light?: string; dark?: string; scheme?: "auto" | "light" | "dark" }; radius?: { base?: string }; space?: { unit?: string }; font?: { size?: string } };
  /** CSS for Outboard's shadow root, after its own and the layout's (`import css from "./theme.css"`). Outboard's classes may change between versions. */
  css?: string;
  /** Settings it offers each person, under Theme in Settings: Outboard draws them with its own controls. */
  settings?: Record<string, { label: string; choices: Record<string, string>; default: string; when?: Record<string, string> }>;
}

/** A theme, as defineOutboard's `themes` takes it (themes). Only gives it its type: the overlay checks it when it loads. */
export function defineTheme(def: ThemeModDef): ThemeModDef {
  return def;
}

export interface OutboardDef {
  /** Themes to offer in Settings beside Outboard's own (themes). */
  themes?: ThemeModDef[];
  /** Tabs to add, before Settings unless `ui.tabs` orders them. */
  tabs?: TabDef[];
  /** Pages to add to Settings, under the site's name. */
  settings?: SettingsPageDef[];
  /** Commands to add to ⌘K. */
  commands?: CommandDef[];
  /** Block types to add to the editor. */
  blocks?: BlockDef[];
  /** CSS for the site's panels, added inside Outboard's shadow root. Outboard's own classes may change between versions: style your own. */
  css?: string;
}

/** Who is signed in and where: never a token or a key. */
export interface SessionInfo {
  site: { name: string; url: string };
  user: { handle: string; name: string; role: string; can: { edit: boolean; publish: boolean; manage: boolean } };
  /** The release showing: General updates (`scope` "main") or a draft. */
  release: { scope: string; name: string; live: boolean };
}

export interface PageInfo {
  path: string;
  title: string;
}

/** What the overlay hands the site's code. */
export interface OutboardRuntime {
  defineOutboard(def: OutboardDef): OutboardDef;
  Button: ComponentType<ButtonProps>;
  Item: ComponentType<ItemProps>;
  Section: ComponentType<SectionProps>;
  Empty: ComponentType<{ children: ReactNode }>;
  Loading: ComponentType<{ label?: string }>;
  useSession(): SessionInfo | null;
  usePage(): PageInfo;
  draftMessage(text: string): void;
  openTab(id: string): void;
  closePanel(): void;
  useSiteSetting(id: string): unknown;
}

export interface ButtonProps {
  children: ReactNode;
  onClick?: () => void;
  /** `primary` fills it; the default is outlined. */
  variant?: "primary";
  disabled?: boolean;
}

/** A row, as Settings draws them: an icon, a title, a line of detail, and a chevron when it opens something. */
export interface ItemProps {
  title: string;
  detail?: string;
  icon?: ReactNode;
  /** Shown at the row's end in place of the chevron. */
  hint?: ReactNode;
  onClick?: () => void;
}

/** A group of rows under an eyebrow. */
export interface SectionProps {
  title: string;
  children: ReactNode;
}

const rt = (): OutboardRuntime => {
  const g = (globalThis as { __outboard?: { ui: OutboardRuntime } }).__outboard;
  if (!g) throw new Error("@nocodesupplyco/outboard/mods runs inside Outboard's overlay: put this code in outboard/mods/.");
  return g.ui;
};

/** Add a site's tabs, Settings pages, commands and block types to Outboard. The folder's index exports what it returns (or simply calls it). */
export function defineOutboard(def: OutboardDef): OutboardDef {
  return rt().defineOutboard(def);
}

export const Button = (props: ButtonProps) => createElement(rt().Button, props);
export const Item = (props: ItemProps) => createElement(rt().Item, props);
export const Section = (props: SectionProps) => createElement(rt().Section, props);
export const Empty = (props: { children: ReactNode }) => createElement(rt().Empty, props);
export const Loading = (props: { label?: string }) => createElement(rt().Loading, props);

/** Who is signed in, their role's permissions, the site and the release showing; null while Outboard loads. */
export function useSession(): SessionInfo | null {
  return rt().useSession();
}

/** The page the person is on. */
export function usePage(): PageInfo {
  return rt().usePage();
}

/** Put a message in the chat's box, unsent: the person reads it, edits it and sends it (to @mention an agent, say). */
export function draftMessage(text: string): void {
  rt().draftMessage(text);
}

/** Open a tab's panel: one of Outboard's (`chat`, `content`, `search`, `inbox`, `settings`) or a site's. */
export function openTab(id: string): void {
  rt().openTab(id);
}

/** Close the open panel. */
export function closePanel(): void {
  rt().closePanel();
}

/** What one of the site's Settings pages saved, for the site's tabs and commands to read; undefined before it is saved. */
export function useSiteSetting(id: string): unknown {
  return rt().useSiteSetting(id);
}
