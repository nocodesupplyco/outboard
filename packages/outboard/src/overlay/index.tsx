// The overlay (contracts §4): one `<outboard-app>` host appended to
// <body>, one open shadow root, every style inside it (tokens on :host, px
// sizes, a reset so the site's styles don't reach in), the font registered
// on the document from Outboard's own origin, nothing styled on the host page.
// React 19 renders the app; a portal layer inside the same root carries
// menus, popovers and dialogs.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { init } from "./actions.js";
import { App } from "./app.js";
// Outboard's own panels, on the pill before anything draws it.
import "./builtin-panels.js";
import { prefetchViews } from "./lazy.js";
import { setRoots } from "./layers.js";
import { computeScale, onRescale, scaleCss, setScale, setTextSize } from "./scale.js";
import { store } from "./store.js";
import css from "./overlay.css";
import { type Theme, themeDeclarations, themeSheet, withScheme } from "../server/theme.js";
import { addFonts, currentThemeId, DRAWN_KEY, loadParts, mergeTokens, onThemesChange, type ThemeDef } from "./themes/index.js";
import { setIconPack } from "./ui/icons.js";

declare global {
  interface Window {
    __outboardOverlay?: boolean;
  }
}

/** Where Outboard answers: the loader passes it on the script tag. */
function basePath(): string {
  const script = document.currentScript as HTMLScriptElement | null;
  return script?.dataset.outboardBase ?? (document.querySelector("script[data-outboard-base]") as HTMLScriptElement | null)?.dataset.outboardBase ?? "/outboard";
}

// Read while this script runs: document.currentScript is null afterwards.
const BASE = basePath();

/** The overlay's two faces, added to the document: a shadow root's own
 *  @font-face is ignored by browsers. Named apart from any the site has. */
function registerFont(base: string): void {
  const faces: [string, string, string][] = [
    ["Outboard Geist", "Geist-latin.woff2", "100 900"],
    ["Outboard Geist Mono", "GeistMono-latin.woff2", "100 900"],
  ];
  for (const [i, [family, file, weight]] of faces.entries()) {
    try {
      const face = new FontFace(family, `url(${base}/fonts/${file}) format('woff2')`, { weight, display: "swap" });
      document.fonts.add(face);
      // The first face is fetched now; the mono one when something first draws in it.
      if (i === 0) face.load().catch(() => undefined); // a host CSP may block it; the system stack takes over
    } catch {
      /* FontFace unsupported */
    }
  }
}

/** Inside the split-mode frame the parent's overlay does the work. */
function insideOurFrame(): boolean {
  try {
    return !!window.frameElement?.hasAttribute("data-outboard-frame");
  } catch {
    return false;
  }
}

/** The tokens every rule reads, computed from the base tokens: not scaled by
 *  scaleCss, since they scale themselves by --outboard-zoom. */
const TOKENS = themeSheet(":host");
const THEME_KEY = "outboard.theme";

/** The site's theme as last seen, so the dock draws in it before the session answers. */
function cachedTheme(): Theme {
  try {
    return JSON.parse(localStorage.getItem(THEME_KEY) ?? "{}") as Theme;
  } catch {
    return {};
  }
}

/** The whole shadow stylesheet: the tokens, the site's theme on top (a site's
 *  own CSS on the outboard element still wins), the zoom, then the rules. */
function sheet(z: number, theme: Theme, parts: Pick<ThemeDef, "tokens" | "fonts" | "css">): string {
  const own = themeDeclarations(mergeTokens(parts, theme));
  return `${TOKENS}${own ? `:host { ${own} }\n` : ""}:host { --outboard-zoom: ${z}; }\n${scaleCss(css, z)}${parts.css ? `\n${scaleCss(parts.css, z)}` : ""}`;
}

function mount(): void {
  if (window.__outboardOverlay || insideOurFrame()) return;
  window.__outboardOverlay = true;
  const base = BASE;
  registerFont(base);
  const host = document.createElement("outboard-app");
  host.setAttribute("data-outboard-base", base);
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  // On a page laid out wider than a phone, the overlay keeps its own size;
  // on a desktop it draws at the person's text size.
  setTextSize(store.get().prefs.textSize);
  let z = computeScale();
  setScale(z);
  let theme = cachedTheme();
  // The theme (themes): its tokens under the site's, its CSS after Outboard's own, its icons and fonts.
  let themeId = currentThemeId();
  let parts: Pick<ThemeDef, "tokens" | "fonts" | "css" | "icons"> = {};
  // A fixed colour scheme, from outboard.json, the theme or the site's CSS, read once the tokens apply.
  const paint = () => {
    style.textContent = sheet(z, theme, parts);
    const scheme = getComputedStyle(host).getPropertyValue("--outboard-color-scheme").trim();
    if (scheme === "light" || scheme === "dark") style.textContent = withScheme(style.textContent, scheme);
  };
  shadow.appendChild(style);
  host.setAttribute("data-theme", themeId);
  let rev = 0;
  let wanted = themeId;
  let render: () => void = () => {};
  /** Load a theme's parts and draw in it: the app is drawn anew, so every icon is the theme's. */
  const drawTheme = async (id: string, first = false) => {
    const next = await loadParts(id);
    if (!first && id !== wanted) return;
    parts = next;
    themeId = id;
    host.setAttribute("data-theme", id);
    setIconPack(next.icons);
    addFonts(next.fonts, base);
    paint();
    if (!first) {
      rev += 1;
      render();
    }
  };
  paint();
  let seenTheme: unknown = Symbol("unseen");
  let keptId = "";
  const follow = () => {
    const id = currentThemeId();
    if (id !== wanted) {
      wanted = id;
      void drawTheme(id);
    }
    const session = store.get().session;
    if (!session) return;
    if (id !== keptId) {
      keptId = id;
      try {
        localStorage.setItem(DRAWN_KEY, id);
      } catch {
        /* storage blocked */
      }
    }
    // The store changes on every key and drag; the session's theme rarely does.
    if (session.theme === seenTheme) return;
    seenTheme = session.theme;
    const next = session.theme ?? {};
    if (JSON.stringify(next) === JSON.stringify(theme)) return;
    theme = next;
    try {
      localStorage.setItem(THEME_KEY, JSON.stringify(theme));
    } catch {
      /* storage blocked */
    }
    paint();
  };
  store.subscribe(follow);
  // A mod's theme arrives with the site's mods, after the session.
  onThemesChange(() => {
    wanted = "";
    follow();
  });
  // A turn of the phone, or a new text size: the stylesheet follows (the resize redraws what measures).
  const redraw = () => {
    const next = computeScale();
    if (next === z) return;
    z = next;
    setScale(z);
    paint();
    window.dispatchEvent(new Event("outboard-layout"));
  };
  window.addEventListener("resize", redraw);
  onRescale(redraw);
  // Before React renders the change: the factor its lengths read is already the new one.
  store.subscribe(() => setTextSize(store.get().prefs.textSize));
  const container = document.createElement("div");
  container.className = "root";
  const layer = document.createElement("div");
  layer.className = "layer";
  shadow.append(container, layer);
  setRoots(shadow, layer, host);
  void init(base);
  const root = createRoot(container);
  render = () =>
    root.render(
      <StrictMode>
        <App key={rev} />
      </StrictMode>,
    );
  // A theme other than Harbor draws once its parts are here (a cached chunk), never in Harbor's icons first.
  if (themeId === "harbor") render();
  else void Promise.race([drawTheme(themeId, true), new Promise((r) => setTimeout(r, 1500))]).then(render);
  prefetchViews();
}

if (document.body) mount();
else document.addEventListener("DOMContentLoaded", mount, { once: true });
