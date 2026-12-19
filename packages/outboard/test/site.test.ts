// Search and the navigator (contracts §6): reading the site's pages the
// way a visitor does, the corpus beside them, and the two routes.

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildIndex, Corpus, searchContent, titleSuffix } from "../src/server/content.js";
import { normalisePath, readPage, readSitemap, SiteIndex, snippets, wordAt } from "../src/server/site.js";
import { signIn, testOutboard } from "./helpers.js";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/corpus", import.meta.url));

const SITE: Record<string, string> = {
  "/": `<html><head><title>Hearth &amp; Crumb</title></head><body><header><nav><a href="/about.html">Our story</a><a href="/pricing/">Pricing</a><a href="https://elsewhere.com/x">Out</a><a href="/outboard">Outboard</a><a href="/styles.css">css</a></nav></header><main><h1 data-outboard-field="pages/home#b.hero.title">Bread, slowly</h1><p>Sourdough baked daily.</p><script>var x = "Sourdough"</script></main><footer>© 2026</footer></body></html>`,
  "/about.html": `<html><head><title>Our story · Hearth</title></head><body><header>Menu</header><main><p>Marta kept a sourdough starter alive. <a href="/#top">Home</a></p></main></body></html>`,
  "/pricing": `<html><head><title>Pricing</title></head><body><p data-outboard-field="pages/pricing#b.hero.title">Plans</p><p data-outboard-field="globals/footer#copyright">©</p></body></html>`,
};

function fakeFetch(pages: Record<string, string>, extra: Record<string, string> = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/$/, "") : u.pathname;
    if (extra[path]) return new Response(extra[path], { status: 200, headers: { "content-type": "application/xml" } });
    const html = pages[path];
    if (html === undefined) return new Response("Not found", { status: 404, headers: { "content-type": "text/html" } });
    return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  }) as typeof fetch;
}

describe("reading pages", () => {
  it("normalises paths", () => {
    expect(normalisePath("/pricing/?a=1#x")).toBe("/pricing");
    expect(normalisePath("/")).toBe("/");
    expect(normalisePath("/blog/index.html")).toBe("/blog");
  });

  it("takes the title, the main text without scripts, the links and the field entries", () => {
    const p = readPage(SITE["/"]!, "/");
    expect(p.title).toBe("Hearth & Crumb");
    expect(p.text).toBe("Bread, slowly Sourdough baked daily.");
    expect(p.entries).toEqual(["pages/home"]);
    expect(p.links).toContain("/about.html");
  });

  it("names a page by its outboard:label when it has one, its title otherwise", () => {
    const html = (meta: string) => `<html><head><title>Corey Moen — Webflow Tech Lead</title>${meta}</head><body><main>Hi</main></body></html>`;
    expect(readPage(html(""), "/").label).toBeUndefined();
    expect(readPage(html(`<meta name="outboard:label" content="Home">`), "/").label).toBe("Home");
    expect(readPage(html(`<meta content='Home &amp; start' name=outboard:label />`), "/").label).toBe("Home & start");
    expect(readPage(html(`<meta name="outboard:label" content="  ">`), "/").label).toBeUndefined();
    const pages = [readPage(html(`<meta name="outboard:label" content="Home">`), "/"), readPage(`<title>Work — Corey Moen</title>`, "/work"), readPage(`<title>Info — Corey Moen</title>`, "/info")];
    expect(pages[0]!.title).toBe("Corey Moen — Webflow Tech Lead");
    expect(buildIndex(pages, null).pages.map((p) => p.title)).toEqual(["Home", "Work", "Info"]);
    expect(searchContent("Hi", pages, null)[0]!.title).toBe("Home");
  });

  it("falls back to the body without header, nav and footer", () => {
    expect(readPage(`<body><header>Menu</header><p>Hi</p><footer>F</footer></body>`, "/x").text).toBe("Hi");
  });

  it("reads a sitemap and an index of sitemaps", () => {
    expect(readSitemap(`<urlset><url><loc>http://a/x</loc></url></urlset>`)).toEqual({ urls: ["http://a/x"], index: false });
    expect(readSitemap(`<sitemapindex><sitemap><loc>http://a/s.xml</loc></sitemap></sitemapindex>`).index).toBe(true);
  });

  it("cuts snippets on word edges around each match", () => {
    const s = snippets("one two three four five six seven eight nine ten", "five", 1, 10);
    expect(s[0]!.text).toBe("…four five six seven…");
    expect(s[0]!.text.slice(...s[0]!.match)).toBe("five");
  });
});

describe("matching", () => {
  it("matches words where they start, never inside one", () => {
    expect(wordAt("steam teams", "team", 0)).toBe(6);
    expect(wordAt("teamwork", "team", 0)).toBe(0);
    expect(wordAt("a $49 plan", "$49", 0)).toBe(2);
  });

  it("finds the site name most titles end with", () => {
    expect(titleSuffix(["Meridian", "Pricing · Meridian", "About · Meridian"])).toBe(" · Meridian");
    expect(titleSuffix(["One", "Two"])).toBe("");
  });
});

describe("SiteIndex", () => {
  it("keeps a crawl per address: one Outboard reads every deployment's pages", async () => {
    let asked = 0;
    const base = fakeFetch(SITE);
    const index = new SiteIndex({ fetch: (async (input: RequestInfo | URL) => (asked++, base(input))) as typeof fetch });
    await index.pages("https://live.test");
    const first = asked;
    await index.pages("https://preview.test");
    const both = asked;
    expect(both).toBeGreaterThan(first);
    // Both still fresh: neither address is crawled again.
    await index.pages("https://live.test");
    await index.pages("https://preview.test");
    expect(asked).toBe(both);
  });

  it("crawls same-origin links from the home page, skipping Outboard, assets and other sites", async () => {
    const index = new SiteIndex({ fetch: fakeFetch(SITE) });
    const pages = await index.pages("http://site.test");
    expect(pages.map((p) => p.path)).toEqual(["/", "/about.html", "/pricing"]);
  });

  it("reads the sitemap first, so pages no link reaches are found", async () => {
    const sitemap = `<urlset><url><loc>http://site.test/hidden</loc></url></urlset>`;
    const index = new SiteIndex({ fetch: fakeFetch({ ...SITE, "/hidden": "<title>Hidden</title><body>Secret</body>" }, { "/sitemap.xml": sitemap }) });
    expect((await index.pages("http://site.test")).map((p) => p.path)).toContain("/hidden");
  });

  it("reads seeded paths no link reaches, and re-reads when a new seed arrives", async () => {
    const pages = { ...SITE, "/careers": "<title>Careers</title><body><main>Jobs</main></body>" };
    const index = new SiteIndex({ fetch: fakeFetch(pages) });
    expect((await index.pages("http://site.test")).map((p) => p.path)).not.toContain("/careers");
    expect((await index.pages("http://site.test", ["/careers"])).map((p) => p.path)).toContain("/careers");
  });

  it("serves a fresh crawl from memory and re-reads after invalidate", async () => {
    let calls = 0;
    const f = fakeFetch(SITE);
    const index = new SiteIndex({ fetch: (async (i: RequestInfo | URL, init?: RequestInit) => (calls++, f(i, init))) as typeof fetch });
    await index.pages("http://site.test");
    const first = calls;
    await index.pages("http://site.test");
    expect(calls).toBe(first);
    index.invalidate();
    await index.pages("http://site.test"); // stale answer now, a crawl behind it
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBeGreaterThan(first);
  });
});

describe("content index and search", () => {
  const pages = [
    { path: "/", title: "Meridian", text: "Plan, build and ship.", entries: ["pages/home", "globals/footer"] },
    { path: "/pricing", title: "Pricing — Meridian", text: "Pricing that scales with you. Start free.", entries: ["pages/pricing", "globals/footer"] },
  ];

  it("lists pages alone on a site without a corpus", () => {
    const idx = buildIndex(pages, null);
    expect(idx.corpus).toBeNull();
    expect(idx.pages.map((p) => p.id)).toEqual(["/", "/pricing"]);
  });

  it("lists entries with the page that shows them, globals, claims and assets", () => {
    const idx = buildIndex(pages, Corpus.at(FIXTURE, null).disk().data);
    const items = idx.corpus!.items;
    const pricing = items.find((i) => i.id === "pages/pricing")!;
    expect(pricing).toMatchObject({ kind: "entry", title: "Pricing", path: "/pricing" });
    expect(items.find((i) => i.id === "globals/footer")).toMatchObject({ kind: "global" });
    expect(items.find((i) => i.id === "globals/footer")!.path).toBeUndefined();
    expect(items.some((i) => i.kind === "claim")).toBe(true);
    expect(idx.corpus!.collections[0]!.name).toBe("pages");
  });

  it("finds words in page text and in the corpus, most occurrences first", () => {
    const hits = searchContent("free", pages, Corpus.at(FIXTURE, null).disk().data);
    expect(hits.some((h) => h.kind === "page" && h.id === "/pricing")).toBe(true);
    expect(hits.some((h) => h.kind === "entry" && h.id === "pages/pricing")).toBe(true);
    for (const h of hits) expect(h.snippet.slice(...h.match).toLowerCase()).toBe("free");
  });
});

describe("GET /outboard/api/index and /outboard/api/search", () => {
  it("answer signed-in people only, from the site's pages", async () => {
    const { outboard } = testOutboard({ siteFetch: fakeFetch(SITE) });
    const anon = await outboard.handle(new Request("http://localhost:4400/outboard/api/index"));
    expect(anon!.status).toBe(401);
    const cobie = await signIn(outboard, "cobie@example.com");
    const idx = await cobie.json("GET", "/outboard/api/index");
    expect(idx.status).toBe(200);
    expect(idx.body.pages.map((p: { id: string }) => p.id)).toEqual(["/", "/about.html", "/pricing"]);
    const found = await cobie.json("GET", "/outboard/api/search?q=sourdough");
    expect(found.body.hits.map((h: { id: string }) => h.id).sort()).toEqual(["/", "/about.html"]);
  });
});
