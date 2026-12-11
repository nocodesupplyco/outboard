import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Block, ContentDoc } from "@nocodesupplyco/outboard-schema";
import { deriveContent } from "../src/document/derive.js";
import { documentToPage, pageToDocument } from "../src/document/index.js";
import { markdownSerialize } from "../src/document/serialize.js";
import { type PageEntry, openData } from "../src/index.js";

// The document loop, from an earlier editor's
// markdown-derive tests and its round trip, minus the cases that
// materialized a binding (Outboard Data has no engine).
const FULL = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));
const PLAIN = fileURLToPath(new URL("../../../../fixtures/corpus-plain", import.meta.url));
const pages = openData({ root: FULL }).entries("pages") as PageEntry[];
const page = (slug: string): ContentDoc => pages.find((p) => p.slug === slug)!.data;

function doc(blocks: Block[], title = "Test"): ContentDoc {
  return { $schema: "corpus/content/v0.1", id: "page.test", meta: { title, intent: "education", canonicalUrl: "/test" }, blocks };
}

/** Strip ids so structure can be compared independently of minting. */
function shape(blocks: Block[]): unknown[] {
  return blocks.map((block) => {
    const { id: _id, ...rest } = block;
    if (block.type === "section" || block.type === "item") return { ...rest, blocks: shape(block.blocks) };
    if (block.type === "group") return { ...rest, items: shape(block.items) };
    return rest;
  });
}

/** Pre-order block ids. */
function ids(blocks: Block[]): string[] {
  return blocks.flatMap((b) => [b.id, ...(b.type === "section" || b.type === "item" ? ids(b.blocks) : b.type === "group" ? ids(b.items) : [])]);
}

describe("round trip over every fixture page", () => {
  for (const entry of pages) {
    it(`pageToDocument → documentToPage gives back ${entry.slug} byte for byte`, () => {
      const document = pageToDocument(entry.data);
      expect(document.unsupported).toEqual([]);
      const back = documentToPage(entry.data, document);
      expect(back.errors).toEqual([]);
      expect(back.doc).toEqual(entry.data);
      // Key order too: the file a save writes is the file that was read.
      expect(`${JSON.stringify(back.doc, null, 2)}\n`).toBe(entry.source);
      // Nothing was lost: no notes on a faithful round trip, except the
      // scratch page linking to a URL, which the corpus notes.
      expect(back.notes.length, back.notes.join("\n")).toBe(entry.slug === "scratch" ? 1 : 0);
      // Idempotent: the page it gives back writes the same document.
      expect(markdownSerialize(back.doc)).toBe(document.body);
    });
  }

  it("editing one paragraph keeps every block id and changes only that block", () => {
    const stored = page("pricing");
    const document = pageToDocument(stored);
    const body = document.body.replace("run client work end to end.", "run client work from pitch to invoice.");
    expect(body).not.toBe(document.body);
    const back = documentToPage(stored, { ...document, body });
    expect(back.errors).toEqual([]);
    expect(back.notes).toEqual([]);
    expect(ids(back.doc.blocks)).toEqual(ids(stored.blocks));
    const changed = JSON.stringify(back.doc).replace("from pitch to invoice.", "end to end.");
    expect(JSON.parse(changed)).toEqual(stored);
  });

  it("rewording a claim-bound sentence drops the binding with a note, keeping the block's id", () => {
    const stored = page("pricing");
    const document = pageToDocument(stored);
    const back = documentToPage(stored, { ...document, body: document.body.replace("14-day free trial", "30-day free trial") });
    expect(back.errors).toEqual([]);
    expect(back.notes).toEqual([expect.stringContaining("claim claim.no-card-trial was bound to")]);
    expect(ids(back.doc.blocks)).toEqual(ids(stored.blocks));
  });

  it("reads a body with CRLF line ends as the same page", () => {
    const stored = page("pricing");
    const document = pageToDocument(stored);
    expect(documentToPage(stored, { ...document, body: document.body.replace(/\n/g, "\r\n") }).doc).toEqual(stored);
  });

  it("moving a section keeps its id and everything inside it (a move)", () => {
    const stored = page("pricing");
    const document = pageToDocument(stored);
    const solo = document.body.indexOf("## Working solo?");
    const ready = document.body.indexOf("## Ready to ship faster?");
    const moved = `${document.body.slice(0, solo)}${document.body.slice(ready)}\n${document.body.slice(solo, ready).trimEnd()}\n`;
    const back = documentToPage(stored, { ...document, body: moved });
    expect(back.errors).toEqual([]);
    expect(back.notes).toEqual([]);
    expect(back.doc.blocks.map((b) => b.id).slice(-2)).toEqual(["b.final-cta", "b.freelancer-cta"]);
    expect(ids(back.doc.blocks).sort()).toEqual(ids(stored.blocks).sort());
  });
});

describe("what a document cannot hold is reported, not lost silently", () => {
  it("a group of one item reads back as a section: corpus-plain's pricing is unsupported", () => {
    const pricing = (openData({ root: PLAIN }).entry("pages/pricing") as PageEntry).data;
    expect(pageToDocument(pricing).unsupported).toEqual(["b.plans", "b.plans-group", "b.plan-team"]);
  });

  it("an untitled section and an empty paragraph are unsupported; their neighbours are not", () => {
    const stored = doc([
      { id: "b.a", type: "section", title: "A", blocks: [{ id: "b.a-text", type: "text", content: [{ t: "Kept." }] }] },
      { id: "b.wrap", type: "section", blocks: [{ id: "b.inner", type: "text", content: [{ t: "Wrapped." }] }] },
      { id: "b.empty", type: "text", content: [] },
    ]);
    expect(pageToDocument(stored).unsupported).toEqual(["b.wrap", "b.empty"]);
  });

  it("a bound group round-trips from the stored page; a changed binding cannot be materialized and blocks the save", () => {
    const home = page("home");
    const document = pageToDocument(home);
    expect(document.body).toContain("```pages\n");
    const changed = documentToPage(home, { ...document, body: document.body.replace('"limit": 3', '"limit": 2') });
    expect(changed.errors).toHaveLength(1);
    expect(changed.errors[0]).toMatch(/^line \d+: .*cannot materialize a binding/);
    const broken = documentToPage(home, { ...document, body: document.body.replace('"limit": 3', '"limit": ') });
    expect(broken.errors.some((e) => e.includes("not valid JSON"))).toBe(true);
  });

  it("deleting a bound group's fence removes the group, like any other block", () => {
    const home = page("home");
    const document = pageToDocument(home);
    const body = document.body.replace(/```pages\n[\s\S]*?\n```\n\n?/, "");
    const back = documentToPage(home, { ...document, body });
    expect(back.errors).toEqual([]);
    expect(ids(back.doc.blocks)).not.toContain("b.from-the-blog-posts");
  });
});

describe("structure", () => {
  it("## opens a section; a lone ### inside is a nested section", () => {
    const { blocks } = deriveContent("## A\n\nIntro.\n\n### Sub\n\nDeep.\n");
    expect(shape(blocks)).toEqual([
      { type: "section", title: "A", blocks: [{ type: "text", content: [{ t: "Intro." }] }, { type: "section", title: "Sub", blocks: [{ type: "text", content: [{ t: "Deep." }] }] }] },
    ]);
  });

  it("two or more sibling sub-headings are a group of items", () => {
    const { blocks } = deriveContent("## Plans\n\n### Free\n\nprice: 0\n\nZero.\n\n### Pro\n\nprice: 19 · period: per month\n\nMore.\n");
    expect(shape(blocks)).toEqual([
      {
        type: "section",
        title: "Plans",
        blocks: [
          {
            type: "group",
            items: [
              { type: "item", title: "Free", attrs: { price: 0 }, blocks: [{ type: "text", content: [{ t: "Zero." }] }] },
              { type: "item", title: "Pro", attrs: { price: 19, period: "per month" }, blocks: [{ type: "text", content: [{ t: "More." }] }] },
            ],
          },
        ],
      },
    ]);
  });

  it("a rule closes the innermost container: content after a group lands in the section", () => {
    const { blocks } = deriveContent("## Plans\n\n### A\n\nOne.\n\n### B\n\nTwo.\n\n---\n\nAll plans include support.\n");
    const section = blocks[0]!;
    if (section.type !== "section") throw new Error("expected a section");
    expect(section.blocks.map((b) => b.type)).toEqual(["group", "text"]);
  });

  it("a rule after a section puts the next run at the top level; a second rule splits groups", () => {
    const { blocks } = deriveContent("## Hero\n\nCopy.\n\n---\n\n### A\n\n### B\n\n---\n\n### C\n\n### D\n\n---\n\n> Quote\n> — Dana\n");
    expect(blocks.map((b) => b.type)).toEqual(["section", "group", "group", "quote"]);
  });

  it("consecutive ## headings are sections, never a group", () => {
    expect(deriveContent("## A\n\n## B\n\n## C\n").blocks.map((b) => b.type)).toEqual(["section", "section", "section"]);
  });

  it("an italic line under a section heading is its subtitle, with an info note", () => {
    const { blocks, notes } = deriveContent("## Pricing\n\n*Start free.*\n\nBody.\n");
    expect(shape(blocks)).toEqual([{ type: "section", title: "Pricing", subtitle: "Start free.", blocks: [{ type: "text", content: [{ t: "Body." }] }] }]);
    expect(notes.some((n) => n.code === "section/subtitle" && n.severity === "info")).toBe(true);
  });

  it("a level-1 heading in the body is read as a section, with a warning", () => {
    const { blocks, notes } = deriveContent("# Over-promoted\n\nText.\n");
    expect(blocks[0]!.type).toBe("section");
    expect(notes.some((n) => n.code === "heading/h1-in-body")).toBe(true);
  });

  it("mints readable ids from headings and scopes leaf ids to their container", () => {
    const section = deriveContent("## Why teams switch\n\nBecause.\n\n- a\n- b\n").blocks[0]!;
    expect(section.id).toBe("b.why-teams-switch");
    if (section.type !== "section") throw new Error("expected a section");
    expect(section.blocks.map((b) => b.id)).toEqual(["b.why-teams-switch-text-1", "b.why-teams-switch-list-1"]);
  });

  it("de-collides duplicate heading slugs", () => {
    expect(deriveContent("## Same\n\n## Same\n").blocks.map((b) => b.id)).toEqual(["b.same", "b.same-2"]);
  });
});

describe("leaves", () => {
  it("CTA lines derive to actions with their intent", () => {
    expect(shape(deriveContent("→ [Start free](page.signup)\n\n→ [Docs](page.resources) {learn}\n").blocks)).toEqual([
      { type: "action", intent: "primary-convert", label: "Start free", target: "page.signup" },
      { type: "action", intent: "learn", label: "Docs", target: "page.resources" },
    ]);
  });

  it("an image on its own line is media with a default intent; a bare target is omitted", () => {
    expect(shape(deriveContent("![A board](asset.product.board)\n\n![No asset yet]()\n").blocks)).toEqual([
      { type: "media", intent: "illustration", assetRef: "asset.product.board", alt: "A board" },
      { type: "media", intent: "illustration", alt: "No asset yet" },
    ]);
  });

  it("an attributed blockquote is a quote; an unattributed one is a pull-quote paragraph with a warning", () => {
    const { blocks, notes } = deriveContent("> Great tool.\n> — Dana Whitfield, VP, Arcadia\n\n> Just a callout.\n");
    expect(shape(blocks)).toEqual([
      { type: "quote", content: [{ t: "Great tool." }], attribution: { name: "Dana Whitfield", role: "VP", org: "Arcadia" } },
      { type: "text", role: "pull-quote", content: [{ t: "Just a callout." }] },
    ]);
    expect(notes.some((n) => n.code === "quote/unattributed")).toBe(true);
  });

  it("marks come back in canonical order and escapes resolve", () => {
    expect(shape(deriveContent("Plain **strong *both*** and [***all***](page.x) and \\*literal\\*.\n").blocks)).toEqual([
      {
        type: "text",
        content: [
          { t: "Plain " },
          { t: "strong ", marks: ["strong"] },
          { t: "both", marks: ["em", "strong"] },
          { t: " and " },
          { t: "all", marks: ["em", "strong", "link"], target: "page.x" },
          { t: " and *literal*." },
        ],
      },
    ]);
  });

  it("nested lists keep their nesting; a nested list records ordering only when it differs", () => {
    const { blocks, notes } = deriveContent("- a\n  - a1\n  - a2\n- b\n  1. b1\n\n1. one\n2. two\n");
    expect(shape(blocks)).toEqual([
      {
        type: "list",
        ordered: false,
        items: [
          { content: [{ t: "a" }], items: [[{ t: "a1" }], [{ t: "a2" }]] },
          { content: [{ t: "b" }], ordered: true, items: [[{ t: "b1" }]] },
        ],
      },
      { type: "list", ordered: true, items: [[{ t: "one" }], [{ t: "two" }]] },
    ]);
    expect(notes.filter((n) => n.severity === "warning")).toEqual([]);
  });

  it("nested lists round-trip through the serializer", () => {
    const stored = doc([
      {
        id: "b.l",
        type: "list",
        ordered: false,
        items: [{ content: [{ t: "Top" }], items: [[{ t: "Inner", claimRef: "claim.soc2" }], { content: [{ t: "Deeper" }], ordered: true, items: [[{ t: "Last" }]] }] }, [{ t: "Plain" }]],
      },
    ]);
    const document = pageToDocument(stored);
    expect(document.body).toBe("- Top\n  - Inner\n  - Deeper\n    1. Last\n- Plain\n");
    const back = documentToPage(stored, document);
    expect(back.doc).toEqual(stored);
    expect(back.notes).toEqual([]);
  });

  it("a matrix round-trips as a pipe table, ids and claim included", () => {
    const stored = doc([
      {
        id: "b.compare",
        type: "section",
        title: "Compare plans",
        blocks: [
          {
            id: "b.plans",
            type: "group",
            role: "plans",
            items: [
              { id: "b.free", type: "item", title: "Free", attrs: { Seats: 1, SSO: false }, blocks: [] },
              { id: "b.pro", type: "item", title: "Pro", attrs: { Seats: 5, "Uptime SLA": { claimRef: "claim.uptime-9999" }, SSO: true }, blocks: [] },
            ],
          },
          { id: "b.note", type: "text", content: [{ t: "Prices exclude tax." }] },
        ],
      },
    ]);
    const document = pageToDocument(stored);
    expect(document.body).toContain("| | Free | Pro |");
    const back = documentToPage(stored, document);
    expect(back.doc).toEqual(stored);
    expect(back.notes).toEqual([]);
    expect(markdownSerialize(back.doc)).toBe(document.body);
  });

  it("fenced embed blocks derive to embeds; any other fence is a code block with its language", () => {
    const { blocks, notes } = deriveContent('```embed help-box\n{ "scope": "/docs" }\n```\n\n```js\nlet x = 1;\n```\n\n```\nplain\n```\n\n    indented();\n');
    expect(shape(blocks)).toEqual([
      { type: "embed", component: "help-box", props: { scope: "/docs" } },
      { type: "code", lang: "js", text: "let x = 1;" },
      { type: "code", text: "plain" },
      { type: "code", text: "indented();" },
    ]);
    expect(notes.filter((n) => n.severity === "warning")).toEqual([]);
  });

  it("two CTA lines in one paragraph are two actions", () => {
    const section = deriveContent("## Go\n\n→ [Read the docs](page.docs)\n→ [See the changelog](page.changelog) {secondary}\n").blocks[0]!;
    if (section.type !== "section") throw new Error("expected a section");
    expect(shape(section.blocks)).toEqual([
      { type: "action", intent: "primary-convert", label: "Read the docs", target: "page.docs" },
      { type: "action", intent: "secondary", label: "See the changelog", target: "page.changelog" },
    ]);
  });

  it("a code block round-trips as a fence, one long enough for the backticks it holds", () => {
    const md = "## Setup\n\n```sh\nnpm install outboard\n```\n\n````md\nUse ```js fences.\n````\n";
    const { blocks, notes } = deriveContent(md);
    expect(notes.filter((n) => n.severity === "warning")).toEqual([]);
    const section = blocks[0]!;
    if (section.type !== "section") throw new Error("expected a section");
    expect(shape(section.blocks)).toEqual([
      { type: "code", lang: "sh", text: "npm install outboard" },
      { type: "code", lang: "md", text: "Use ```js fences." },
    ]);
    expect(markdownSerialize(doc(blocks))).toBe(md);
  });

  it("a pipe table derives to items with attributes: columns are the items, row labels the keys", () => {
    const { blocks, notes } = deriveContent("| | Free | Pro |\n| --- | --- | --- |\n| Seats | 1 | 5 |\n| Uptime SLA | — | 99.9% |\n| SSO | false | true |\n");
    expect(blocks).toMatchObject([
      {
        id: "b.free-group",
        type: "group",
        items: [
          { id: "b.free", type: "item", title: "Free", attrs: { Seats: 1, SSO: false }, blocks: [] },
          { id: "b.pro", type: "item", title: "Pro", attrs: { Seats: 5, "Uptime SLA": "99.9%", SSO: true }, blocks: [] },
        ],
      },
    ]);
    expect(notes.some((n) => n.code === "table/items")).toBe(true);
  });

  it("a URL link target is kept but warned about", () => {
    expect(deriveContent("See [the docs](https://example.com).\n").notes.some((n) => n.code === "link/external-url")).toBe(true);
  });
});

describe("the loop: reconcile + carry", () => {
  it("carries roles, claim bindings, and media intent across an edit; a claim-backed attribute round-trips", () => {
    const stored = doc([
      {
        id: "b.hero",
        type: "section",
        role: "hero",
        title: "Pricing",
        blocks: [
          { id: "b.hero-copy", type: "text", content: [{ t: "More than 12,000 teams", marks: ["strong"], claimRef: "claim.teams-12k" }, { t: " ship with us." }] },
          { id: "b.hero-shot", type: "media", intent: "product-shot", assetRef: "asset.x", alt: "Shot" },
        ],
      },
      {
        id: "b.proof",
        type: "section",
        role: "proof",
        title: "Proof",
        blocks: [
          {
            id: "b.proof-stats",
            type: "group",
            role: "stats",
            items: [
              { id: "b.stat", type: "item", title: "faster", attrs: { value: { claimRef: "claim.ship-2x" } }, blocks: [] },
              { id: "b.stat-2", type: "item", title: "uptime", attrs: { value: { claimRef: "claim.uptime-9999" } }, blocks: [] },
            ],
          },
        ],
      },
    ]);
    const document = pageToDocument(stored);
    // Reword the hero copy around the claim, and add a paragraph.
    const body = document.body.replace(" ship with us.", " build and ship with us.\n\nNew paragraph.");
    const back = documentToPage(stored, { ...document, body });
    expect(back.errors).toEqual([]);
    const hero = back.doc.blocks[0]!;
    if (hero.type !== "section") throw new Error("hero");
    expect(hero.id).toBe("b.hero");
    expect(hero.role).toBe("hero");
    expect(hero.blocks[0]).toEqual({ id: "b.hero-copy", type: "text", content: [{ t: "More than 12,000 teams", marks: ["strong"], claimRef: "claim.teams-12k" }, { t: " build and ship with us." }] });
    expect(hero.blocks[1]!.type).toBe("text"); // the new paragraph, minted
    expect(ids([hero.blocks[1]!])).not.toContain("b.hero-shot");
    expect(hero.blocks[2]).toEqual({ id: "b.hero-shot", type: "media", intent: "product-shot", assetRef: "asset.x", alt: "Shot" });
    expect(back.doc.blocks[1]).toEqual(stored.blocks[1]);
  });

  it("drops a claim binding whose text is gone, and says so", () => {
    const stored = doc([{ id: "b.p", type: "text", content: [{ t: "SOC 2 certified", claimRef: "claim.soc2" }, { t: " today." }] }]);
    const back = documentToPage(stored, { title: "T", description: "", body: "Fully audited today.\n" });
    expect(back.doc.blocks[0]).toEqual({ id: "b.p", type: "text", content: [{ t: "Fully audited today." }] });
    expect(back.notes.some((n) => n.includes("claim.soc2"))).toBe(true);
  });

  it("uses the document's title and description for meta, keeping id, intent, url and key order", () => {
    const back = documentToPage(doc([], "Old"), { title: "New title", description: "A summary.", body: "\n" });
    expect(back.doc.meta).toEqual({ title: "New title", description: "A summary.", intent: "education", canonicalUrl: "/test" });
    expect(back.doc.id).toBe("page.test");
    const stored = page("pricing");
    const kept = documentToPage(stored, { ...pageToDocument(stored), title: "  ", description: "" });
    expect(Object.keys(kept.doc.meta)).toEqual(Object.keys(stored.meta).filter((k) => k !== "description"));
    expect(kept.doc.meta.title).toBe(stored.meta.title);
  });

  it("a schema error comes back as an error, never as a written page", () => {
    const back = documentToPage(doc([]), { title: "T", description: "", body: "![Shot](https://example.com/x.png)\n" });
    expect(back.errors.some((e) => e.startsWith("blocks.0.assetRef"))).toBe(true);
    expect(back.notes.some((n) => n.includes("not an asset reference"))).toBe(true);
  });
});

describe("§3.4 conventions: each one notes or warns, and the prose it consumed is kept", () => {
  const cases: [string, string, string, string][] = [
    ["an attrs line under an item heading", "## Plans\n\n### Team\n\nWarning: do not print wet\n\nBody.\n\n### Solo\n\nSeats: 1\n\nBody.\n", "item/attrs", "do not print wet"],
    ["a subtitle under a section heading", "## About\n\n*What we are for*\n\nBody.\n", "section/subtitle", "What we are for"],
    ["an unattributed quote", "## Voices\n\n> Ship it.\n", "quote/unattributed", "Ship it."],
    ["raw html", "## Embed\n\n<div>kept as text</div>\n", "html/as-text", "kept as text"],
    ["a top-level run of deeper headings", "### One\n\nA.\n\n### Two\n\nB.\n", "heading/top-level-run", "Two"],
    ["a link to a URL", "## Docs\n\nSee [the docs](https://example.com).\n", "link/external-url", "the docs"],
  ];
  for (const [label, markdown, code, kept] of cases) {
    it(label, () => {
      const { blocks, notes } = deriveContent(markdown);
      expect(notes.map((n) => n.code)).toContain(code);
      expect(JSON.stringify(blocks)).toContain(kept);
    });
  }
});
