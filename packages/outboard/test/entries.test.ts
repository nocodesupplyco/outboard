// The content editor's routes (contracts §6) over fixtures/corpus-plain:
// an entry as the editor sees it, a save as a commit by the person, and
// Edit mode's one-field write.

import { cpSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyTypedFields, typedFields } from "../src/server/fields.js";
import type { EntryField } from "../src/server/types.js";
import { seededStore, signIn, testOutboard } from "./helpers.js";

const PLAIN = fileURLToPath(new URL("../../../fixtures/corpus-plain", import.meta.url));

function setup() {
  const repo = mkdtempSync(join(tmpdir(), "outboard-entries-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  const store = seededStore();
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
  return { outboard, store, repo };
}

const decode = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");

describe("typedFields", () => {
  it("lists text leaves, keeps machinery and claim citations read-only, and edits numbers, switches, dates and lists of words", () => {
    const fields = typedFields({ $schema: "x", name: "Harbor", since: 2024, live: true, joined: "2025-03-01", tags: ["a", "b"], links: [{ label: "Pricing", href: "/pricing" }], price: { claimRef: "claim.x" } }, undefined);
    expect(fields.map((f) => [f.path, f.editable, f.kind ?? "text"])).toEqual([
      ["name", true, "text"],
      ["since", true, "number"],
      ["live", true, "boolean"],
      ["joined", true, "date"],
      ["tags", true, "list"],
      ["links.0.label", true, "text"],
      ["links.0.href", false, "text"],
      ["price", false, "text"],
    ]);
    expect(fields.find((f) => f.path === "tags")!.items).toEqual(["a", "b"]);
    expect(fields.find((f) => f.path === "links.0.label")!.label).toBe("Links › 1 › label");
  });

  it("shows declared fields first, in order, with what qualifies them; a missing one empty; a value that doesn't fit as it is", () => {
    const specs = { title: { type: "string", required: true }, kind: { type: "string", options: ["a", "b"] }, related: { type: "list", of: "entry", collection: "posts" }, when: { type: "date" } } as const;
    const fields = typedFields({ when: "soon", title: "Hi", extra: 1 }, specs as never, { refs: "slug" });
    expect(fields.map((f) => [f.path, f.kind ?? "text", f.missing ?? false])).toEqual([
      ["title", "text", false],
      ["kind", "choice", true],
      ["related", "list", true],
      ["when", "text", false],
      ["extra", "number", false],
    ]);
    expect(fields[1]).toMatchObject({ options: ["a", "b"] });
    expect(fields[2]).toMatchObject({ of: "entry", collection: "posts", refs: "slug", items: [] });
    expect(fields[0]).toMatchObject({ required: true });
  });

  it("saves each kind as the record stores it, leaves an untouched missing field out, and refuses what doesn't fit", () => {
    const specs = { n: { type: "number" }, on: { type: "boolean" }, d: { type: "date", required: true }, c: { type: "string", options: ["x", "y"] }, tags: { type: "list" }, summary: { type: "string" } } as const;
    const data = { n: 1, on: false, d: "2026-01-01", tags: ["one"] };
    const before = typedFields(data, specs as never);
    const set = (path: string, change: Partial<EntryField>) => before.map((f) => (f.path === path ? { ...f, ...change } : f));
    const edit = (next: EntryField[]) => applyTypedFields(data, before, next).data;
    expect(edit(set("n", { value: "2.5" }))).toEqual({ ...data, n: 2.5 });
    expect(edit(set("n", { value: "" }))).toEqual({ on: false, d: "2026-01-01", tags: ["one"] });
    expect(edit(set("on", { value: "true" }))).toEqual({ ...data, on: true });
    expect(edit(set("c", { value: "y" }))).toEqual({ ...data, c: "y" });
    expect(edit(set("tags", { items: ["one", "two"] }))).toEqual({ ...data, tags: ["one", "two"] });
    expect(edit(set("summary", { value: "" }))).toEqual(data);
    expect(() => edit(set("c", { value: "z" }))).toThrow(/can be x, y/);
    expect(() => edit(set("d", { value: "" }))).toThrow(/required/);
    expect(() => edit(set("d", { value: "Jan 1" }))).toThrow(/date/);
    expect(() => edit(set("n", { value: "lots" }))).toThrow(/number/);
  });
});

describe("a collection's declared fields in the editor", () => {
  it("opens a post with its tags, switch and related posts typed, and saves them into the frontmatter as written", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=posts/one-plan");
    const by = (path: string) => open.body.doc.fields.find((f: EntryField) => f.path === path) as EntryField;
    expect(by("date")).toMatchObject({ kind: "date", value: "2026-09-20", required: true });
    expect(by("tags")).toMatchObject({ kind: "list", of: "choice", items: ["pricing"], options: ["pricing", "product", "review"] });
    expect(by("featured")).toMatchObject({ kind: "boolean", value: "true", label: "Featured on the home page" });
    expect(by("related")).toMatchObject({ kind: "list", of: "entry", collection: "posts", refs: "id", items: [], missing: true });
    expect(by("summary")).toMatchObject({ kind: "text", value: "", missing: true });
    const fields = open.body.doc.fields.map((f: EntryField) =>
      f.path === "tags" ? { ...f, items: ["pricing", "product"] } : f.path === "related" ? { ...f, items: ["posts/review-in-place"] } : f.path === "date" ? { ...f, value: "2026-09-21" } : f.path === "featured" ? { ...f, value: "false" } : f,
    );
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=posts/one-plan", { version: open.body.version, doc: { ...open.body.doc, fields } });
    expect(saved.status).toBe(200);
    const text = decode(await store.read("main", "outboard/content/collections/posts/one-plan.md"));
    expect(text.split("---")[1]).toBe("\ntitle: One plan, priced per seat\ndate: 2026-09-21\ntags: [pricing, product]\nfeatured: false\nrelated:\n  - posts/review-in-place\n");
    const refused = await cobie.json("PUT", "/outboard/api/entries?id=posts/one-plan", { version: saved.body.version, doc: { ...saved.body.doc, fields: saved.body.doc.fields.map((f: EntryField) => (f.path === "tags" ? { ...f, items: ["gossip"] } : f)) } });
    expect(refused.status).toBe(422);
  });
});

describe("GET /outboard/api/entries", () => {
  it("opens a page as a document, a markdown entry and a JSON entry as fields, a claim and a global", async () => {
    const { outboard } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const page = await cobie.json("GET", "/outboard/api/entries?id=pages/pricing");
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ id: "pages/pricing", itemKind: "entry", title: "Pricing", file: "pages/pricing/content.json" });
    expect(page.body.doc.kind).toBe("page");
    expect(page.body.doc.title).toBe("Pricing");
    expect(page.body.version).toMatch(/^[0-9a-f]{16}$/);
    const post = await cobie.json("GET", "/outboard/api/entries?id=posts/one-plan");
    expect(post.body.doc.kind).toBe("markdown");
    expect(post.body.doc.body).toContain("@claim.price-team");
    const customer = await cobie.json("GET", "/outboard/api/entries?id=customers/harbor");
    expect(customer.body.doc.fields.find((f: { path: string }) => f.path === "quote").value).toBe("We cut our review cycle in half.");
    const claim = await cobie.json("GET", "/outboard/api/entries?id=claim.price-team");
    expect(claim.body.doc).toEqual({ kind: "claim", statement: "The Team plan costs $12 per seat per month", value: "$12" });
    const global = await cobie.json("GET", "/outboard/api/entries?id=globals/footer");
    expect(global.body.itemKind).toBe("global");
    expect((await cobie.json("GET", "/outboard/api/entries?id=pages/nope")).status).toBe(404);
  });

  it("answers 404 on a site without a corpus", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("GET", "/outboard/api/entries?id=pages/pricing")).status).toBe(404);
  });
});

describe("PUT /outboard/api/entries", () => {
  it("commits a changed field as the person, and refuses a stale version", async () => {
    const { outboard, store, repo } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=customers/harbor");
    const fields = open.body.doc.fields.map((f: { path: string; value: string }) => (f.path === "quote" ? { ...f, value: "We halved our review cycle." } : f));
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=customers/harbor", { version: open.body.version, doc: { kind: "json", fields } });
    expect(saved.status).toBe(200);
    const commit = store.commits[store.commits.length - 1]!;
    expect(commit.message).toBe("Edit customers/harbor · quote");
    expect(commit.author.name).toBe("Cobie Moss");
    expect(commit.paths).toEqual(["outboard/content/collections/customers/harbor.json"]);
    const written = JSON.parse(decode(await store.read("main", "outboard/content/collections/customers/harbor.json")));
    expect(written).toEqual({ ...JSON.parse(readFileSync(join(repo, "outboard/content/collections/customers/harbor.json"), "utf8")), quote: "We halved our review cycle." });
    const stale = await cobie.json("PUT", "/outboard/api/entries?id=customers/harbor", { version: "0000000000000000", doc: { kind: "json", fields } });
    expect(stale.status).toBe(409);
  });

  it("saves a page document through the document loop, keeping block ids", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=pages/pricing");
    const doc = { ...open.body.doc, title: "Pricing for teams" };
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=pages/pricing", { version: open.body.version, doc });
    expect(saved.status).toBe(200);
    const written = JSON.parse(decode(await store.read("main", "outboard/content/pages/pricing/content.json")));
    expect(written.meta.title).toBe("Pricing for teams");
    expect(written.blocks[0].id).toBe("b.plans");
  });

  it("updates a claim's value", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=claim.price-team");
    await cobie.json("PUT", "/outboard/api/entries?id=claim.price-team", { version: open.body.version, doc: { kind: "claim", statement: open.body.doc.statement, value: "$14" } });
    const written = JSON.parse(decode(await store.read("main", "outboard/content/claims/claims.json")));
    expect(written.claims.find((c: { id: string }) => c.id === "claim.price-team").value).toBe("$14");
  });

  it("lets a commenter read but not write", async () => {
    const { outboard } = setup();
    const bo = await signIn(outboard, "bo@example.com");
    const open = await bo.json("GET", "/outboard/api/entries?id=customers/harbor");
    expect(open.body.readOnly).toContain("comment but not edit");
    expect((await bo.json("PUT", "/outboard/api/entries?id=customers/harbor", { version: open.body.version, doc: open.body.doc })).status).toBe(403);
  });
});

describe("PATCH /outboard/api/fields", () => {
  it("writes one plain field by its annotation path, and refuses one with a cited claim", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ok = await cobie.json("PATCH", "/outboard/api/fields", { entry: "pages/pricing", path: "b.plans.title", value: "Plans and pricing" });
    expect(ok.status).toBe(200);
    const commit = store.commits[store.commits.length - 1]!;
    expect(commit.message).toBe("Edit pages/pricing · b.plans.title");
    expect(JSON.parse(decode(await store.read("main", "outboard/content/pages/pricing/content.json"))).blocks[0].title).toBe("Plans and pricing");
    const cited = await cobie.json("PATCH", "/outboard/api/fields", { entry: "pages/pricing", path: "b.plan-team.attrs.price", value: "$14" });
    expect(cited.status).toBe(422);
  });
});

describe("a button's fields on the page", () => {
  it("reads its link and style, and writes label, link and style as one commit", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const read = await cobie.json("GET", "/outboard/api/fields?entry=pages/home&path=b.hero-action.target&path=b.hero-action.intent&path=b.hero-action.nothing");
    expect(read.body.values).toEqual({ "b.hero-action.target": "page.pricing", "b.hero-action.intent": "primary-convert", "b.hero-action.nothing": null });
    const before = store.commits.length;
    const ok = await cobie.json("PATCH", "/outboard/api/fields", {
      entry: "pages/home",
      fields: [
        { path: "b.hero-action.label", value: "Compare plans" },
        { path: "b.hero-action.target", value: "page.about" },
        { path: "b.hero-action.intent", value: "secondary" },
      ],
    });
    expect(ok.status).toBe(200);
    expect(store.commits.length).toBe(before + 1);
    expect(store.commits[store.commits.length - 1]!.message).toBe("Edit pages/home · b.hero-action.label, b.hero-action.target, b.hero-action.intent");
    const text = decode(await store.read("main", "outboard/content/pages/home/content.json"));
    expect(text).toContain('"label": "Compare plans"');
    expect(text).toContain('"target": "page.about"');
    expect(text).toContain('"intent": "secondary"');
    const bad = await cobie.json("PATCH", "/outboard/api/fields", { entry: "pages/home", fields: [{ path: "b.hero-action.intent", value: "loud" }] });
    expect(bad.status).toBe(400);
  });
});

/** The plain corpus, its home page given a paragraph with formatting and a link. */
function setupRich() {
  const repo = mkdtempSync(join(tmpdir(), "outboard-entries-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  const file = join(repo, "outboard/content/pages/home/content.json");
  const home = JSON.parse(readFileSync(file, "utf8"));
  home.blocks[0].blocks.push({ id: "b.hero-more", type: "text", content: [{ t: "Read " }, { t: "the plans", marks: ["link"], target: "page.pricing" }, { t: " and " }, { t: "start", marks: ["strong"] }, { t: " today." }] });
  writeFileSync(file, `${JSON.stringify(home, null, 2)}\n`);
  const store = seededStore();
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
  return { outboard, store, repo };
}

describe("PATCH /outboard/api/fields with runs", () => {
  const shown = [{ text: "Read " }, { text: "the plans", href: "/pricing" }, { text: " and " }, { text: "start", marks: ["strong"] }, { text: " today." }];

  it("keeps formatting typed on the page, and a link's target from the address the page drew", async () => {
    const { outboard, store } = setupRich();
    const cobie = await signIn(outboard, "cobie@example.com");
    const runs = [{ text: "Read " }, { text: "the plans", href: "/pricing" }, { text: " and " }, { text: "start", marks: ["strong", "em"] }, { text: " now, or " }, { text: "ask us", href: "mailto:hi@example.com" }, { text: "." }];
    const ok = await cobie.json("PATCH", "/outboard/api/fields", { entry: "pages/home", path: "b.hero-more.content", shown, runs });
    expect(ok.status).toBe(200);
    const written = JSON.parse(decode(await store.read("main", "outboard/content/pages/home/content.json")));
    const block = written.blocks[0].blocks.find((b: { id: string }) => b.id === "b.hero-more");
    expect(block.content).toEqual([
      { t: "Read " },
      { t: "the plans", marks: ["link"], target: "page.pricing" },
      { t: " and " },
      { t: "start", marks: ["em", "strong"] },
      { t: " now, or " },
      { t: "ask us", marks: ["link"], target: "mailto:hi@example.com" },
      { t: "." },
    ]);
  });

  it("refuses when the page draws the field differently from how it's saved, and when it cites a claim", async () => {
    const { outboard } = setupRich();
    const cobie = await signIn(outboard, "cobie@example.com");
    const drawn = shown.map((r) => ({ text: r.text }));
    expect((await cobie.json("PATCH", "/outboard/api/fields", { entry: "pages/home", path: "b.hero-more.content", shown: drawn, runs: drawn })).status).toBe(409);
    const cited = [{ text: "Used by 4,000+ teams who would rather write than wrangle tools." }];
    expect((await cobie.json("PATCH", "/outboard/api/fields", { entry: "pages/home", path: "b.hero-copy.content", shown: cited, runs: cited })).status).toBe(422);
  });

  it("puts plain runs into a plain string field, and refuses formatting there", async () => {
    const { outboard, store } = setupRich();
    const cobie = await signIn(outboard, "cobie@example.com");
    const title = [{ text: "Plans" }];
    expect((await cobie.json("PATCH", "/outboard/api/fields", { entry: "pages/pricing", path: "b.plans.title", shown: title, runs: [{ text: "All plans" }] })).status).toBe(200);
    expect(JSON.parse(decode(await store.read("main", "outboard/content/pages/pricing/content.json"))).blocks[0].title).toBe("All plans");
    const fresh = await signIn(setupRich().outboard, "cobie@example.com");
    expect((await fresh.json("PATCH", "/outboard/api/fields", { entry: "pages/pricing", path: "b.plans.title", shown: title, runs: [{ text: "Plans", marks: ["strong"] }] })).status).toBe(422);
  });
});

describe("a page's settings", () => {
  it("opens and saves its path, search title and share image; refuses a taken path and an unknown asset", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=pages/pricing");
    expect(open.body.doc).toMatchObject({ path: "/pricing", seoTitle: "", image: "" });
    const taken = await cobie.json("PUT", "/outboard/api/entries?id=pages/pricing", { version: open.body.version, doc: { ...open.body.doc, path: "/" } });
    expect(taken.status).toBe(409);
    const unknown = await cobie.json("PUT", "/outboard/api/entries?id=pages/pricing", { version: open.body.version, doc: { ...open.body.doc, image: "asset.nope" } });
    expect(unknown.status).toBe(422);
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=pages/pricing", { version: open.body.version, doc: { ...open.body.doc, path: "plans/", seoTitle: "Plans and pricing", image: "asset.home.hero" } });
    expect(saved.status).toBe(200);
    expect(store.commits[store.commits.length - 1]!.message).toBe("Edit pages/pricing · move to /plans");
    const meta = JSON.parse(decode(await store.read("main", "outboard/content/pages/pricing/content.json"))).meta;
    expect(meta).toMatchObject({ canonicalUrl: "/plans", seoTitle: "Plans and pricing", image: "asset.home.hero" });
    // A search title the same as the title is no search title of its own.
    const plain = await signIn(setup().outboard, "cobie@example.com");
    const reopen = await plain.json("GET", "/outboard/api/entries?id=pages/pricing");
    expect((await plain.json("PUT", "/outboard/api/entries?id=pages/pricing", { version: reopen.body.version, doc: { ...reopen.body.doc, seoTitle: "Pricing" } })).status).toBe(200);
  });
});

describe("PUT /outboard/api/assets", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  it("replaces the picture under a new name, points the record at it, and keeps the id and alt", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=asset.home.hero");
    // The home page's hero and a post's picture.
    expect(open.body.doc).toMatchObject({ kind: "asset", uses: 2 });
    const res = await cobie.json("PUT", "/outboard/api/assets?id=asset.home.hero", { version: open.body.version, type: "image/png", data: PNG, width: 1, height: 1 });
    expect(res.status).toBe(200);
    const commit = store.commits[store.commits.length - 1]!;
    expect(commit.message).toBe("Replace asset.home.hero");
    const record = JSON.parse(decode(await store.read("main", "outboard/content/assets/assets.json"))).assets[0];
    expect(record.file).toMatch(/^uploads\/home-hero-[0-9a-f]{8}\.png$/);
    expect(record).toMatchObject({ id: "asset.home.hero", width: 1, height: 1, alt: "A team reviewing a draft together at a long table" });
    expect(record.src).toBeUndefined();
    expect((await store.read("main", `outboard/content/assets/${record.file}`))?.length).toBeGreaterThan(0);
  });

  it("refuses a file that isn't the picture it says, and a stale version", async () => {
    const { outboard } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=asset.home.hero");
    expect((await cobie.json("PUT", "/outboard/api/assets?id=asset.home.hero", { version: open.body.version, type: "image/jpeg", data: PNG })).status).toBe(415);
    expect((await cobie.json("PUT", "/outboard/api/assets?id=asset.home.hero", { version: "0000000000000000", type: "image/png", data: PNG })).status).toBe(409);
  });

  async function setupAndPost() {
    const { outboard } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    return cobie.json("POST", "/outboard/api/assets", { type: "image/png", data: PNG, hint: "home.hero" });
  }

  it("adds an uploaded picture as a new asset, named from its hint and kept unique", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const first = await cobie.json("POST", "/outboard/api/assets", { type: "image/png", data: PNG, width: 1, height: 1, alt: "Pricing", hint: "pricing-share" });
    expect(first.status).toBe(201);
    expect(first.body.id).toBe("asset.pricing-share");
    expect(store.commits[store.commits.length - 1]!.message).toBe("Add asset.pricing-share");
    // A hint naming an asset already there gets a number.
    expect((await setupAndPost()).body.id).toBe("asset.home.hero-2");
    const assets = JSON.parse(decode(await store.read("main", "outboard/content/assets/assets.json"))).assets;
    const added = assets.find((a: { id: string }) => a.id === "asset.pricing-share");
    expect(added).toMatchObject({ alt: "Pricing", width: 1, height: 1 });
    expect(added.file).toMatch(/^uploads\/pricing-share-[0-9a-f]{8}\.png$/);
    expect((await store.read("main", `outboard/content/assets/${added.file}`))?.length).toBeGreaterThan(0);
    expect((await cobie.json("POST", "/outboard/api/assets", { type: "image/jpeg", data: PNG })).status).toBe(415);
  });
});

describe("content on a hosted store", () => {
  /** Every corpus file under a directory, by repo path under `outboard/`: what the repository holds. */
  function corpusFiles(root: string, dir = ""): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of readdirSync(join(root, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      if (statSync(join(root, rel)).isDirectory()) Object.assign(out, corpusFiles(root, rel));
      else out[`outboard/content/${rel}`] = readFileSync(join(root, rel), "utf8");
    }
    return out;
  }

  // The deployment's files are the published corpus; the repository moves on
  // without it, and each person works in their own release.
  function hosted() {
    const repo = mkdtempSync(join(tmpdir(), "outboard-hosted-"));
    cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
    const store = seededStore();
    for (const [path, text] of Object.entries(corpusFiles(PLAIN))) store.put("main", path, text);
    const site = { ...store, switchTo: undefined, dirty: undefined } as typeof store;
    const { outboard } = testOutboard({ store: site, repoRoot: repo, corpus: "outboard/content", siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
    return { outboard, store, repo };
  }
  const HARBOR = "outboard/content/collections/customers/harbor.json";
  const quoteOf = (body: { doc: { fields: { path: string; value: string }[] } }) => body.doc.fields.find((f) => f.path === "quote")!.value;

  it("lists what the release changed in the corpus since a build, for every viewer to show in place", async () => {
    const { outboard, store } = hosted();
    const cobie = await signIn(outboard, "cobie@example.com");
    const created = await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    cobie.cookie += `; ${created.res.headers.get("set-cookie")!.split(";")[0]}`;
    // The page was built from main; nothing has changed since.
    const none = await cobie.json("GET", "/outboard/api/live?from=main");
    expect(none.body).toMatchObject({ entries: [], code: false });
    // Claude changes a quote and a claim's value, and a component.
    const enc = new TextEncoder();
    const quote = decode(await store.read("outboard/spring", HARBOR)).replace("We cut our review cycle in half.", "Reviews take half the time.");
    const claims = decode(await store.read("outboard/spring", "outboard/content/claims/claims.json")).replace('"value": "$12"', '"value": "$14"');
    await store.commit("outboard/spring", [{ path: HARBOR, content: enc.encode(quote) }, { path: "outboard/content/claims/claims.json", content: enc.encode(claims) }], "Harbor quote, Team price (#1)", { name: "Claude", email: "claude@outboard.local" });
    const live = await cobie.json("GET", "/outboard/api/live?from=main");
    expect(live.status).toBe(200);
    const ids = live.body.entries.map((e: { id: string }) => e.id).sort();
    expect(ids).toEqual(["claim.price-team", "customers/harbor"]);
    const harbor = live.body.entries.find((e: { id: string }) => e.id === "customers/harbor");
    expect(quoteOf({ doc: harbor.before })).toBe("We cut our review cycle in half.");
    expect(quoteOf({ doc: harbor.after })).toBe("Reviews take half the time.");
    expect(live.body.entries.find((e: { id: string }) => e.id === "claim.price-team")).toMatchObject({ before: { value: "$12" }, after: { value: "$14" } });
    expect(live.body.code).toBe(false);
    // The next poll with nothing new is a 304.
    const again = await cobie.call("GET", "/outboard/api/live?from=main", undefined, { "if-none-match": live.res.headers.get("etag")! });
    expect(again.status).toBe(304);
    // A change outside the corpus is the build's alone.
    await store.commit("outboard/spring", [{ path: "src/components/Hero.astro", content: enc.encode("<h1>Hi</h1>") }], "Hero (#2)", { name: "Claude", email: "claude@outboard.local" });
    expect((await cobie.json("GET", "/outboard/api/live?from=main")).body.code).toBe(true);
    expect((await cobie.json("GET", "/outboard/api/live?from=..%2Fx")).status).toBe(400);
  });

  it("lists a field taken out, and says when only the build can show a change", async () => {
    const { outboard, store } = hosted();
    const cobie = await signIn(outboard, "cobie@example.com");
    const created = await cobie.json("POST", "/outboard/api/releases", { name: "Summer" });
    cobie.cookie += `; ${created.res.headers.get("set-cookie")!.split(";")[0]}`;
    const claude = { name: "Claude", email: "claude@outboard.local" };
    const harbor = JSON.parse(decode(await store.read("outboard/summer", HARBOR)));
    // The industry line is taken out: its words go from the document.
    const { industry: _, ...rest } = harbor;
    await store.commit("outboard/summer", [{ path: HARBOR, content: new TextEncoder().encode(JSON.stringify(rest, null, 2)) }], "No industry (#1)", claude);
    const gone = (await cobie.json("GET", "/outboard/api/live?from=main")).body.entries.find((e: { id: string }) => e.id === "customers/harbor");
    expect(gone.before.fields.some((f: { path: string }) => f.path === "industry")).toBe(true);
    expect(gone.after.fields.some((f: { path: string }) => f.path === "industry")).toBe(false);
    expect(gone.build).toBeUndefined();
    // A change the document doesn't hold (here a list of numbers; on a page, a block's attribute): the build shows it.
    await store.commit("outboard/summer", [{ path: HARBOR, content: new TextEncoder().encode(JSON.stringify({ ...harbor, scores: [4, 5] }, null, 2)) }], "Industry back, scores (#2)", claude);
    const since = (await cobie.json("GET", "/outboard/api/live?from=main")).body.entries.find((e: { id: string }) => e.id === "customers/harbor");
    expect(since).toMatchObject({ build: true });
  });

  it("reads and writes the person's release through the store, never the deployment's copy", async () => {
    const { outboard, store, repo } = hosted();
    const cobie = await signIn(outboard, "cobie@example.com");
    const created = await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    cobie.cookie += `; ${created.res.headers.get("set-cookie")!.split(";")[0]}`;
    // The agent has already changed the quote on the release's branch.
    const onRelease = decode(await store.read("outboard/spring", HARBOR)).replace("We cut our review cycle in half.", "Reviews take half the time.");
    await store.commit("outboard/spring", [{ path: HARBOR, content: new TextEncoder().encode(onRelease) }], "Harbor quote (#1)", { name: "Claude", email: "claude@outboard.local" });

    const open = await cobie.json("GET", "/outboard/api/entries?id=customers/harbor");
    expect(quoteOf(open.body)).toBe("Reviews take half the time.");
    // Search and the navigator read the release too.
    expect((await cobie.json("GET", "/outboard/api/search?q=half the time")).body.hits.some((h: { id: string }) => h.id === "customers/harbor")).toBe(true);

    // Edit mode's one-field write starts from the release's file and lands on its branch.
    const patched = await cobie.json("PATCH", "/outboard/api/fields", { entry: "customers/harbor", path: "quote", value: "Reviews take half the time now." });
    expect(patched.status).toBe(200);
    expect(JSON.parse(decode(await store.read("outboard/spring", HARBOR))).quote).toBe("Reviews take half the time now.");
    expect(JSON.parse(decode(await store.read("main", HARBOR))).quote).toBe("We cut our review cycle in half.");
    expect(JSON.parse(readFileSync(join(repo, "outboard/content/collections/customers/harbor.json"), "utf8")).quote).toBe("We cut our review cycle in half.");

    // A save from a version that predates the write is refused.
    const fields = open.body.doc.fields.map((f: { path: string; value: string }) => (f.path === "quote" ? { ...f, value: "Stale" } : f));
    expect((await cobie.json("PUT", "/outboard/api/entries?id=customers/harbor", { version: open.body.version, doc: { kind: "json", fields } })).status).toBe(409);
    const fresh = await cobie.json("GET", "/outboard/api/entries?id=customers/harbor");
    expect(quoteOf(fresh.body)).toBe("Reviews take half the time now.");
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=customers/harbor", { version: fresh.body.version, doc: { kind: "json", fields: fresh.body.doc.fields.map((f: { path: string; value: string }) => (f.path === "quote" ? { ...f, value: "Half the review time." } : f)) } });
    expect(saved.status).toBe(200);
    expect(quoteOf(saved.body)).toBe("Half the review time.");
  });

  it("reads main through the store for general feedback, and leaves Outboard's own files out of the corpus", async () => {
    const { outboard, store } = hosted();
    const ana = await signIn(outboard, "ana@example.com");
    const published = decode(await store.read("main", HARBOR)).replace("We cut our review cycle in half.", "Published since the deploy.");
    await store.commit("main", [{ path: HARBOR, content: new TextEncoder().encode(published) }], "Harbor quote", { name: "Cobie Moss", email: "cobie@example.com" });
    // A thread file is JSON under outboard/: not content.
    await ana.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "Footer" });
    expect(quoteOf((await ana.json("GET", "/outboard/api/entries?id=customers/harbor")).body)).toBe("Published since the deploy.");
    const index = await ana.json("GET", "/outboard/api/index");
    expect(index.body.corpus.collections.map((c: { name: string }) => c.name)).not.toContain("outboard");
    expect(index.body.corpus.items.some((i: { id: string }) => i.id.includes("threads"))).toBe(false);
  });
});

/** The plain corpus, its pricing group given a second plan to move. */
function setupTwoPlans() {
  const repo = mkdtempSync(join(tmpdir(), "outboard-entries-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  const file = join(repo, "outboard/content/pages/pricing/content.json");
  const pricing = JSON.parse(readFileSync(file, "utf8"));
  pricing.blocks[0].blocks[0].items.push({ id: "b.plan-solo", type: "item", title: "Solo", blocks: [] });
  writeFileSync(file, `${JSON.stringify(pricing, null, 2)}\n`);
  const store = seededStore();
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
  return { outboard, store };
}

describe("/outboard/api/moves", () => {
  it("lists a page's lists of blocks and which are groups", async () => {
    const { outboard } = setupTwoPlans();
    const cobie = await signIn(outboard, "cobie@example.com");
    const res = await cobie.json("GET", "/outboard/api/moves?entry=pages/pricing");
    expect(res.status).toBe(200);
    expect(res.body.lists["b.plans-group"]).toEqual(["b.plan-team", "b.plan-solo"]);
    expect(res.body.lists[""]).toEqual(["b.plans"]);
    expect(res.body.groups).toEqual(["b.plans-group"]);
  });

  it("moves a block after a sibling by id, one commit as the person, and refuses an order it can't place", async () => {
    const { outboard, store } = setupTwoPlans();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ok = await cobie.json("PATCH", "/outboard/api/moves", { entry: "pages/pricing", id: "b.plan-solo", after: null });
    expect(ok.status).toBe(200);
    expect(ok.body.order).toEqual(["b.plan-solo", "b.plan-team"]);
    expect(store.commits[store.commits.length - 1]!.message).toBe("Move pages/pricing · b.plan-solo to place 1");
    const saved = JSON.parse(decode(await store.read("main", "outboard/content/pages/pricing/content.json")));
    expect(saved.blocks[0].blocks[0].items.map((i: { id: string }) => i.id)).toEqual(["b.plan-solo", "b.plan-team"]);
    expect((await cobie.json("PATCH", "/outboard/api/moves", { entry: "pages/pricing", id: "b.plan-solo", after: "b.gone" })).status).toBe(409);
    expect((await cobie.json("PATCH", "/outboard/api/moves", { entry: "pages/pricing", id: "b.nope", after: null })).status).toBe(409);
    expect((await cobie.json("PATCH", "/outboard/api/moves", { entry: "pages/pricing", id: "b.plan-solo" })).status).toBe(400);
  });

  it("is an edit: a role that only comments can't move", async () => {
    const { outboard } = setupTwoPlans();
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("PATCH", "/outboard/api/moves", { entry: "pages/pricing", id: "b.plan-solo", after: null })).status).toBe(403);
  });
});
