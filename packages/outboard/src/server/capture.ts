// Screenshots of the live site for agents (contracts §5 `capture`, and
// `reply` with `{ url, selector }`). Playwright is optional: it is used only
// when `playwright-core` can be imported and a Chromium can be found;
// otherwise the tool says so plainly. `inspect` reads what the
// browser made of an element, so an agent can check a style it wrote.

import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

export class CaptureUnavailable extends Error {}

/** The request's `script` said the page can't show what was asked of it: only a build can. */
export class CaptureIncomplete extends Error {}

export interface CaptureRequest {
  url: string;
  selector?: string;
  width?: number;
  height?: number;
  /** Where the page is scrolled to before a full-view capture: the comment's
   *  own scroll, so an after picture frames what its before did. */
  scroll?: { x: number; y: number };
  /** An expression evaluated once the page loads, before anything is read
   *  from it; `false` (or a promise of it) means the page can't show what
   *  was asked and the request fails with CaptureIncomplete. */
  script?: string;
  /** The colour scheme the page renders in: the commenter's own, so an
   *  after picture matches the comment's screenshot. Light when absent. */
colorScheme?: ColorScheme;
  /** Cookies the page is loaded with, at its own origin: the live Outboard's
   *  pass through a release preview's lock. */
  cookies?: { name: string; value: string }[];
}

export type ColorScheme = "light" | "dark";

export interface Capturer {
  capture(req: CaptureRequest): Promise<Uint8Array>;
  /** What the browser made of the elements a selector matches:
   *  their boxes, computed styles, the gap to their neighbours, and the
   *  page's stylesheets — how an agent sees whether a style it wrote took. */
  inspect?(req: InspectRequest): Promise<Inspection>;
}

export interface InspectRequest {
  url: string;
  selector: string;
  /** Computed properties to report; a useful default set otherwise. */
  properties?: string[];
  width?: number;
  height?: number;
  script?: string;
  colorScheme?: ColorScheme;
  cookies?: { name: string; value: string }[];
}

export interface InspectedElement {
  /** `tag.class.class`, as a selector would name it. */
  element: string;
  text: string;
  box: { x: number; y: number; width: number; height: number };
  styles: Record<string, string>;
  /** Pixels between this element and its neighbours, along the block axis. */
  previous: { element: string; gap: number } | null;
  next: { element: string; gap: number } | null;
  parent: { element: string; display: string } | null;
  /** The page's own style rules that apply to it, the last one winning. */
  rules: string[];
}

export interface Inspection {
  url: string;
  matches: number;
  elements: InspectedElement[];
  /** Stylesheets the page links and loaded, and those it couldn't load. */
  stylesheets: { loaded: number; failed: string[] };
  fonts: string;
}

/** The draft's content changes since a build, shown on that build's page
 *  the way every signed-in overlay shows them: `src` is
 *  Outboard's live.js at the page's own origin. True when all of it shows. */
export function liveScript(src: string, entries: unknown[]): string {
  return `new Promise((done, fail) => { const s = document.createElement("script"); s.src = ${JSON.stringify(src)}; s.onload = () => { try { done(window.__outboardShowLive(${JSON.stringify(entries)})); } catch (e) { fail(e); } }; s.onerror = () => fail(new Error("Outboard's live.js didn't load")); document.head.appendChild(s); })`;
}

/** Run a request's script on its loaded page. */
export async function runScript(page: { evaluate(expression: string): Promise<unknown> }, script: string | undefined): Promise<void> {
  if (!script) return;
  // A script that fails (live.js not served yet) shows nothing either.
  const shown = await page.evaluate(script).catch(() => false);
  if (shown === false) throw new CaptureIncomplete("The page can’t show these changes before their build.");
}

export const INSPECT_PROPERTIES = ["display", "position", "margin", "padding", "gap", "width", "height", "font-family", "font-size", "font-weight", "line-height", "color", "background-color", "border", "border-radius", "opacity", "visibility"];

/** What `inspect` evaluates in the page, as an expression. It is source
 *  text, not a function, on purpose: a bundler rewrites a function it
 *  compiles (wrangler's esbuild keeps names through a helper of its own,
 *  then minifies that helper's name), and the page has no such helper. */
export function inspectScript(selector: string, properties?: string[]): string {
  const arg = { selector, properties: properties?.length ? properties : INSPECT_PROPERTIES };
  return `(${IN_PAGE})(${JSON.stringify(arg)})`;
}

const IN_PAGE = String.raw`function (arg) {
  const name = (el) => el ? el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + [...el.classList].slice(0, 4).map((c) => "." + c).join("") : "";
  const round = (n) => Math.round(n * 10) / 10;
  const rulesOf = (el) => {
    const out = [];
    const walk = (rules) => {
      for (const r of [...rules]) {
        if (r.selectorText !== undefined) {
          try { if (el.matches(r.selectorText)) out.push((r.selectorText + " { " + r.style.cssText + " }").slice(0, 300)); } catch {}
        } else if (r.cssRules && (!r.media || window.matchMedia(r.media.mediaText).matches)) walk(r.cssRules);
      }
    };
    for (const sheet of [...document.styleSheets]) { try { walk(sheet.cssRules); } catch {} }
    return out.slice(-15);
  };
  const all = [...document.querySelectorAll(arg.selector)];
  const elements = all.slice(0, 5).map((el) => {
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const styles = {};
    for (const p of arg.properties) styles[p] = cs.getPropertyValue(p);
    const prev = el.previousElementSibling, next = el.nextElementSibling, parent = el.parentElement;
    return {
      element: name(el),
      text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
      box: { x: round(b.left + scrollX), y: round(b.top + scrollY), width: round(b.width), height: round(b.height) },
      styles,
      previous: prev ? { element: name(prev), gap: round(b.top - prev.getBoundingClientRect().bottom) } : null,
      next: next ? { element: name(next), gap: round(next.getBoundingClientRect().top - b.bottom) } : null,
      parent: parent ? { element: name(parent), display: getComputedStyle(parent).display } : null,
      rules: rulesOf(el),
    };
  });
  // A stylesheet that didn't arrive: no sheet at all, or an error answer
  // (Chromium keeps an empty sheet for a 404).
  const status = new Map(performance.getEntriesByType("resource").map((e) => [e.name, e.responseStatus || 0]));
  const links = [...document.querySelectorAll('link[rel~="stylesheet"]')];
  const failed = links.filter((l) => !l.sheet || (status.get(l.href) || 0) >= 400).map((l) => l.href);
  return { matches: all.length, elements, stylesheets: { loaded: links.length - failed.length + document.querySelectorAll("style").length, failed }, fonts: document.fonts.status };
}`;

/** A Chromium to drive: PLAYWRIGHT_CHROMIUM, else the newest under
 *  PLAYWRIGHT_BROWSERS_PATH or /opt/pw-browsers; undefined lets Playwright
 *  look in its own cache. */
export function findChromium(): string | undefined {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM;
  if (explicit) return explicit;
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, "/opt/pw-browsers"].filter((r): r is string => !!r && existsSync(/* turbopackIgnore: true */ r));
  for (const root of roots) {
    let dirs: string[] = [];
    try {
      dirs = readdirSync(root);
    } catch {
      continue;
    }
    const pick = (prefix: string, rel: string[]) =>
      dirs
        .filter((d) => d.startsWith(prefix))
        .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()))
        .flatMap((d) => rel.map((r) => join(root, d, r)))
        .find((p) => existsSync(p));
    const found = pick("chromium_headless_shell-", ["chrome-linux/headless_shell", "chrome-headless-shell-linux64/chrome-headless-shell"]) ?? pick("chromium-", ["chrome-linux/chrome", "chrome-linux64/chrome"]);
    if (found) return found;
  }
  return undefined;
}

interface PwPage {
  context(): { addCookies(cookies: { name: string; value: string; url: string }[]): Promise<void> };
  goto(url: string, opts: { waitUntil: string; timeout: number }): Promise<unknown>;
  evaluate<A, R>(fn: (arg: A) => R, arg: A): Promise<R>;
  evaluate(expression: string): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(opts: { type: "png" }): Promise<Buffer>;
  locator(selector: string): { first(): { screenshot(opts: { type: "png"; timeout: number }): Promise<Buffer> } };
}
interface PwBrowser {
  newPage(opts: { viewport: { width: number; height: number }; colorScheme: ColorScheme }): Promise<PwPage>;
  close(): Promise<void>;
}

export function playwrightCapturer(): Capturer {
  // A page at the request's size, loaded; the browser closes after `use`.
  async function withPage<T>(req: { url: string; width?: number; height?: number; script?: string; colorScheme?: ColorScheme; cookies?: { name: string; value: string }[] }, use: (page: PwPage) => Promise<T>): Promise<T> {
    let chromium: { launch(opts: { headless: boolean; executablePath?: string }): Promise<PwBrowser> };
    try {
      const specifier = "playwright-core";
      const mod = (await import(/* @vite-ignore */ specifier)) as { chromium?: typeof chromium; default?: { chromium?: typeof chromium } };
      const c = mod.chromium ?? mod.default?.chromium;
      if (!c) throw new Error("no chromium export");
      chromium = c;
    } catch {
      throw new CaptureUnavailable("Screenshots need playwright-core: install it beside @nocodesupplyco/outboard (pnpm add playwright-core) and point PLAYWRIGHT_CHROMIUM at a Chromium, or run `npx playwright install chromium`.");
    }
    const url = pageUrl(req.url);
    const executablePath = findChromium();
    let browser: PwBrowser;
    try {
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    } catch (error) {
      throw new CaptureUnavailable(`Chromium would not start${executablePath ? ` (${executablePath})` : ""}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}. Set PLAYWRIGHT_CHROMIUM to a Chromium executable.`);
    }
    try {
      const page = await browser.newPage({ viewport: { width: clamp(req.width ?? 1280, 200, 3840), height: clamp(req.height ?? 800, 200, 3840) }, colorScheme: req.colorScheme ?? "light" });
      if (req.cookies?.length) await page.context().addCookies(req.cookies.map((c) => ({ ...c, url: url.origin })));
      await page.goto(url.href, { waitUntil: "load", timeout: 20_000 });
      await runScript(page, req.script);
      return await use(page);
    } finally {
      await browser.close().catch(() => undefined);
    }
  }
  return {
    capture: (req) =>
      withPage(req, async (page) => {
        if (req.scroll && !req.selector) {
          await page.evaluate((at: { x: number; y: number }) => window.scrollTo(at.x, at.y), req.scroll);
          await page.waitForTimeout(250);
        }
        const png = req.selector ? await page.locator(req.selector).first().screenshot({ type: "png", timeout: 10_000 }) : await page.screenshot({ type: "png" });
        return new Uint8Array(png);
      }),
    inspect: (req) =>
      withPage(req, async (page) => ({ url: req.url, ...((await page.evaluate(inspectScript(req.selector, req.properties))) as Omit<Inspection, "url">) })),
  };
}

/** An http(s) URL to load, else unavailable. */
export function pageUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CaptureUnavailable(`Not a URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new CaptureUnavailable("Only http and https pages can be captured.");
  return url;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo;
}
