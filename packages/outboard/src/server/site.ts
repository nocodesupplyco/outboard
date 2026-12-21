// The site's pages, as Outboard sees them (contracts §6): what search and
// the content navigator list, and where "find everywhere we say X" looks.
// Works on any site by reading it the way a visitor does — the sitemap when
// there is one, then the links from the home page — so a plain HTML site,
// Astro in dev, and a proxied server all answer the same way. Each page
// gives its title, its readable text, and the corpus entries it shows (the
// `data-outboard-field` annotations), which is how a page maps to its content
// without a routes manifest.

import { joinOrStart } from "./store.js";

export interface SitePage {
  /** The path, normalised: no query, no hash, no trailing slash but "/". */
  path: string;
  title: string;
  /** The page's name in Outboard, when it says one apart from its title:
   *  `<meta name="outboard:label" content="Home">`. */
  label?: string;
  /** Its meta description and the picture a shared link shows (`og:image`), when its head says them. */
  description?: string;
  image?: string;
  /** The page's readable text — its <main>, else its <body> without header,
   *  nav and footer — whitespace collapsed, at most 20,000 characters. */
  text: string;
  /** Corpus entry ids the page shows, from its field annotations. */
  entries: string[];
}

export interface SiteIndexOptions {
  /** Default: global fetch. */
  fetch?: typeof fetch;
  /** Pages read at most. Default 300. */
  max?: number;
  /** How long a crawl stays fresh. Default 60s; a stale one is returned while a new one runs. */
  ttlMs?: number;
  /** Never crawl under this path (Outboard's own). */
  basePath?: string;
}

const TEXT_MAX = 20_000;
const SKIP_EXT = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|json|xml|txt|pdf|zip|mp4|webm|mp3|woff2?|ttf|otf|webmanifest)$/i;

/** `/pricing/?x#y` → `/pricing`. */
export function normalisePath(path: string): string {
  let p = path.split("#")[0]!.split("?")[0]!;
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/$/, "");
  if (p.endsWith("/index.html")) p = p.slice(0, -"/index.html".length) || "/";
  return p;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The inside of the first `<tag …>…</tag>`, or null. Good enough for main/body/title. */
function inner(html: string, tag: string): string | null {
  const open = new RegExp(`<${tag}\\b[^>]*>`, "i").exec(html);
  if (!open) return null;
  const close = html.toLowerCase().lastIndexOf(`</${tag}>`);
  const from = open.index + open[0].length;
  return close > from ? html.slice(from, close) : html.slice(from);
}

function dropElements(html: string, tags: string[]): string {
  let out = html;
  for (const tag of tags) out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "gi"), " ");
  return out;
}

/** Visible text from a fragment of HTML. */
export function htmlText(html: string): string {
  const stripped = dropElements(html, ["script", "style", "noscript", "template", "svg", "outboard-app"])
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
}

/** The content of the first `<meta name|property="key">`, or "". */
export function readMeta(html: string, key: string, max = 1000): string {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const named = /\b(?:name|property)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+))/i.exec(m[0]);
    if ((named?.[1] ?? named?.[2] ?? named?.[3] ?? "").toLowerCase() !== key) continue;
    const c = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[0]);
    return decodeEntities(c?.[1] ?? c?.[2] ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  }
  return "";
}

/** A page's own name for Outboard: the content of its `outboard:label` meta tag, or "". */
export const readLabel = (html: string): string => readMeta(html, "outboard:label", 200);

/** Title, label, readable text, links and field entries of one page. */
export function readPage(html: string, path: string): SitePage & { links: string[] } {
  const titleRaw = inner(html, "title");
  const title = titleRaw ? decodeEntities(titleRaw.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : "";
  const body = inner(html, "body") ?? html;
  const main = inner(body, "main");
  const text = htmlText(main ?? dropElements(body, ["header", "nav", "footer"])).slice(0, TEXT_MAX);
  const entries = new Set<string>();
  for (const m of html.matchAll(/data-outboard-field\s*=\s*"([^"#]+)#/g)) entries.add(decodeEntities(m[1]!));
  const links: string[] = [];
  for (const m of body.matchAll(/<a\b[^>]*?\bhref\s*=\s*("([^"]*)"|'([^']*)')/gi)) links.push(decodeEntities(m[2] ?? m[3] ?? ""));
  const label = readLabel(html);
  const description = readMeta(html, "description");
  const image = readMeta(html, "og:image");
  return { path, title: title || path, ...(label ? { label } : {}), ...(description ? { description } : {}), ...(image ? { image } : {}), text, entries: [...entries].sort(), links };
}

/** `<loc>` URLs of a sitemap, and whether it is an index of sitemaps. */
export function readSitemap(xml: string): { urls: string[]; index: boolean } {
  const urls = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]!));
  return { urls, index: /<sitemapindex\b/i.test(xml) };
}

interface Crawl {
  origin: string;
  at: number;
  pages: SitePage[];
  running: Promise<SitePage[]> | null;
  /** Paths read from beyond the links: where comments and page requests live. */
  seeds: Set<string>;
}

export class SiteIndex {
  private readonly fetcher: typeof fetch;
  private readonly max: number;
  private readonly ttl: number;
  private readonly basePath: string;
  /** A crawl per address: one Outboard answers for every deployment of the site. */
  private readonly crawls = new Map<string, Crawl>();
  private static readonly KEEP = 8;

  constructor(options: SiteIndexOptions = {}) {
    this.fetcher = options.fetch ?? fetch;
    this.max = options.max ?? 300;
    this.ttl = options.ttlMs ?? 60_000;
    this.basePath = options.basePath ?? "/outboard";
  }

  /** The pages at `origin`: fresh ones at once, stale ones while a new crawl runs, the first crawl awaited.
   *  `seeds` are paths to read even when nothing links to them — a new page, before the nav does. */
  async pages(origin: string, seeds: string[] = []): Promise<SitePage[]> {
    const c = this.crawls.get(origin);
    if (c) {
      const fresh = seeds.map(normalisePath).filter((p) => !c.seeds.has(p));
      if (fresh.length > 0) {
        for (const p of fresh) c.seeds.add(p);
        // A path no crawl has read yet: read again now rather than in a minute.
        if (!c.running) {
          if (c.at > 0 && fresh.every((p) => c.pages.some((pg) => pg.path === p))) return c.pages;
          return this.start(origin);
        }
        return this.join(c.running, origin);
      }
      const stale = Date.now() - c.at > this.ttl;
      if (stale && !c.running) this.start(origin);
      if (c.at > 0) return c.pages;
      return c.running ? this.join(c.running, origin) : c.pages;
    }
    this.keep({ origin, at: 0, pages: [], running: null, seeds: new Set(seeds.map(normalisePath)) });
    return this.start(origin);
  }

  /** Forget what was read: the next call crawls again (a page was added or removed). */
  invalidate(): void {
    for (const c of this.crawls.values()) c.at = Math.min(c.at, 1);
  }

  /** Keep `crawl`, newest last; the oldest goes past a few addresses. */
  private keep(crawl: Crawl): Crawl {
    this.crawls.delete(crawl.origin);
    this.crawls.set(crawl.origin, crawl);
    while (this.crawls.size > SiteIndex.KEEP) this.crawls.delete(this.crawls.keys().next().value!);
    return crawl;
  }

  /** Another request's crawl, waited on a bounded time: a cancelled one on a Worker never finishes. */
  private join(running: Promise<SitePage[]>, origin: string): Promise<SitePage[]> {
    return joinOrStart(running, () => this.start(origin));
  }

  private start(origin: string): Promise<SitePage[]> {
    const crawl = this.crawls.get(origin) ?? this.keep({ origin, at: 0, pages: [], running: null, seeds: new Set() });
    const running = this.run(origin, [...crawl.seeds])
      .then((pages) => {
        crawl.pages = pages;
        crawl.at = Date.now();
        return pages;
      })
      .catch(() => crawl.pages)
      .finally(() => {
        if (crawl.running === running) crawl.running = null;
      });
    crawl.running = running;
    return running;
  }

  private async get(url: string, accept: string): Promise<{ text: string; url: string } | null> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await this.fetcher(url, { headers: { Accept: accept, "X-Outboard-Crawl": "1" }, redirect: "follow", signal: ctrl.signal });
      if (!res.ok) return null;
      const type = res.headers.get("content-type") ?? "";
      if (accept.startsWith("text/html") && !/html/i.test(type)) return null;
      return { text: await res.text(), url: res.url || url };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async run(origin: string, seeds: string[] = []): Promise<SitePage[]> {
    const seen = new Set<string>();
    const queue: string[] = [];
    const add = (raw: string, from: string) => {
      let u: URL;
      try {
        u = new URL(raw, from);
      } catch {
        return;
      }
      if (u.origin !== origin || !/^https?:$/.test(u.protocol)) return;
      const path = normalisePath(u.pathname);
      if (SKIP_EXT.test(path) && !/\.html?$/i.test(path)) return;
      if (this.basePath && (path === this.basePath || path.startsWith(`${this.basePath}/`))) return;
      if (path.startsWith("/_") || path.startsWith("/@")) return; // framework internals (/_astro, /@vite)
      if (seen.has(path) || seen.size >= this.max) return;
      seen.add(path);
      queue.push(path);
    };

    // The sitemap first, when the site has one (one level of index).
    for (const name of ["/sitemap-index.xml", "/sitemap.xml"]) {
      const map = await this.get(origin + name, "application/xml,text/xml");
      if (!map) continue;
      const { urls, index } = readSitemap(map.text);
      if (index) {
        for (const sub of urls.slice(0, 20)) {
          const inner = await this.get(sub, "application/xml,text/xml");
          if (inner) for (const u of readSitemap(inner.text).urls) add(u, origin);
        }
      } else for (const u of urls) add(u, origin);
      break;
    }
    add("/", origin);
    for (const seed of seeds) add(seed, origin);

    const pages = new Map<string, SitePage>();
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const path = queue[next++]!;
        const got = await this.get(origin + path, "text/html");
        if (!got) continue;
        let finalPath = path;
        try {
          const u = new URL(got.url);
          if (u.origin !== origin) continue;
          finalPath = normalisePath(u.pathname);
        } catch {
          /* keep the asked path */
        }
        if (pages.has(finalPath)) continue;
        const { links, ...page } = readPage(got.text, finalPath);
        pages.set(finalPath, page);
        for (const link of links) add(link, origin + finalPath);
      }
    };
    // A few at a time: a dev server compiles each page on first request.
    await Promise.all(Array.from({ length: 4 }, worker));
    return [...pages.values()].sort((a, b) => (a.path === "/" ? -1 : b.path === "/" ? 1 : a.path.localeCompare(b.path)));
  }
}

/** Search-friendly form: lower case, accents off. */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** The next place `needle` starts a word in `hay` (so "team" finds "teams", never "steam"). */
export function wordAt(hay: string, needle: string, from: number): number {
  for (let i = hay.indexOf(needle, from); i !== -1; i = hay.indexOf(needle, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1]!) || !/[\p{L}\p{N}]/u.test(needle[0]!)) return i;
  }
  return -1;
}

/** Up to `limit` snippets around each occurrence of `q` in `text`: the
 *  snippet and the match's range inside it. Folding keeps lengths for the
 *  scripts that matter here, so ranges line up with the original text. */
export function snippets(text: string, q: string, limit = 3, radius = 60): { text: string; match: [number, number] }[] {
  const needle = fold(q.trim());
  if (!needle) return [];
  const hay = fold(text);
  if (hay.length !== text.length) return wordAt(hay, needle, 0) !== -1 ? [{ text: text.slice(0, radius * 2), match: [0, 0] }] : [];
  const out: { text: string; match: [number, number] }[] = [];
  for (let i = wordAt(hay, needle, 0); i !== -1 && out.length < limit; i = wordAt(hay, needle, i + needle.length)) {
    let start = Math.max(0, i - radius);
    let end = Math.min(text.length, i + needle.length + radius);
    // Whole words at the edges.
    if (start > 0) {
      const sp = text.indexOf(" ", start);
      if (sp !== -1 && sp < i) start = sp + 1;
    }
    if (end < text.length) {
      const sp = text.lastIndexOf(" ", end);
      if (sp > i + needle.length) end = sp;
    }
    const lead = start > 0 ? "…" : "";
    const tail = end < text.length ? "…" : "";
    out.push({ text: lead + text.slice(start, end) + tail, match: [lead.length + i - start, lead.length + i - start + needle.length] });
  }
  return out;
}

/** A path someone asked for a new page at: lowercase segments, never Outboard's own. Null when it can't be one. */
export function cleanPagePath(raw: string, basePath = "/outboard"): string | null {
  const p = normalisePath(raw.trim().toLowerCase());
  if (p === "/" || !/^(\/[a-z0-9][a-z0-9._-]*)+$/.test(p)) return null;
  if (basePath && (p === basePath || p.startsWith(`${basePath}/`))) return null;
  return p;
}

/** The new-page flow's blank canvas: the site's own shell —
 *  the home page with its <main> emptied, or its header and footer around an
 *  empty <main> — marked for the overlay with `<meta name="outboard-new-page">`.
 *  A <base> keeps the home page's relative links and assets resolving. */
export function blankPage(homeHtml: string, path: string, basePath = "/outboard"): string {
  const attr = path.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const empty = `<main data-outboard-new-page="${attr}" class="outboard-new-page"></main>`;
  let html = homeHtml;
  const open = /<main\b[^>]*>/i.exec(html);
  const close = html.toLowerCase().lastIndexOf("</main>");
  if (open && close > open.index) html = html.slice(0, open.index) + empty + html.slice(close + "</main>".length);
  else {
    const body = /<body\b[^>]*>/i.exec(html);
    const bodyEnd = html.toLowerCase().lastIndexOf("</body>");
    if (body && bodyEnd > body.index) {
      const inside = html.slice(body.index + body[0].length, bodyEnd);
      const header = /<header\b[\s\S]*?<\/header>/i.exec(inside)?.[0] ?? "";
      const footers = inside.match(/<footer\b[\s\S]*?<\/footer>/gi);
      const footer = footers ? footers[footers.length - 1]! : "";
      const scripts = (inside.match(/<script\b[\s\S]*?<\/script>/gi) ?? []).join("\n");
      html = `${html.slice(0, body.index + body[0].length)}${header}${empty}${footer}${scripts}${html.slice(bodyEnd)}`;
    }
  }
  const head = /<head\b[^>]*>/i.exec(html);
  // The empty body keeps the shell's proportions while the page is written.
  const meta = `<base href="/"><meta name="outboard-new-page" content="${attr}"><meta name="robots" content="noindex"><style>.outboard-new-page{display:block;min-height:max(420px,70vh)}</style>`;
  html = head ? html.slice(0, head.index + head[0].length) + meta + html.slice(head.index + head[0].length) : meta + html;
  html = /<title\b[^>]*>[\s\S]*?<\/title>/i.test(html) ? html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, `<title>New page · ${attr}</title>`) : html;
  const loader = `${basePath}/loader.js`;
  if (!html.includes(loader)) {
    const tag = `<script src="${loader}" defer></script>`;
    const at = html.toLowerCase().lastIndexOf("</body>");
    html = at === -1 ? html + tag : html.slice(0, at) + tag + html.slice(at);
  }
  return html;
}
