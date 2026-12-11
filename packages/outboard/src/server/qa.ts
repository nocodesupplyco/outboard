// QA: the agent reviews the current page, or every page in the current
// release, for issues like broken or missing links, spelling and grammar
// errors, and missing SEO metadata, and reports each finding as a comment
// (contracts §7). The checks that need no judgement run here,
// over the page's HTML as a visitor gets it: links and images that don't
// load, a missing title or description, images with no text alternative, a
// page without one main heading, words typed twice. Spelling and grammar
// need a model: the writer reads the page's text when it is set up,
// and the check says it was skipped when it isn't. Each finding carries a
// key, so a second run never files the same thing twice.

import { hasWriter } from "@nocodesupplyco/outboard-models";
import { writerClient } from "@nocodesupplyco/outboard-models/writer";
import { DEFAULT_PROMPTS } from "./config.js";
import { decodeEntities, htmlText } from "./site.js";
import type { Anchor } from "./types.js";

export type QaCheck = "link" | "image" | "alt" | "title" | "description" | "heading" | "lang" | "repeat" | "spelling";

export interface QaFinding {
  check: QaCheck;
  /** Stable for the same problem on the same page: `<check>:<path>:<detail>`. */
  key: string;
  /** The comment, in plain words. */
  body: string;
  anchor: Anchor | null;
  /** The thread's tags: `qa` and the kind of problem. */
  tags: string[];
}

export interface SpellingIssue {
  exact: string;
  suggestion: string;
  reason?: string;
}

/** Reads a page's text and names spelling and grammar mistakes, quoting them exactly. */
export type SpellChecker = (text: string, page: string) => Promise<SpellingIssue[]>;

export interface QaOptions {
  /** The page's path, e.g. `/pricing`. */
  path: string;
  html: string;
  /** Where the site answers, for following its links. */
  origin: string;
  fetch?: typeof fetch;
  /** Outboard's own path, never checked. */
  basePath?: string;
  /** Default: the writer when it is set up, else none. */
  spell?: SpellChecker | null;
  /** The default spell checker's instructions: outboard.json's `prompts.qa`. */
  instructions?: string;
  /** Check links to other sites too (a 404 or 410 counts; anything else might be the network). Default true. */
  external?: boolean;
}

export interface QaResult {
  findings: QaFinding[];
  /** Checks that couldn't run, in plain words. */
  skipped: string[];
}

const TAG_FOR: Record<QaCheck, string> = { link: "bug", image: "bug", alt: "a11y", title: "seo", description: "seo", heading: "seo", lang: "a11y", repeat: "copy", spelling: "copy" };

interface Tag {
  name: string;
  attrs: Record<string, string>;
  /** Index of the `<` in the HTML. */
  at: number;
  end: number;
}

/** Start tags with their attributes — enough of HTML for these checks. */
export function tags(html: string, name: string): Tag[] {
  const out: Tag[] = [];
  const re = new RegExp(`<${name}\\b((?:[^>"']|"[^"]*"|'[^']*')*)>`, "gi");
  for (const m of html.matchAll(re)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([^\s=/"'>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[a[1]!.toLowerCase()] = decodeEntities(a[3] ?? a[4] ?? a[5] ?? "");
    out.push({ name, attrs, at: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** A CSS attribute selector for a value: `a[href="/x"]`. */
export function attrSelector(tag: string, attr: string, value: string): string {
  return `${tag}[${attr}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;
}

const strip = (html: string) => html.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");

/** The text inside the element that starts at `from` (the first closing tag of that name). */
function innerText(html: string, from: number, name: string): string {
  const close = html.toLowerCase().indexOf(`</${name}`, from);
  return htmlText(html.slice(from, close === -1 ? from + 400 : close)).slice(0, 120);
}

const anchorFor = (selector: string, tag: string, text?: string): Anchor => ({ selector, offset: { x: 0.5, y: 0.5 }, tag, ...(text ? { text } : {}) });

async function status(fetcher: typeof fetch, url: string): Promise<number | null> {
  const go = async (method: string) => {
    const res = await fetcher(url, { method, redirect: "follow", headers: { "X-Outboard-Crawl": "1", Accept: "text/html,*/*" }, signal: AbortSignal.timeout(6000) });
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  };
  try {
    const s = await go("HEAD");
    // Some servers answer HEAD badly; ask properly before calling it broken.
    return s === 405 || s === 501 || s >= 400 ? await go("GET") : s;
  } catch {
    return null;
  }
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]!);
      }
    }),
  );
  return out;
}

export async function qaPage(opts: QaOptions): Promise<QaResult> {
  const { path, origin } = opts;
  const fetcher = opts.fetch ?? fetch;
  const base = opts.basePath ?? "/outboard";
  const html = strip(opts.html);
  const findings: QaFinding[] = [];
  const skipped: string[] = [];
  // `site` findings are in the site's own chrome (outside <main>): the same on
  // every page, so they're keyed once for the site, not once per page.
  const add = (check: QaCheck, detail: string, body: string, anchor: Anchor | null, site = false) => findings.push({ check, key: `${check}:${site ? "site" : path}:${detail}`, body, anchor, tags: ["qa", TAG_FOR[check]] });

  // -- the page's own details
  const head = /<head\b[\s\S]*?<\/head>/i.exec(html)?.[0] ?? html;
  const titleM = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  const title = titleM ? decodeEntities(titleM[1]!.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : "";
  if (!title) add("title", "missing", "This page has no title. Search results and browser tabs show the title, so give it one that says what the page is.", null);
  else if (title.length > 65) add("title", "long", `The page title is ${title.length} characters (“${title.slice(0, 50)}…”). Search results cut titles at about 60, so the end won’t show.`, null);
  const description = tags(head, "meta").find((t) => (t.attrs.name ?? "").toLowerCase() === "description")?.attrs.content?.trim() ?? "";
  if (!description) add("description", "missing", "This page has no meta description. Search results show it under the title; without one they pick text from the page.", null);
  else if (description.length > 165) add("description", "long", `The meta description is ${description.length} characters. Search results cut it at about 155, so write it to make its point first.`, null);
  if (!tags(html, "html")[0]?.attrs.lang) add("lang", "missing", "The page doesn’t say what language it is in (`<html lang>`), so screen readers may read it with the wrong voice.", null);

  const body = /<body\b[\s\S]*$/i.exec(html)?.[0] ?? html;
  const mainAt = /<main\b/i.exec(body)?.index ?? -1;
  const mainEnd = mainAt === -1 ? -1 : body.toLowerCase().indexOf("</main>", mainAt);
  const inChrome = (at: number) => mainAt !== -1 && (at < mainAt || (mainEnd !== -1 && at > mainEnd));
  const h1s = tags(body, "h1");
  if (h1s.length === 0) add("heading", "no-h1", "This page has no main heading (h1). People using screen readers, and search engines, use it to tell what the page is about.", null);
  else if (h1s.length > 1) add("heading", "many-h1", `This page has ${h1s.length} main headings (h1): “${h1s.map((h) => innerText(body, h.end, "h1")).slice(0, 3).join("”, “")}”. One says clearly what the page is.`, anchorFor("h1", "h1", innerText(body, h1s[1]!.end, "h1")));

  // -- images: a text alternative, and that they load
  const imgs = tags(body, "img");
  const seenImg = new Set<string>();
  for (const img of imgs) {
    const src = img.attrs.src ?? "";
    if (!("alt" in img.attrs) && src && !seenImg.has(`alt:${src}`)) {
      seenImg.add(`alt:${src}`);
      add("alt", src, `This image has no text alternative (alt). Describe what it shows, or give it an empty alt if it’s only decoration.`, anchorFor(attrSelector("img", "src", src), "img"));
    }
  }
  // -- links: where they go, and that it answers
  const links = tags(body, "a").filter((a) => "href" in a.attrs);
  const targets = new Map<string, { selector: string; text: string; url: string; external: boolean; kind: "link" | "image"; site: boolean }>();
  for (const a of links) {
    const href = a.attrs.href!.trim();
    const text = innerText(body, a.end, "a") || a.attrs["aria-label"] || "";
    if (href === "" || href === "#") {
      if (!targets.has(`empty:${text}`)) {
        targets.set(`empty:${text}`, { selector: "", text, url: "", external: false, kind: "link", site: inChrome(a.at) });
        add("link", `empty:${text}`, `The link “${text || "(no text)"}” goes nowhere: its address is ${href === "" ? "empty" : "#"}.`, anchorFor(attrSelector("a", "href", href), "a", text), inChrome(a.at));
      }
      continue;
    }
    if (/^(mailto|tel|javascript|data|sms):/i.test(href) || href.startsWith("#")) continue;
    let url: URL;
    try {
      url = new URL(href, `${origin}${path}`);
    } catch {
      add("link", `bad:${href}`, `The link “${text}” has an address that isn’t a web address: ${href}.`, anchorFor(attrSelector("a", "href", href), "a", text));
      continue;
    }
    if (!/^https?:$/.test(url.protocol)) continue;
    const external = url.origin !== new URL(origin).origin;
    if (!external && (url.pathname === base || url.pathname.startsWith(`${base}/`))) continue;
    url.hash = "";
    if (!targets.has(url.href)) targets.set(url.href, { selector: attrSelector("a", "href", href), text, url: url.href, external, kind: "link", site: inChrome(a.at) });
  }
  for (const img of imgs) {
    const src = img.attrs.src;
    if (!src || src.startsWith("data:")) continue;
    try {
      const url = new URL(src, `${origin}${path}`);
      if (url.origin !== new URL(origin).origin || targets.has(url.href)) continue;
      targets.set(url.href, { selector: attrSelector("img", "src", src), text: img.attrs.alt ?? "", url: url.href, external: false, kind: "image", site: inChrome(img.at) });
    } catch {
      /* not an address */
    }
  }
  const external = opts.external ?? true;
  const toCheck = [...targets.values()].filter((t) => t.url && (external || !t.external));
  const results = await pool(toCheck, 6, async (t) => ({ t, s: await status(fetcher, t.url) }));
  for (const { t, s } of results) {
    if (s === null) continue; // unreachable from here: maybe the network, not the link
    const broken = t.external ? s === 404 || s === 410 : s >= 400;
    if (!broken) continue;
    const where = t.external ? t.url : new URL(t.url).pathname + new URL(t.url).search;
    const every = t.site ? " It’s in the site’s header or footer, so it’s on every page." : "";
    if (t.kind === "image") add("image", where, `This image doesn’t load: ${where} answers ${s}.${every}`, anchorFor(t.selector, "img"), t.site);
    else add("link", where, `The link “${t.text || where}” is broken: ${where} answers ${s}${s === 404 ? " (not found)" : ""}.${every}`, anchorFor(t.selector, "a", t.text), t.site);
  }

  // -- words typed twice, inside one run of text so the quote finds them again
  const seenRepeat = new Set<string>();
  const main = /<main\b[\s\S]*?<\/main>/i.exec(body)?.[0];
  const scope = main ?? body;
  for (const run of scope.split(/<[^>]+>/)) {
    const text = decodeEntities(run).replace(/\s+/g, " ");
    for (const m of text.matchAll(/\b([A-Za-z]{2,})\s+\1\b/gi)) {
      const word = m[1]!.toLowerCase();
      if (["that", "had", "bye", "no", "ha", "very"].includes(word) || seenRepeat.has(word)) continue;
      seenRepeat.add(word);
      add("repeat", word, `“${m[0]}”: the word “${m[1]}” is typed twice.`, { selector: main ? "main" : "body", offset: { x: 0.5, y: 0.5 }, quote: { exact: m[0] } });
    }
  }

  // -- spelling and grammar: the writer's judgement, quoted exactly
  const spell = opts.spell === undefined ? (hasWriter() ? writerSpellChecker(opts.instructions) : null) : opts.spell;
  if (!spell) skipped.push("Spelling and grammar need a writer model (set its key), so they weren’t checked.");
  else {
    const text = htmlText(scope).slice(0, 8000);
    try {
      const issues = await spell(text, path);
      const seen = new Set<string>();
      for (const issue of issues.slice(0, 12)) {
        const exact = issue.exact.replace(/\s+/g, " ").trim();
        if (!exact || !text.includes(exact) || seen.has(exact) || exact.toLowerCase() === issue.suggestion.trim().toLowerCase()) continue;
        seen.add(exact);
        add("spelling", exact.toLowerCase(), `“${exact}” → “${issue.suggestion.trim()}”${issue.reason ? `: ${issue.reason.trim()}` : ""}`, { selector: main ? "main" : "body", offset: { x: 0.5, y: 0.5 }, quote: { exact } });
      }
    } catch (error) {
      skipped.push(`Spelling and grammar couldn’t be checked: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { findings, skipped };
}

/** The reply's shape, after the site's instructions: what parseSpelling reads. */
const SPELLING_FORMAT =
  "Reply with a JSON array, at most 12 items, each {\"exact\": the wrong text copied exactly from the page (a few words, enough to find it), \"suggestion\": the corrected text, \"reason\": a few words}. Reply [] when there are none, and nothing but the JSON.";

/** The writer reads the page and lists mistakes as JSON; anything it can't quote exactly is dropped.
 *  `instructions`: what counts as a mistake — the site's QA prompt, else Outboard's. */
export function writerSpellChecker(instructions: string = DEFAULT_PROMPTS.qa): SpellChecker {
  return async (text, page) => {
    const client = writerClient();
    if (!client) return [];
    const reply = await client.complete({
      system: `${instructions}\n\n${SPELLING_FORMAT}`,
      user: `Page: ${page}\n\n${text}`,
      maxTokens: 8000,
      effort: "low",
    });
    return parseSpelling(reply);
  };
}

export function parseSpelling(text: string): SpellingIssue[] {
  const m = /\[[\s\S]*\]/.exec(text);
  if (!m) return [];
  try {
    const arr: unknown = JSON.parse(m[0]);
    if (!Array.isArray(arr)) return [];
    return arr.flatMap((x) => {
      if (typeof x !== "object" || x === null) return [];
      const r = x as Record<string, unknown>;
      if (typeof r.exact !== "string" || typeof r.suggestion !== "string") return [];
      return [{ exact: r.exact, suggestion: r.suggestion, ...(typeof r.reason === "string" ? { reason: r.reason } : {}) }];
    });
  } catch {
    return [];
  }
}

/** What one QA run checked and filed: the QA sheet's answer, and what an
 *  agent is told when it runs QA from a request. */
export interface QaReport {
  checked: { path: string; title: string; findings: number; filed: number }[];
  filed: number;
  skipped: string[];
}

/** A QA run in a reply's words: what it found, page by page, and what it couldn't check. */
export function qaReportWords(report: QaReport, release?: string): string {
  const found = report.checked.reduce((n, c) => n + c.findings, 0);
  const pages = report.checked.length;
  const where = pages === 1 ? (report.checked[0]!.path === "/" ? "the home page" : report.checked[0]!.path) : `${pages} pages${release ? ` in “${release}”` : ""}`;
  const problems = `${found} problem${found === 1 ? "" : "s"}`;
  const head =
    found === 0
      ? `I checked ${where}: nothing to fix.`
      : report.filed === 0
        ? `I checked ${where} and found ${problems}, all already in comments.`
        : report.filed === found
          ? `I checked ${where} and found ${problems}. ${found === 1 ? "It’s" : "Each is"} now a comment tagged QA, pinned where it is.`
          : `I checked ${where} and found ${problems}: ${report.filed} new, now comments tagged QA, and ${found - report.filed} already in comments.`;
  const list = pages > 1 ? `\n\n${report.checked.map((c) => `- ${c.path === "/" ? "Home" : c.path}: ${c.findings === 0 ? "nothing to fix" : `${c.findings} problem${c.findings === 1 ? "" : "s"}`}`).join("\n")}` : "";
  const notes = report.skipped.length ? `\n\n${report.skipped.join(" ")}` : "";
  return `${head}${list}${notes}`;
}
