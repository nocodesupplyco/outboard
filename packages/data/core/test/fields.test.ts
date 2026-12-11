import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { ContentDoc } from "@nocodesupplyco/outboard-schema";
import {
  type Entry,
  FieldNotPlainError,
  type GlobalRecord,
  type MarkdownEntry,
  type PageEntry,
  entryFileText,
  entryText,
  entryTitle,
  getField,
  blockOrders,
  moveBlock,
  removeBlock,
  removeField,
  replaceBlock,
  openData,
  setField,
} from "../src/index.js";

const PLAIN = fileURLToPath(new URL("../../../../fixtures/corpus-plain", import.meta.url));
const FULL = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));
const plain = openData({ root: PLAIN });
const full = openData({ root: FULL });

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const page = (id: string): PageEntry => full.find(id) as PageEntry;
const global = (data: typeof plain, id: string): GlobalRecord => data.find(id) as GlobalRecord;

/** The lines of `after` that differ from `before`'s (same line count). */
function changedLines(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(b.length).toBe(a.length);
  return b.filter((line, i) => line !== a[i]);
}

/** A hand-made Markdown entry, as the reader would make it from `source`. */
function markdownEntry(source: string, data: Record<string, unknown>, body: string): MarkdownEntry {
  return { kind: "markdown", id: "notes/x", collection: "notes", slug: "x", file: "collections/notes/x.md", source, data, body };
}

describe("getField", () => {
  it("reads a page field by block id then field, the longest block id winning", () => {
    expect(getField(page("pages/pricing"), "b.hero.title")).toBe("Pricing that scales with you");
    expect(getField(page("pages/pricing"), "meta.title")).toBe("Pricing");
    expect(getField(page("pages/pricing"), "meta.description")).toBe(page("pages/pricing").data.meta.description);
    expect(getField(page("pages/pricing"), "b.plan-freelancer-desc.content")).toEqual([{ t: "Everything one person needs to run client work end to end." }]);
    // Bound items' ids extend their group's: `b.from-the-blog-posts` is a block too.
    expect(getField(page("pages/home"), "b.from-the-blog-posts.blog.one-source-of-truth.title")).toBe("One source of truth");
    expect(getField(page("pages/home"), "b.from-the-blog-posts.blog.one-source-of-truth.attrs.category")).toBe("Customers");
    expect(getField(plain.find("pages/pricing")!, "b.plan-team.attrs.price")).toEqual({ claimRef: "claim.price-team" });
    expect(getField(page("pages/pricing"), "b.hero-copy.content.0.t")).toBe("More than 12,000 teams");
    expect(getField(page("pages/pricing"), "b.nope.title")).toBeUndefined();
    expect(getField(page("pages/pricing"), "b.hero.nope")).toBeUndefined();
  });

  it("reads a Markdown entry's frontmatter by key path, and its body", () => {
    const post = plain.find("posts/review-in-place")! as MarkdownEntry;
    expect(getField(post, "title")).toBe("Review in place");
    expect(getField(post, "body")).toBe(post.body);
  });

  it("reads a JSON entry or a global by key path, numeric segments indexing arrays", () => {
    expect(getField(plain.find("customers/harbor")!, "since")).toBe(2024);
    expect(getField(global(plain, "globals/footer"), "links.1.label")).toBe("Blog");
    expect(getField(global(full, "globals/nav.main"), "cta.label")).toBe("Start free");
  });
});

describe("setField on a page", () => {
  const pricing = page("pages/pricing");

  it("replaces one string where it sits — the rest of the file is as it was", () => {
    const { file, text } = setField(pricing, "b.hero.title", "Pricing for every team");
    expect(file).toBe("pages/pricing/content.json");
    expect(changedLines(pricing.source!, text)).toEqual(['      "title": "Pricing for every team",']);
  });

  it("sets a field of plain runs: one run keeps its run, several become one", () => {
    const { text } = setField(pricing, "b.plan-freelancer-desc.content", "All one person needs.");
    expect(changedLines(pricing.source!, text)).toEqual(['                  "t": "All one person needs."']);
    const doc: ContentDoc = {
      $schema: "corpus/content/v0.1",
      id: "page.x",
      meta: { title: "X", intent: "education", canonicalUrl: "/x" },
      blocks: [{ id: "b.t", type: "text", content: [{ t: "Two " }, { t: "runs.", marks: [] }] }],
    };
    const entry: PageEntry = { kind: "page", id: "pages/x", collection: "pages", slug: "x", file: "pages/x/content.json", source: `${JSON.stringify(doc, null, 2)}\n`, data: doc };
    const out = JSON.parse(setField(entry, "b.t.content", "One run.").text) as ContentDoc;
    expect(out.blocks[0]).toEqual({ id: "b.t", type: "text", content: [{ t: "One run." }] });
  });

  it("refuses marked text, a cited claim, or a block, with FieldNotPlainError", () => {
    expect(() => setField(pricing, "b.hero-copy.content", "Plain now.")).toThrow(FieldNotPlainError);
    expect(() => setField(plain.find("pages/pricing")!, "b.plan-team.attrs.price", "$15")).toThrow(FieldNotPlainError);
    expect(() => setField(pricing, "b.hero", "A section")).toThrow(FieldNotPlainError);
  });

  it("refuses a change that would not parse as a page, or a path that names no block", () => {
    expect(() => setField(pricing, "b.hero.nope", "x")).toThrow(/would not parse/);
    expect(() => setField(pricing, "b.nope.title", "x")).toThrow(/names no field/);
  });

  it("keeps a number a number when the text still is one", () => {
    expect(changedLines(pricing.source!, setField(pricing, "b.plan-freelancer.attrs.automationRuns", "750").text)).toEqual(['            "automationRuns": 750']);
    expect(changedLines(pricing.source!, setField(pricing, "b.plan-freelancer.attrs.automationRuns", "Unlimited").text)).toEqual(['            "automationRuns": "Unlimited"']);
  });

  it("adds a missing meta.description by rebuilding the file, still canonical", () => {
    const signup = page("pages/signup");
    const without = structuredClone(signup.data);
    delete without.meta.description;
    const entry: PageEntry = { ...signup, data: without, source: entryFileText(signup, without) };
    const { text } = setField(entry, "meta.description", "Start in a minute.");
    expect(text).toBe(entryFileText(signup, { ...without, meta: { ...without.meta, description: "Start in a minute." } }));
  });

  it("entryFileText writes every fixture page back as the file it was read from", () => {
    for (const entry of full.entries("pages") as PageEntry[]) expect(entryFileText(entry, entry.data), entry.slug).toBe(entry.source);
    const home = plain.find("pages/home") as PageEntry;
    expect(entryFileText(home, home.data)).toBe(home.source); // its own key order, not the schema's
  });
});

describe("setField on a Markdown entry", () => {
  const post = plain.find("posts/review-in-place") as MarkdownEntry;

  it("sets a frontmatter key in place, the body untouched", () => {
    const { file, text } = setField(post, "title", "Review where you read");
    expect(file).toBe("collections/posts/review-in-place.md");
    expect(changedLines(post.source!, text)).toEqual(["title: Review where you read"]);
  });

  it("sets the body, the frontmatter untouched", () => {
    const { text } = setField(post, "body", "\nNew body.\n");
    expect(text).toBe(`${post.source!.slice(0, post.source!.length - post.body.length)}\nNew body.\n`);
  });

  it("keeps comments, quoting and order, and indexes a sequence by number", () => {
    const source = '---\n# owner: comms\ntitle: "Old title" # shown on cards\ntags:\n  - one\n  - two\ndate: 2026-09-01\n---\nBody.\n';
    const entry = markdownEntry(source, { title: "Old title", tags: ["one", "two"], date: "2026-09-01" }, "Body.\n");
    expect(setField(entry, "title", "New title").text).toBe(source.replace('"Old title"', '"New title"'));
    expect(setField(entry, "tags.1", "three").text).toBe(source.replace("  - two", "  - three"));
    const added = setField(entry, "summary", "A line: with a colon").text;
    expect(added.startsWith(source.slice(0, source.indexOf("---\nBody")))).toBe(true);
    expect(added).toContain('summary: "A line: with a colon"\n---\nBody.\n');
  });

  it("starts a frontmatter for an entry that had none", () => {
    expect(setField(markdownEntry("Just a body.\n", {}, "Just a body.\n"), "title", "Hello").text).toBe("---\ntitle: Hello\n---\nJust a body.\n");
    expect(setField(markdownEntry("---\n---\nBody\n", {}, "Body\n"), "title", "Hello").text).toBe("---\ntitle: Hello\n---\nBody\n");
  });

  it("entryFileText changes only the keys whose value changed", () => {
    const source = "---\n# kept\ntitle: Keep me\ndate: 2026-09-01\n---\nOld body.\n";
    const entry = markdownEntry(source, { title: "Keep me", date: "2026-09-01" }, "Old body.\n");
    expect(entryFileText(entry, { data: { title: "Keep me", date: "2026-10-01" }, body: "New body.\n" })).toBe("---\n# kept\ntitle: Keep me\ndate: 2026-10-01\n---\nNew body.\n");
    expect(entryFileText(entry, { data: {}, body: "Only a body.\n" })).toBe("Only a body.\n");
    expect(entryFileText({ ...entry, source: undefined }, { data: entry.data, body: entry.body })).toBe("---\ntitle: Keep me\ndate: 2026-09-01\n---\nOld body.\n");
  });
});

describe("setField on a JSON entry and a global", () => {
  it("replaces a value in place, leaving the file's own formatting alone", () => {
    const northwind = plain.find("customers/northwind")!;
    expect(changedLines(northwind.source!, setField(northwind, "quote", "Our docs live here.").text)).toEqual(['  "quote": "Our docs live here.",']);
    const footer = global(plain, "globals/footer");
    const { file, text } = setField(footer, "links.0.label", "Plans");
    expect(file).toBe("globals/footer.json");
    expect(changedLines(footer.source!, text)).toEqual(['    { "label": "Plans", "href": "/pricing" },']);
    const nav = global(full, "globals/nav.main");
    expect(changedLines(nav.source!, setField(nav, "cta.label", "Try it").text)).toEqual(['    "label": "Try it",']);
  });

  it("keeps a number a number, and refuses a cited claim", () => {
    const harbor = plain.find("customers/harbor")!;
    expect(changedLines(harbor.source!, setField(harbor, "since", "2025").text)).toEqual(['  "since": 2025']);
    expect(() => setField(plain.find("customers/northwind")!, "proof", "lots")).toThrow(FieldNotPlainError);
    expect(() => setField(global(plain, "globals/footer"), "links", "Pricing")).toThrow(FieldNotPlainError);
    expect(() => setField(global(plain, "globals/footer"), "links.0", "Pricing")).toThrow(FieldNotPlainError);
  });

  it("entryFileText writes a global with its $schema first, a nav with the nav schema", () => {
    const footer = global(plain, "globals/footer");
    const text = entryFileText(footer, { ...footer.data, copyright: "© 2027" });
    expect(text.startsWith('{\n  "$schema": "corpus/global/v0.1",\n')).toBe(true);
    expect(text.endsWith("}\n")).toBe(true);
    expect(JSON.parse(text)).toEqual({ $schema: "corpus/global/v0.1", ...footer.data, copyright: "© 2027" });
    const nav = global(full, "globals/nav.main");
    expect(entryFileText(nav, nav.data)).toBe(nav.source);
  });

  it("what it writes reads back: every kind, on a copy of the corpus", () => {
    const root = mkdtempSync(join(tmpdir(), "outboard-fields-"));
    temps.push(root);
    cpSync(PLAIN, root, { recursive: true });
    const before = openData({ root });
    const writes: [Entry | GlobalRecord, string, string][] = [
      [before.find("pages/home")!, "b.hero.title", "Write together"],
      [before.find("posts/one-plan")!, "title", "One plan"],
      [before.find("customers/harbor")!, "industry", "Media"],
      [before.find("globals/footer")!, "copyright", "© Fieldnote"],
    ];
    for (const [entry, path, value] of writes) {
      const { file, text } = setField(entry, path, value);
      writeFileSync(join(root, file), text);
    }
    const after = openData({ root });
    expect(after.problems).toEqual([]);
    for (const [entry, path, value] of writes) expect(getField(after.find(entry.id)!, path)).toBe(value);
  });
});

describe("entryTitle and entryText", () => {
  it("titles every kind", () => {
    expect(entryTitle(plain.find("pages/pricing")!)).toBe("Pricing");
    expect(entryTitle(plain.find("posts/review-in-place")!)).toBe("Review in place");
    expect(entryTitle(plain.find("customers/harbor")!)).toBe("Harbor & Co");
    expect(entryTitle(global(plain, "globals/footer"))).toBe("footer");
    expect(entryTitle({ ...(plain.find("customers/harbor") as Entry & { kind: "json" }), data: {} })).toBe("harbor");
  });

  it("a page's text: meta, headings, prose, attributes and claims resolved; no ids or targets", () => {
    const text = entryText(plain.find("pages/pricing")!, plain);
    expect(text).toBe("Pricing One plan for teams, priced per seat. Plans Team price $12 per seat / month");
    const home = entryText(plain.find("pages/home")!, plain);
    expect(home).toContain("Used by 4,000+ teams");
    expect(home).toContain("A team reviewing a draft together"); // media alt
    expect(home).not.toMatch(/claim\.|asset\.|page\./);
  });

  it("a Markdown entry's text: frontmatter strings and the body's words, claims resolved", () => {
    const text = entryText(plain.find("posts/review-in-place")!, plain);
    expect(text).toContain("Review in place");
    expect(text).toContain("Teams on Fieldnote finish reviews in half the time");
    expect(text).toContain("What changes Comments pin to the sentence");
    expect(text).not.toMatch(/@claim|##|asset\.home/);
  });

  it("a JSON entry's and a global's text: strings and numbers, references left out", () => {
    expect(entryText(plain.find("customers/northwind")!, plain)).toBe("Northwind Software Fieldnote is where our docs team lives. 4,000+");
    expect(entryText(plain.find("customers/harbor")!, plain)).toContain("2024");
    expect(entryText(global(plain, "globals/footer"), plain)).toBe("© Fieldnote, Inc. Trusted by 4,000+ teams. Pricing Blog");
  });
});

describe("blockOrders and moveBlock", () => {
  it("lists every list of blocks in order: the page's, a section's, an unbound group's", () => {
    const orders = blockOrders(page("pages/home"));
    expect(orders[""]?.slice(0, 3)).toEqual(["b.hero", "b.logos", "b.features"]);
    expect(orders["b.integrations"]).toEqual(["b.integrations-copy", "b.integrations-group"]);
    expect(orders["b.integrations-group"]?.slice(0, 3)).toEqual(["b.integrations-github", "b.integrations-gitlab", "b.integrations-slack"]);
    // A bound group's query orders it.
    expect(orders["b.from-the-blog-posts"]).toBeUndefined();
  });

  it("moves one item, its text as written and nothing else changed", () => {
    const home = page("pages/home");
    const { file, text } = moveBlock(home, "b.integrations-gitlab", 0);
    expect(file).toBe(home.file);
    const doc = JSON.parse(text) as ContentDoc;
    const order = blockOrders({ ...home, data: doc, source: text } as PageEntry)["b.integrations-group"]!;
    expect(order.slice(0, 3)).toEqual(["b.integrations-gitlab", "b.integrations-github", "b.integrations-slack"]);
    // Same lines, only rearranged: the file keeps its formatting.
    expect(text.split("\n").sort()).toEqual(home.source!.split("\n").sort());
    expect(text.length).toBe(home.source!.length);
    // And back.
    const back = moveBlock({ ...home, data: doc, source: text } as PageEntry, "b.integrations-gitlab", 1);
    expect(back.text).toBe(home.source);
  });

  it("moves a section on the page", () => {
    const home = page("pages/home");
    const { text } = moveBlock(home, "b.integrations", 1);
    expect(blockOrders({ ...home, data: JSON.parse(text), source: text } as PageEntry)[""]!.slice(0, 3)).toEqual(["b.hero", "b.integrations", "b.logos"]);
    expect(text.length).toBe(home.source!.length);
  });

  it("moves to the end", () => {
    const home = page("pages/home");
    const n = blockOrders(home)["b.integrations-group"]!.length;
    const { text } = moveBlock(home, "b.integrations-github", n - 1);
    const order = blockOrders({ ...home, data: JSON.parse(text), source: text } as PageEntry)["b.integrations-group"]!;
    expect(order[n - 1]).toBe("b.integrations-github");
    expect(order[0]).toBe("b.integrations-gitlab");
  });

  it("refuses what isn't an item, a bound group's item, and a place out of range", () => {
    const home = page("pages/home");
    expect(() => moveBlock(home, "b.nope", 0)).toThrow(/names no block/);
    expect(() => moveBlock(home, "b.integrations.title", 0)).toThrow(/names no block/);
    expect(() => moveBlock(home, "b.from-the-blog-posts.blog.one-source-of-truth", 1)).toThrow(/bound/);
    expect(() => moveBlock(home, "b.integrations-github", 99)).toThrow(/no place/);
  });
});

describe("removeBlock", () => {
  it("takes one item out, the rest as written", () => {
    const home = page("pages/home");
    const { file, text } = removeBlock(home, "b.integrations-gitlab");
    expect(file).toBe(home.file);
    const after = { ...home, data: JSON.parse(text) as ContentDoc, source: text } as PageEntry;
    const order = blockOrders(after)["b.integrations-group"]!;
    expect(order).not.toContain("b.integrations-gitlab");
    expect(order.slice(0, 2)).toEqual(["b.integrations-github", "b.integrations-slack"]);
    // Every remaining line was in the file before: nothing else rewritten.
    const lines = new Set(home.source!.split("\n"));
    expect(text.split("\n").every((l) => lines.has(l))).toBe(true);
  });

  it("takes out the first of a list, and a whole section", () => {
    const home = page("pages/home");
    const first = blockOrders(home)["b.integrations-group"]![0]!;
    expect(blockOrders({ ...home, data: JSON.parse(removeBlock(home, first).text), source: "" } as PageEntry)["b.integrations-group"]).not.toContain(first);
    const { text } = removeBlock(home, "b.logos");
    expect(blockOrders({ ...home, data: JSON.parse(text), source: text } as PageEntry)[""]!.slice(0, 2)).toEqual(["b.hero", "b.features"]);
  });

  it("refuses what isn't a block and a bound group's item", () => {
    const home = page("pages/home");
    expect(() => removeBlock(home, "b.nope")).toThrow(/names no block/);
    expect(() => removeBlock(home, "b.integrations.title")).toThrow(/names no block/);
    expect(() => removeBlock(home, "b.from-the-blog-posts.blog.one-source-of-truth")).toThrow(/bound/);
  });
});

describe("replaceBlock", () => {
  it("puts an edited block in its place, the rest of the file as written", () => {
    const home = page("pages/home");
    const team = structuredClone(getField(home, "b.plans-teaser-team")) as { title: string; attrs: Record<string, unknown>; blocks: { id: string }[] };
    team.title = "Teams";
    team.attrs.badge = "Best value";
    const { file, text } = replaceBlock(home, "b.plans-teaser-team", team);
    expect(file).toBe(home.file);
    const after = { ...home, data: JSON.parse(text) as ContentDoc, source: text } as PageEntry;
    expect(getField(after, "b.plans-teaser-team.title")).toBe("Teams");
    expect(getField(after, "b.plans-teaser-team.attrs.badge")).toBe("Best value");
    expect(changedLines(home.source!, text)).toHaveLength(2);
    // Nothing changed: the file as written.
    expect(replaceBlock(home, "b.plans-teaser-team", getField(home, "b.plans-teaser-team")).text).toBe(home.source);
  });

  it("keeps the block's id and type, and no id on the page twice", () => {
    const home = page("pages/home");
    const team = structuredClone(getField(home, "b.plans-teaser-team")) as { id: string; type: string; title: unknown; blocks: { id: string }[] };
    expect(() => replaceBlock(home, "b.plans-teaser-team", { ...team, id: "b.other" })).toThrow(/keeps its id and its type/);
    expect(() => replaceBlock(home, "b.plans-teaser-team", { ...team, type: "section" })).toThrow(/keeps its id and its type/);
    expect(() => replaceBlock(home, "b.plans-teaser-team", { ...team, title: 4 })).toThrow(/would not parse/);
    expect(() => replaceBlock(home, "b.plans-teaser-team", { ...team, blocks: [...team.blocks, { ...team.blocks[0]!, id: "b.hero" }] })).toThrow(/twice/);
    expect(() => replaceBlock(home, "b.nope", team)).toThrow(/names no block/);
    // A block inside it left out, and a new one with an id of its own, both stand.
    const { text } = replaceBlock(home, "b.plans-teaser-team", { ...team, blocks: [{ id: "b.plans-teaser-team-note", type: "text", content: [{ t: "New." }] }] });
    expect(JSON.stringify(JSON.parse(text))).toContain("b.plans-teaser-team-note");
  });
});

describe("removeField", () => {
  it("takes one line out of a block, the rest as written", () => {
    const about = page("pages/about");
    expect(getField(about, "b.hero.subtitle")).toBeTruthy();
    const { file, text } = removeField(about, "b.hero.subtitle");
    expect(file).toBe(about.file);
    const after = { ...about, data: JSON.parse(text) as ContentDoc, source: text } as PageEntry;
    expect(getField(after, "b.hero.subtitle")).toBeUndefined();
    expect(getField(after, "b.hero.title")).toBe(getField(about, "b.hero.title"));
    // One line fewer, and every line left was in the file before.
    const lines = about.source!.split("\n");
    expect(text.split("\n")).toHaveLength(lines.length - 1);
    expect(text.split("\n").every((l) => lines.includes(l))).toBe(true);
  });

  it("takes out one attribute of a block, the others kept", () => {
    const home = page("pages/home");
    expect(getField(home, "b.plans-teaser-team.attrs.badge")).toBe("Most popular");
    const { text } = removeField(home, "b.plans-teaser-team.attrs.badge");
    const after = { ...home, data: JSON.parse(text) as ContentDoc, source: text } as PageEntry;
    expect(getField(after, "b.plans-teaser-team.attrs.badge")).toBeUndefined();
    expect(getField(after, "b.plans-teaser-team.attrs.period")).toBe("per user / month");
    expect(getField(after, "b.plans-teaser-team.title")).toBe("Team");
    const lines = home.source!.split("\n");
    expect(text.split("\n")).toHaveLength(lines.length - 1);
    expect(() => removeField(home, "b.plans-teaser-team.attrs")).toThrow(/can't be without its attrs/);
    expect(() => removeField(home, "b.plans-teaser-team.attrs.nope")).toThrow(/names no field/);
    expect(() => removeField(home, "b.plans-teaser-team-list.items.0")).toThrow(/names no field/);
  });

  it("refuses what makes the block, what isn't a field, and what the page can't be without", () => {
    const about = page("pages/about");
    expect(() => removeField(about, "b.hero.id")).toThrow(/can't be without its id/);
    expect(() => removeField(about, "b.hero.nope")).toThrow(/names no field/);
    expect(() => removeField(about, "b.hero")).toThrow(/names no field/);
    expect(() => removeField(about, "meta.title")).toThrow(/names no field/);
    const text = about.data.blocks.flatMap((b) => ("blocks" in b ? b.blocks : [])).find((b) => b.type === "text")!;
    expect(() => removeField(about, `${text.id}.content`)).toThrow(/would not parse/);
  });
});

describe("entryFileText keeps a list's style", () => {
  it("a flow list stays on one line, a block list stays a block", () => {
    const source = "---\ntitle: Hi\ntags: [a, b]\nmore:\n  - x\n---\nBody.\n";
    const entry = markdownEntry(source, { title: "Hi", tags: ["a", "b"], more: ["x"] }, "Body.\n");
    expect(entryFileText(entry, { data: { title: "Hi", tags: ["a", "b", "c"], more: ["x", "y"] }, body: "Body.\n" })).toBe("---\ntitle: Hi\ntags: [a, b, c]\nmore:\n  - x\n  - y\n---\nBody.\n");
  });
});
