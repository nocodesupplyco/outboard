import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Block, ContentDoc } from "@nocodesupplyco/outboard-schema";
import { pageToDocument } from "../src/document/index.js";
import { markdownSerialize } from "../src/document/serialize.js";
import { type PageEntry, openData } from "../src/index.js";

// The Markdown serializer's tests.
const FULL = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));
const data = openData({ root: FULL });
const pages = data.entries("pages") as PageEntry[];
const pricing = (data.entry("pages/pricing") as PageEntry).data;

/** Wrap blocks in a minimal valid ContentDoc for unit tests. */
function doc(blocks: Block[], title = "Test"): ContentDoc {
  return { $schema: "corpus/content/v0.1", id: "page.test", meta: { title, intent: "education", canonicalUrl: "/test" }, blocks };
}

/** The serialized body (markdownSerialize IS body-only — choice 1). */
function body(blocks: Block[]): string {
  return markdownSerialize(doc(blocks));
}

describe("markdownSerialize on the fixture corpus", () => {
  it("is deterministic — serializing the pricing fixture twice is byte-identical", () => {
    expect(markdownSerialize(structuredClone(pricing))).toBe(markdownSerialize(pricing));
  });

  it("matches the pricing snapshot in full", () => {
    expect(markdownSerialize(pricing)).toMatchSnapshot();
  });

  it("serializes every fixture page without throwing", () => {
    expect(pages.length).toBeGreaterThanOrEqual(5);
    for (const page of pages) {
      const md = markdownSerialize(page.data);
      expect(md.length, page.slug).toBeGreaterThan(0);
      expect(md.endsWith("\n"), page.slug).toBe(true);
      expect(md.startsWith("# "), page.slug).toBe(false); // no H1: the title is a field
      expect(md.startsWith("## "), page.slug).toBe(true); // the body starts at the first section
    }
  });

  it("pageToDocument splits title / description / body, description defaulting to empty", () => {
    const out = pageToDocument(pricing);
    expect(out.title).toBe("Pricing");
    expect(out.description).toBe(pricing.meta.description);
    expect(out.body).toBe(markdownSerialize(pricing));
    expect(pageToDocument(doc([], "Bare"))).toEqual({ title: "Bare", description: "", body: "\n", unsupported: [] });
  });
});

describe("block types", () => {
  it("never renders meta.title into the body — an empty body is one newline", () => {
    expect(markdownSerialize(doc([], "Pricing"))).toBe("\n");
  });

  it("section → heading at derived depth with an italic subtitle line", () => {
    expect(body([{ id: "b.s", type: "section", title: "Hero", subtitle: "Sub line", blocks: [{ id: "b.t", type: "text", content: [{ t: "Body." }] }] }])).toBe("## Hero\n\n*Sub line*\n\nBody.\n");
  });

  it("nested sections go one heading level deeper", () => {
    expect(body([{ id: "b.s", type: "section", title: "Outer", blocks: [{ id: "b.n", type: "section", title: "Inner", blocks: [] }] }])).toBe("## Outer\n\n### Inner\n");
  });

  it("an untitled section is invisible — children render in place", () => {
    expect(body([{ id: "b.s", type: "section", blocks: [{ id: "b.t", type: "text", content: [{ t: "Alone." }] }] }])).toBe("Alone.\n");
  });

  it("text → inline marks in canonical order, link target as a corpus ref", () => {
    expect(
      body([
        {
          id: "b.t",
          type: "text",
          content: [
            { t: "Plain " },
            { t: "strong", marks: ["strong"] },
            { t: " and " },
            { t: "em", marks: ["em"] },
            { t: " and " },
            { t: "both", marks: ["em", "strong"] },
            { t: " and " },
            { t: "a link", marks: ["link"], target: "page.pricing" },
            { t: "." },
          ],
        },
      ]),
    ).toBe("Plain **strong** and *em* and ***both*** and [a link](page.pricing).\n");
  });

  it("a run's claimRef renders the text plainly (§3.2 non-derivable)", () => {
    expect(body([{ id: "b.t", type: "text", content: [{ t: "12,000 teams", claimRef: "claim.teams-12k" }] }])).toBe("12,000 teams\n");
  });

  it("list → dash items, ordered lists numbered sequentially", () => {
    expect(
      body([
        { id: "b.u", type: "list", ordered: false, items: [[{ t: "One" }], [{ t: "Two" }]] },
        { id: "b.o", type: "list", ordered: true, items: [[{ t: "First" }], [{ t: "Second" }]] },
      ]),
    ).toBe("- One\n- Two\n\n1. First\n2. Second\n");
  });

  it("group is invisible; items head one level deeper than a section in its slot, attrs on one compact line", () => {
    expect(
      body([
        {
          id: "b.g",
          type: "group",
          role: "plans",
          items: [
            { id: "b.i", type: "item", title: "Freelancer", attrs: { plan: "freelancer", price: 19, popular: false }, blocks: [{ id: "b.d", type: "text", content: [{ t: "Desc." }] }] },
            { id: "b.j", type: "item", title: "Team", blocks: [] },
          ],
        },
      ]),
    ).toBe("### Freelancer\n\nplan: freelancer · price: 19 · popular: false\n\nDesc.\n\n### Team\n");
  });

  it("a matrix — attribute-only items sharing two or more keys — is a pipe table", () => {
    expect(
      body([
        {
          id: "b.g",
          type: "group",
          items: [
            { id: "b.free", type: "item", title: "Free", attrs: { Seats: 1, SSO: false }, blocks: [] },
            { id: "b.pro", type: "item", title: "Pro|Plus", attrs: { Seats: 5, "Uptime SLA": { claimRef: "claim.uptime-9999" }, SSO: true }, blocks: [] },
          ],
        },
      ]),
    ).toBe("| | Free | Pro\\|Plus |\n| --- | --- | --- |\n| Seats | 1 | 5 |\n| Uptime SLA | — | @claim.uptime-9999 |\n| SSO | false | true |\n");
  });

  it("a matrix opens no heading container: a paragraph after it needs no rule, and the section it ends closes with one", () => {
    expect(
      body([
        {
          id: "b.s",
          type: "section",
          title: "Plans",
          blocks: [
            { id: "b.g", type: "group", items: [{ id: "b.a", type: "item", title: "A", attrs: { x: 1, y: 2 }, blocks: [] }, { id: "b.b", type: "item", title: "B", attrs: { x: 3 }, blocks: [] }] },
            { id: "b.t", type: "text", content: [{ t: "After." }] },
          ],
        },
        { id: "b.p", type: "text", content: [{ t: "Outside." }] },
      ]),
    ).toBe("## Plans\n\n| | A | B |\n| --- | --- | --- |\n| x | 1 | 3 |\n| y | 2 | — |\n\nAfter.\n\n---\n\nOutside.\n");
  });

  it("stats (one key) and items with prose stay headings with attrs lines", () => {
    expect(
      body([{ id: "b.g", type: "group", role: "stats", items: [{ id: "b.i", type: "item", title: "faster", attrs: { value: 2 }, blocks: [] }, { id: "b.j", type: "item", title: "teams", attrs: { value: 12000 }, blocks: [] }] }]),
    ).toBe("### faster\n\nvalue: 2\n\n### teams\n\nvalue: 12000\n");
  });

  it("an attribute that cites a claim → @claim.x on the attrs line", () => {
    expect(body([{ id: "b.g", type: "group", role: "stats", items: [{ id: "b.i", type: "item", title: "faster releases", attrs: { value: { claimRef: "claim.ship-2x" }, since: 2024 }, blocks: [] }] }])).toBe(
      "### faster releases\n\nvalue: @claim.ship-2x · since: 2024\n",
    );
  });

  it("quote → blockquote with an attribution line", () => {
    expect(body([{ id: "b.q", type: "quote", content: [{ t: "One source of truth." }], attribution: { name: "Dana Whitfield", role: "VP of Engineering", org: "Arcadia Labs" } }])).toBe(
      "> One source of truth.\n> — Dana Whitfield, VP of Engineering, Arcadia Labs\n",
    );
  });

  it("action → explicit CTA line; primary-convert bare, other intents as a brace suffix (convention 12)", () => {
    expect(
      body([
        { id: "b.a", type: "action", intent: "primary-convert", label: "Start free", target: "page.signup" },
        { id: "b.b", type: "action", intent: "secondary", label: "Learn more", target: "page.product" },
        { id: "b.c", type: "action", intent: "learn", label: "See the docs", target: "page.resources" },
        { id: "b.d", type: "action", intent: "contact", label: "Talk to sales", target: "page.contact" },
      ]),
    ).toBe("→ [Start free](page.signup)\n\n→ [Learn more](page.product) {secondary}\n\n→ [See the docs](page.resources) {learn}\n\n→ [Talk to sales](page.contact) {contact}\n");
  });

  it("a CTA label is inline-escaped like any other prose", () => {
    expect(body([{ id: "b.a", type: "action", intent: "primary-convert", label: "Try [beta]", target: "page.signup" }])).toBe("→ [Try \\[beta\\]](page.signup)\n");
  });

  it("a paragraph that is only a link stays a paragraph — never mistaken for an action", () => {
    expect(body([{ id: "b.t", type: "text", content: [{ t: "Learn more", marks: ["strong", "link"], target: "page.product" }] }])).toBe("[**Learn more**](page.product)\n");
  });

  it("media → image with asset ref target; omitted ref leaves the target empty", () => {
    expect(
      body([
        { id: "b.m", type: "media", intent: "illustration", assetRef: "asset.logos.arcadia", alt: "Arcadia logo" },
        { id: "b.n", type: "media", intent: "ambient", alt: "Placeholder" },
      ]),
    ).toBe("![Arcadia logo](asset.logos.arcadia)\n\n![Placeholder]()\n");
  });

  it("embed → fenced block with the component on the info string and props as JSON", () => {
    expect(body([{ id: "b.e", type: "embed", component: "roi-calculator", props: { seats: 5 } }])).toBe('```embed roi-calculator\n{\n  "seats": 5\n}\n```\n');
    expect(body([{ id: "b.f", type: "embed", component: "spacer" }])).toBe("```embed spacer\n```\n");
  });

  it("a bound group is its binding in a pages fence, never the copies, and opens no heading container (convention 14)", () => {
    expect(
      body([
        {
          id: "b.s",
          type: "section",
          title: "Latest",
          blocks: [
            { id: "b.g", type: "group", binding: { source: "pages", archetype: "archetype.article", limit: 2 }, items: [{ id: "b.g.one", type: "item", title: "One", blocks: [] }] },
            { id: "b.t", type: "text", content: [{ t: "More soon." }] },
          ],
        },
      ]),
    ).toBe('## Latest\n\n```pages\n{\n  "source": "pages",\n  "archetype": "archetype.article",\n  "limit": 2\n}\n```\n\nMore soon.\n');
  });

  it("escapes markdown-significant characters and block starts in prose", () => {
    expect(
      body([
        { id: "b.t", type: "text", content: [{ t: "a *literal* [bracket] and_underscore" }] },
        { id: "b.u", type: "text", content: [{ t: "- not a list" }] },
        { id: "b.v", type: "text", content: [{ t: "3. not ordered" }] },
      ]),
    ).toBe("a \\*literal\\* \\[bracket\\] and\\_underscore\n\n\\- not a list\n\n3\\. not ordered\n");
  });
});
