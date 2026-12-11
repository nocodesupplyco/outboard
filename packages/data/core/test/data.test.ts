import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { type MarkdownEntry, claimTokens, corpusRoot, findCorpusRoot, openData, parseMarkdownEntry, resolveClaimTokens, snapshotFiles } from "../src/index.js";
import { FIELD_ATTRIBUTE, field, parseField } from "../src/annotate.js";

const PLAIN = fileURLToPath(new URL("../../../../fixtures/corpus-plain", import.meta.url));
const FULL = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));

const temps: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "outboard-data-"));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe("openData over a corpus with no registry layer", () => {
  const data = openData({ root: PLAIN });

  it("reads clean", () => {
    expect(data.problems).toEqual([]);
    expect(data.root).toBe(PLAIN);
  });

  it("lists pages first, then collections by name", () => {
    expect(data.collections()).toEqual(["pages", "customers", "posts"]);
    expect(data.collection("posts")).toMatchObject({ name: "posts", label: "Posts" });
    expect(data.collection("customers")).toMatchObject({ label: "customers", fields: undefined });
    expect(data.collection("nope")).toBeNull();
  });

  it("makes every page an entry in the pages collection", () => {
    expect(data.entries("pages").map((e) => e.id)).toEqual(["pages/home", "pages/pricing"]);
    const pricing = data.entry("pages/pricing");
    expect(pricing?.kind).toBe("page");
    if (pricing?.kind !== "page") throw new Error("expected a page");
    expect(pricing.data.meta.title).toBe("Pricing");
    expect(pricing.file).toBe("pages/pricing/content.json");
  });

  it("reads Markdown entries as frontmatter + raw body", () => {
    const post = data.entry("posts/review-in-place") as MarkdownEntry;
    expect(post.kind).toBe("markdown");
    expect(post.slug).toBe("review-in-place");
    expect(post.data["title"]).toBe("Review in place");
    expect(post.data["date"]).toBe("2026-09-12");
    expect(post.body.startsWith("\nFeedback lands")).toBe(true);
    expect(post.body).toContain("@claim.review-faster");
  });

  it("reads JSON entries as fields", () => {
    expect(data.entries("customers").map((e) => e.id)).toEqual(["customers/harbor", "customers/northwind"]);
    expect(data.entry("customers/northwind")?.data).toMatchObject({ name: "Northwind", proof: { claimRef: "claim.teams-4k" } });
  });

  it("gives claims, and what a citation shows: the value, else the statement", () => {
    expect(data.claim("claim.price-team")?.kind).toBe("pricing");
    expect(data.claimValue("claim.price-team")).toBe("$12");
    expect(data.claimValue("claim.review-faster")).toBe("Teams on Fieldnote finish reviews in half the time");
    expect(data.claimValue("claim.nope")).toBeNull();
  });

  it("gives assets with usage notes and the URL they are served at", () => {
    expect(data.asset("asset.home.hero")?.usage).toMatch(/never crop/);
    expect(data.assetUrl("asset.home.hero")).toBe("https://images.example.com/fieldnote/hero.jpg");
    expect(data.assetUrl("asset.nope")).toBeNull();
  });

  it("gives globals without their $schema", () => {
    expect(data.globals()).toEqual(["footer"]);
    const footer = data.global<{ copyright: string; links: unknown[] }>("footer");
    expect(footer?.copyright).toBe("© Fieldnote, Inc.");
    expect(footer).not.toHaveProperty("$schema");
    expect(data.global("nope")).toBeNull();
  });

  it("answers routes by path, however it is written", () => {
    expect(data.routes()).toHaveLength(4);
    expect(data.routeFor("/pricing")?.entries).toEqual(["pages/pricing", "globals/footer"]);
    expect(data.routeFor("/pricing/?ref=x#plans")?.path).toBe("/pricing");
    expect(data.routeFor("/missing")).toBeNull();
    expect(data.entriesFor("/").map((e) => e.id)).toEqual(["pages/home", "customers/harbor", "customers/northwind", "globals/footer"]);
  });

  it("turns runs, strings, and cited values into text with claims resolved", () => {
    expect(data.text([{ t: "Used by " }, { t: "", claimRef: "claim.teams-4k" }, { t: " teams." }])).toBe("Used by 4,000+ teams.");
    expect(data.text([{ t: "Used by " }, { t: "four thousand", claimRef: "claim.teams-4k" }])).toBe("Used by four thousand");
    expect(data.text("Only @claim.price-team.")).toBe("Only $12.");
    expect(data.text({ claimRef: "claim.price-team" })).toBe("$12");
    expect(data.text(undefined)).toBe("");
    expect(data.text(49)).toBe("49");
  });
});

describe("openData over the registry fixture", () => {
  const data = openData({ root: FULL });
  it("reads its pages, its footer global, and exposes its navigations as globals", () => {
    expect(data.entries("pages").length).toBeGreaterThanOrEqual(10);
    expect(data.collections()).toEqual(["pages"]);
    expect(data.globals()).toEqual(["footer", "nav.blog", "nav.main"]);
    expect(data.globalRecord("footer")?.id).toBe("globals/footer");
    expect(data.global("nav.main")?.["entries"]).toBeInstanceOf(Array);
    expect(data.globalRecord("nav.main")?.id).toBe("globals/nav.main");
    expect(data.routes()).toEqual([]);
    expect(data.assetUrl("asset.home.hero")).toMatch(/^\/_outboard\/assets\//);
  });
});

describe("the claim token", () => {
  it("finds citations, but not in addresses or behind a backslash", () => {
    expect(claimTokens("a @claim.x-1 b @claim.y.z. c")).toEqual(["claim.x-1", "claim.y.z"]);
    expect(claimTokens("ops@claim.io and \\@claim.lit")).toEqual([]);
  });
  it("resolves known claims, keeps unknown ones visible, and unescapes", () => {
    const lookup = (id: string) => (id === "claim.a" ? 7 : null);
    expect(resolveClaimTokens("x @claim.a y @claim.b z \\@claim.a", lookup)).toBe("x 7 y @claim.b z @claim.a");
  });
});

describe("Markdown entries", () => {
  it("parse with no frontmatter", () => {
    expect(parseMarkdownEntry("# Hi\n")).toEqual({ data: {}, body: "# Hi\n" });
  });
  it("parse empty frontmatter", () => {
    expect(parseMarkdownEntry("---\n---\nBody")).toEqual({ data: {}, body: "Body" });
  });
  it("refuse frontmatter that is not YAML, or not a mapping", () => {
    expect(() => parseMarkdownEntry("---\ntitle: [unclosed\n---\n")).toThrow(/frontmatter|Flow|flow|unclosed|Missing/i);
    expect(() => parseMarkdownEntry("---\n- a\n- b\n---\n")).toThrow(/mapping/);
  });
});

describe("reading problems instead of throwing", () => {
  it("reports bad frontmatter, duplicate ids, reserved and malformed names", () => {
    const root = temp();
    cpSync(PLAIN, root, { recursive: true });
    writeFileSync(join(root, "collections/posts/broken.md"), "---\ntitle: [oops\n---\n");
    writeFileSync(join(root, "collections/posts/one-plan.json"), "{}");
    mkdirSync(join(root, "collections/pages"));
    mkdirSync(join(root, "collections/Bad_Name"));
    writeFileSync(join(root, "collections/customers/notes.txt"), "x");
    writeFileSync(join(root, "globals/Footer2.json"), '{"$schema":"corpus/global/v0.1"}');
    const data = openData({ root });
    const rules = data.problems.map((p) => `${p.rule} ${p.file}`).sort();
    expect(rules).toEqual([
      "collections/duplicate-id collections/posts/one-plan.md",
      "collections/file-kind collections/customers/notes.txt",
      "collections/frontmatter collections/posts/broken.md",
      "collections/name collections/Bad_Name",
      "collections/name collections/pages",
      "globals/name globals/Footer2.json",
    ]);
    // What could be read still is.
    expect(data.entries("posts").map((e) => e.slug)).toEqual(["one-plan", "review-in-place"]);
  });
});

describe("finding the corpus", () => {
  it("walks up to the nearest outboard/content/corpus.config.json, else takes the env, else the fallback", () => {
    const repo = temp();
    mkdirSync(join(repo, "outboard/content"), { recursive: true });
    writeFileSync(join(repo, "outboard/content/corpus.config.json"), "{}");
    mkdirSync(join(repo, "site/src"), { recursive: true });
    expect(findCorpusRoot(join(repo, "site/src"))).toBe(join(repo, "outboard/content"));
    const before = process.env["OUTBOARD_CORPUS_ROOT"];
    process.env["OUTBOARD_CORPUS_ROOT"] = PLAIN;
    try {
      expect(corpusRoot()).toBe(PLAIN);
      expect(corpusRoot({ root: FULL })).toBe(FULL);
      expect(openData().root).toBe(PLAIN);
    } finally {
      if (before === undefined) delete process.env["OUTBOARD_CORPUS_ROOT"];
      else process.env["OUTBOARD_CORPUS_ROOT"] = before;
    }
  });
});

describe("the field annotation", () => {
  it("names the entry and the path Outboard maps an element to", () => {
    expect(field("pages/pricing", "b.plans.items.0.title")).toEqual({ "data-outboard-field": "pages/pricing#b.plans.items.0.title" });
    expect(FIELD_ATTRIBUTE).toBe("data-outboard-field");
    expect(parseField("posts/hello#summary")).toEqual({ entryId: "posts/hello", path: "summary" });
    expect(parseField("posts/hello")).toBeNull();
    expect(parseField("#x")).toBeNull();
  });
});

describe("openData over a snapshot of files", () => {
  /** Every file under a directory, by path relative to it: what a branch read through git gives. */
  function snapshot(root: string, dir = ""): Map<string, string> {
    const out = new Map<string, string>();
    for (const name of readdirSync(join(root, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      if (statSync(join(root, rel)).isDirectory()) for (const [k, v] of snapshot(root, rel)) out.set(k, v);
      else if (/\.(json|md)$/.test(name)) out.set(rel, readFileSync(join(root, rel), "utf8"));
    }
    return out;
  }
  const view = (d: ReturnType<typeof openData>) => ({
    problems: d.problems,
    collections: d.collections().map((c) => [c, d.entries(c).map((e) => [e.id, e.file, e.source, e.data])]),
    claims: d.claims(),
    globals: d.globals().map((g) => d.globalRecord(g)),
    routes: d.routes(),
  });

  it("reads exactly what the disk holds, for both fixtures", () => {
    for (const root of [PLAIN, FULL]) expect(view(openData({ root: "outboard/content", files: snapshotFiles(snapshot(root)) }))).toEqual(view(openData({ root })));
  });

  it("sees an edit the snapshot carries and the disk doesn't", () => {
    const files = snapshot(PLAIN);
    const [path, text] = [...files].find(([p]) => p.startsWith("globals/"))!;
    files.set(path, text.replace(/\}\s*$/, ', "note": "on the branch"}\n'));
    const d = openData({ root: "outboard/content", files: snapshotFiles(files) });
    const name = path.slice("globals/".length, -".json".length);
    expect(d.global(name)?.note).toBe("on the branch");
    expect(openData({ root: PLAIN }).global(name)?.note).toBeUndefined();
  });
});
