// A site's own code: what `outboard/mods/` was built into, loaded
// after the overlay's own once the session says there is one. Before it
// loads, the overlay hands it `globalThis.__outboard`: its React (so the
// site's hooks are the overlay's) and the stable API `@nocodesupplyco/outboard/mods`
// forwards to — components, a few read hooks and a few actions, never a
// token, a key or a request function. Each tab it adds is a panel like
// Outboard's own (panel-registry.ts), drawn inside an error boundary so the
// site's code can fail without taking the dock down.

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import { type ComponentType, type ReactNode } from "react";
import type { BlockDef, BlockField, OutboardDef, OutboardRuntime, CommandDef, ItemProps, PageInfo, SessionInfo, SettingsPageDef, SettingsPageProps, TabDef, ThemeModDef } from "../mods/index.js";
import { parseTheme } from "../server/theme.js";
import { BUILT_IN, registerTheme } from "./themes/index.js";
import type { IconPack, PackIcon, ThemeSettingDef } from "./themes/types.js";
import { draftMessage, getApi, releaseState, setSidebar, togglePanel } from "./actions.js";
import { addSiteBlock, addSiteCommand, addSitePage, SiteBoundary } from "./site-extend.js";
import { shadow } from "./layers.js";
import { page, pageName, pagePath } from "./page.js";
import { panelById, panels, registerPanel, TAKEN_KEYS, type PanelBodyProps } from "./panel-registry.js";
import { GENERAL_NAME } from "./format.js";
import { store, useApp } from "./store.js";
import { ChevronRight, StackIcon } from "./ui/icons.js";
import { Loading as Spinner } from "./ui/primitives.js";

const HANDLE = /^[a-z][a-z0-9-]{0,39}$/;

function useSession(): SessionInfo | null {
  const session = useApp((s) => s.session);
  return React.useMemo(() => {
    if (!session) return null;
    const active = session.release && !session.release.published ? session.release : null;
    const can = session.user.can;
    return {
      site: { name: session.site.name, url: session.site.url },
      user: { handle: session.user.handle, name: session.user.name, role: session.user.role, can: { edit: !!can?.edit, publish: !!can?.publish, manage: !!can?.manage } },
      release: { scope: session.scope, name: active?.name ?? GENERAL_NAME, live: releaseState(session) === "live" },
    };
  }, [session]);
}

function usePage(): PageInfo {
  // Drawn again when the panel is, which a navigation does.
  useApp((s) => s.view);
  // The page alone: pageMeta also reads the page's problems, a comment's business.
  return { path: pagePath(), title: pageName(page().doc) };
}

function Item({ title, detail, icon, hint, onClick }: ItemProps) {
  const inner = (
    <>
      {icon && (
        <span className="item__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="item__text">
        <span className="item__title">{title}</span>
        {detail && <span className="item__detail">{detail}</span>}
      </span>
      {(hint || onClick) && (
        <span className="item__hint" aria-hidden="true">
          {hint ?? <ChevronRight size={12} />}
        </span>
      )}
    </>
  );
  const cls = `item${icon ? "" : " item--bare"}`;
  return onClick ? (
    <button type="button" className={cls} onClick={onClick}>
      {inner}
    </button>
  ) : (
    <div className={`${cls} item--still`}>{inner}</div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = React.useId();
  return (
    <div className="set__group" role="group" aria-labelledby={id}>
      <div className="palette__section" id={id}>
        {title}
      </div>
      {children}
    </div>
  );
}

const added = new Set<string>();

function addTab(tab: TabDef): void {
  if (!tab || typeof tab !== "object" || typeof tab.id !== "string" || !HANDLE.test(tab.id)) {
    console.warn("[outboard] outboard/mods/: a tab's id must be lowercase letters, digits and dashes; left out.", tab);
    return;
  }
  // Outboard's own five keep their handles: a site renames them with ui.tabs, and replaces one by forking.
  if (panelById(tab.id) && !added.has(tab.id)) {
    console.warn(`[outboard] outboard/mods/: ${tab.id} is one of Outboard's own tabs; left out. Rename it with ui.tabs in outboard.json.`);
    return;
  }
  if (typeof tab.Panel !== "function" && typeof tab.Panel !== "object") {
    console.warn(`[outboard] outboard/mods/: the ${tab.id} tab has no Panel; left out.`);
    return;
  }
  added.add(tab.id);
  // Its one key: a letter or digit no mode, Search or other tab answers to.
  let key: string | undefined;
  if (tab.key !== undefined) {
    const k = typeof tab.key === "string" ? tab.key.trim().toUpperCase() : "";
    if (!/^[A-Z0-9]$/.test(k)) console.warn(`[outboard] outboard/mods/: the ${tab.id} tab's key must be one letter or digit; left off.`);
    else if (TAKEN_KEYS.has(k) || panels().some((p) => p.key === k && p.id !== tab.id)) console.warn(`[outboard] outboard/mods/: ${k} is already a key in Outboard; the ${tab.id} tab has none.`);
    else key = k;
  }
  const Panel = tab.Panel as ComponentType;
  const label = typeof tab.label === "string" && tab.label.trim() ? tab.label.trim().slice(0, 24) : tab.id;
  const Body = (_: PanelBodyProps) => (
    <SiteBoundary what={`The ${tab.id} tab`}>
      <div className="set site-panel">
        <Panel />
      </div>
    </SiteBoundary>
  );
  registerPanel(
    {
      id: tab.id,
      label,
      icon: () => tab.icon ?? <StackIcon />,
      ...(tab.useBadge ? { useBadge: tab.useBadge } : {}),
      ...(key ? { key } : {}),
      owns: ["site"],
      match: (view) => view.kind === "site" && view.id === tab.id,
      open: () => ({ kind: "site", id: tab.id }),
      isHome: () => true,
      useTitle: (name) => name,
      escapeCloses: () => true,
      Body,
    },
    "settings",
  );
}

let sheet: HTMLStyleElement | null = null;

const words = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const isComponent = (v: unknown): boolean => typeof v === "function" || (typeof v === "object" && v !== null);

/** A Settings page: under the site's name, its value saved to outboard.json's `siteSettings`. */
function addSettingsPage(page: SettingsPageDef): void {
  if (!page || typeof page !== "object" || typeof page.id !== "string" || !HANDLE.test(page.id)) return void console.warn("[outboard] outboard/mods/: a settings page's id must be lowercase letters, digits and dashes; left out.", page);
  if (!isComponent(page.Page)) return void console.warn(`[outboard] outboard/mods/: the ${page.id} settings page has no Page; left out.`);
  const detail = words(page.detail, 80);
  addSitePage({ id: page.id, label: words(page.label, 40) ?? page.id, ...(detail ? { detail } : {}), ...(page.icon ? { icon: page.icon } : {}), Page: page.Page as ComponentType<SettingsPageProps>, everyone: page.everyone === true });
}

/** A ⌘K command. */
function addCommand(command: CommandDef): void {
  if (!command || typeof command !== "object" || typeof command.id !== "string" || !HANDLE.test(command.id)) return void console.warn("[outboard] outboard/mods/: a command's id must be lowercase letters, digits and dashes; left out.", command);
  if (typeof command.run !== "function") return void console.warn(`[outboard] outboard/mods/: the ${command.id} command has no run; left out.`);
  const detail = words(command.detail, 80);
  addSiteCommand({
    id: command.id,
    label: words(command.label, 60) ?? command.id,
    ...(detail ? { detail } : {}),
    ...(command.icon ? { icon: command.icon } : {}),
    keywords: Array.isArray(command.keywords) ? command.keywords.filter((k): k is string => typeof k === "string").slice(0, 20) : [],
    ...(typeof command.when === "function" ? { when: command.when } : {}),
    run: command.run,
  });
}

const COMPONENT = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const FIELD_TYPES = new Set(["text", "longtext", "number", "boolean", "select", "link"]);

/** A block type: an embed by its component, its props edited as fields. */
function addBlock(block: BlockDef): void {
  if (!block || typeof block !== "object" || typeof block.component !== "string" || !COMPONENT.test(block.component)) return void console.warn("[outboard] outboard/mods/: a block's component must be a name like pricing-card; left out.", block);
  const fields: BlockField[] = [];
  for (const f of Array.isArray(block.fields) ? block.fields : []) {
    if (!f || typeof f.key !== "string" || !f.key || fields.some((x) => x.key === f.key)) continue;
    const type = typeof f.type === "string" && FIELD_TYPES.has(f.type) ? f.type : "text";
    const options = type === "select" && Array.isArray(f.options) ? f.options.filter((o) => typeof o === "string" || (o && typeof o.value === "string")) : undefined;
    fields.push({ key: f.key, label: words(f.label, 40) ?? f.key, type, ...(options ? { options } : {}), ...(words(f.placeholder, 80) ? { placeholder: words(f.placeholder, 80)! } : {}) });
  }
  const description = words(block.description, 80);
  addSiteBlock({
    component: block.component,
    label: words(block.label, 40) ?? block.component,
    ...(description ? { description } : {}),
    ...(block.icon ? { icon: block.icon } : {}),
    fields,
    ...(block.defaults && typeof block.defaults === "object" && !Array.isArray(block.defaults) ? { defaults: JSON.parse(JSON.stringify(block.defaults)) as Record<string, unknown> } : {}),
  });
}

function useSiteSetting(id: string): unknown {
  const value = useApp((s) => s.settings?.siteSettings?.[id]);
  const loaded = useApp((s) => !!s.settings);
  React.useEffect(() => {
    if (loaded) return;
    void getApi()
      .settings()
      .then((settings) => (store.get().settings ? undefined : store.set({ settings })))
      .catch(() => undefined);
  }, [loaded]);
  return value;
}

const LAYOUTS = ["dock", "rail", "dial", "bar", "islands"] as const;

/** One SVG, as a theme's icon: its viewBox, its markup, and a stroke width when it is drawn in lines. */
function packIcon(svg: string): PackIcon | null {
  const open = /<svg\b([^>]*)>/s.exec(svg);
  if (!open || !svg.includes("</svg>")) return null;
  const attrs = open[1]!;
  const stroke = /stroke="currentColor"/.test(attrs) || /fill="none"/.test(attrs);
  const width = Number(/stroke-width="([\d.]+)"/.exec(attrs)?.[1] ?? 2);
  return { v: /viewBox="([^"]+)"/.exec(attrs)?.[1] ?? "0 0 24 24", b: svg.slice(open.index + open[0].length, svg.lastIndexOf("</svg>")).trim(), ...(stroke ? { s: width } : {}) };
}

/** A site's theme (themes), checked: a bad one is left out with a warning, never half-drawn. */
function addTheme(t: ThemeModDef): void {
  const bad = (why: string) => console.warn(`[outboard] theme ${JSON.stringify(t?.id)} is left out: ${why}`);
  if (!t || typeof t !== "object" || typeof t.id !== "string" || !HANDLE.test(t.id)) return bad("its id is lowercase letters, digits and dashes");
  if (BUILT_IN.some((b) => b.id === t.id)) return bad("that id is one of Outboard's own themes");
  if (typeof t.name !== "string" || !t.name.trim()) return bad("it needs a name");
  if (!LAYOUTS.includes(t.layout)) return bad(`its layout is one of ${LAYOUTS.join(", ")}`);
  const icons: IconPack = {};
  for (const [name, svg] of Object.entries(t.icons ?? {})) {
    const icon = typeof svg === "string" ? packIcon(svg) : null;
    if (icon) icons[name] = icon;
    else console.warn(`[outboard] theme ${t.id}: icon ${name} is not an SVG; Lucide's stands.`);
  }
  const warn = (m: string) => console.warn(`[outboard] theme ${t.id}: ${m.replace(/^outboard\.json › theme\./, "tokens.")}`);
  const settings: Record<string, ThemeSettingDef> = {};
  for (const [key, d] of Object.entries(t.settings ?? {})) {
    if (d && typeof d.label === "string" && d.choices && typeof d.choices === "object" && Object.hasOwn(d.choices, d.default)) settings[key] = { label: d.label, choices: d.choices, default: d.default, ...(d.when ? { when: d.when } : {}) };
    else warn(`setting ${key} needs a label, its choices and a default among them`);
  }
  registerTheme({
    id: t.id,
    name: t.name.trim(),
    ...(t.blurb ? { blurb: t.blurb } : {}),
    layout: t.layout,
    surface: t.surface ?? "outlined",
    labels: t.labels ?? "never",
    icons,
    ...(t.fonts ? { fonts: t.fonts } : {}),
    tokens: parseTheme(t.tokens ?? {}, warn),
    ...(typeof t.css === "string" ? { css: t.css } : {}),
    settings,
  });
}

function defineOutboard(def: OutboardDef): OutboardDef {
  if (!def || typeof def !== "object") return def;
  for (const tab of Array.isArray(def.tabs) ? def.tabs : []) addTab(tab);
  for (const page of Array.isArray(def.settings) ? def.settings : []) addSettingsPage(page);
  for (const command of Array.isArray(def.commands) ? def.commands : []) addCommand(command);
  for (const block of Array.isArray(def.blocks) ? def.blocks : []) addBlock(block);
  for (const theme of Array.isArray(def.themes) ? def.themes : []) addTheme(theme);
  if (typeof def.css === "string" && def.css.trim()) {
    sheet ??= shadow().appendChild(document.createElement("style"));
    sheet.textContent = def.css;
  }
  return def;
}

const runtime: OutboardRuntime = {
  defineOutboard,
  Button: ({ children, onClick, variant, disabled }) => (
    <button type="button" className={`btn btn--sm${variant === "primary" ? " btn--primary" : ""}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
  Item,
  Section,
  Empty: ({ children }) => (
    <div className="empty">
      <p>{children}</p>
    </div>
  ),
  Loading: ({ label }) => <Spinner label={label ?? "Loading…"} />,
  useSession,
  usePage,
  draftMessage,
  openTab: (id) => {
    const s = store.get();
    if (!(s.sidebarOpen && panelById(id) && s.view.kind === "site" && s.view.id === id)) togglePanel(id);
  },
  closePanel: () => setSidebar(false),
  useSiteSetting,
};

/** Load the site's built code: it registers its tabs as it runs. A version
 *  ending in `i` uses `@nocodesupplyco/outboard/mods/internal` (an ejected piece), whose
 *  modules load first. */
export async function loadSiteMods(base: string, version: string): Promise<void> {
  const internal = version.endsWith("i") ? (await import("./internal.js")).modules : undefined;
  (globalThis as { __outboard?: unknown }).__outboard = { React, ReactDOM, jsxRuntime, ui: runtime, internal };
  await import(/* @vite-ignore */ `${base}/mods.js?v=${encodeURIComponent(version)}`);
}
