import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { type Finding, loadCorpus, validateCorpus } from "../src/index.js";

// The registry layer is optional. A corpus with no components/
// registry.json, manifests, surfaces, segments, or archetypes validates
// clean; collections, globals, and the routes manifest are checked.
const PLAIN = fileURLToPath(new URL("../../../../fixtures/corpus-plain", import.meta.url));
const FULL = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));
const NOW = new Date("2026-10-04T00:00:00.000Z");

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), "outboard-plain-"));
  temps.push(dir);
  cpSync(PLAIN, dir, { recursive: true });
  return dir;
}
const run = (root: string): Finding[] => validateCorpus(loadCorpus(root), { now: NOW });
const rules = (findings: Finding[]) => findings.map((f) => f.rule);
const edit = (root: string, rel: string, fn: (text: string) => string) => writeFileSync(join(root, rel), fn(readFileSync(join(root, rel), "utf8")));

describe("a corpus without the registry layer", () => {
  it("validates with no findings at all", () => {
    const corpus = loadCorpus(PLAIN);
    expect(corpus.registryLayer).toBe(false);
    expect(corpus.config?.surfaces).toEqual([]);
    expect(validateCorpus(corpus, { now: NOW })).toEqual([]);
  });

  it("lets an embed name the site's own component", () => {
    const root = copy();
    edit(root, "pages/home/content.json", (t) => t.replace('"blocks": [\n    {', '"blocks": [\n    { "id": "b.signup-form", "type": "embed", "component": "site.signup-form" },\n    {'));
    expect(run(root)).toEqual([]);
  });

  it("still holds a surface the config names to existing", () => {
    const root = copy();
    edit(root, "corpus.config.json", (t) => t.replace('"sourceLocale"', '"surfaces": ["surface.web"],\n  "sourceLocale"'));
    expect(rules(run(root))).toEqual(["config/surfaces-exist"]);
  });

});

describe("collections, globals, and routes", () => {
  it("routes reference existing entries and list a path once", () => {
    const root = copy();
    edit(root, "routes.json", (t) => t.replace('"pages/pricing", "globals/footer"', '"pages/pricing", "posts/missing", "globals/header"').replace('{ "path": "/blog/one-plan"', '{ "path": "/pricing/", "entries": [] },\n    { "path": "/blog/one-plan"'));
    const found = run(root);
    expect(found.filter((f) => f.rule === "routes/entry-exists").map((f) => f.message)).toEqual([
      "/pricing shows posts/missing, which is not an entry or a global in the corpus",
      "/pricing shows globals/header, which is not an entry or a global in the corpus",
    ]);
    expect(rules(found)).toContain("routes/duplicate-path");
  });

  it("a route may name a navigation as a global", () => {
    const root = copy();
    mkdirSync(join(root, "nav"));
    writeFileSync(join(root, "nav/main.json"), JSON.stringify({ $schema: "corpus/nav/v0.1", id: "nav.main", title: "Main", entries: ["home", "pricing"] }));
    edit(root, "routes.json", (t) => t.replace('"pages/pricing", "globals/footer"', '"pages/pricing", "globals/nav.main"'));
    expect(run(root)).toEqual([]);
  });

  it("claims cited in Markdown, frontmatter, JSON entries, and globals resolve and are unexpired", () => {
    const root = copy();
    edit(root, "collections/posts/one-plan.md", (t) => t.replace("@claim.price-team", "@claim.price-solo"));
    edit(root, "collections/posts/review-in-place.md", (t) => t.replace("summary: Why", "summary: Over @claim.nope, why"));
    edit(root, "collections/customers/northwind.json", (t) => t.replace("claim.teams-4k", "claim.teams-9k"));
    edit(root, "globals/footer.json", (t) => t.replace("@claim.teams-4k", "@claim.teams-5k"));
    edit(root, "claims/claims.json", (t) => t.replace('"expires": "2099-09-01"', '"expires": "2026-09-30"'));
    const found = run(root).filter((f) => f.rule.startsWith("claims/"));
    expect(found.map((f) => `${f.rule} ${f.file} ${f.path ?? ""}`).sort()).toEqual([
      "claims/expired-ref pages/home/content.json b.hero-copy",
      "claims/unknown-ref collections/customers/northwind.json proof",
      "claims/unknown-ref collections/posts/one-plan.md body",
      "claims/unknown-ref collections/posts/review-in-place.md summary",
      "claims/unknown-ref globals/footer.json tagline",
    ]);
  });

  it("frontmatter that does not parse is an error", () => {
    const root = copy();
    writeFileSync(join(root, "collections/posts/broken.md"), "---\ntitle: [oops\n---\nBody\n");
    expect(rules(run(root))).toEqual(["collections/frontmatter"]);
  });

  it("declared fields are required and typed; undeclared collections are free-form", () => {
    const root = copy();
    edit(root, "collections/posts/one-plan.md", (t) => t.replace("title: One plan, priced per seat\n", "cover: asset.nope\n"));
    edit(root, "collections/posts/review-in-place.md", (t) => t.replace("date: 2026-09-12", "date: soon"));
    const found = run(root);
    expect(found.map((f) => `${f.rule} ${f.path}`).sort()).toEqual([
      "collections/field-required title",
      "collections/field-type cover",
      "collections/field-type date",
    ]);
  });

  it("a list checks each item; options and a referenced collection hold", () => {
    const root = copy();
    edit(root, "collections/posts/one-plan.md", (t) => t.replace("tags: [pricing]", "tags: [pricing, gossip]"));
    edit(root, "collections/posts/review-in-place.md", (t) => t.replace("  - posts/one-plan", "  - customers/harbor"));
    const found = run(root).filter((f) => f.rule === "collections/field-type");
    expect(found.map((f) => `${f.path} ${f.message}`)).toEqual([
      'tags tags item 2 is "gossip", which is not one of "pricing", "product", "review"',
      "related related item 1 names customers/harbor, which is not in posts",
    ]);
  });

  it("file naming: reserved and malformed names, duplicate ids, stray files", () => {
    const root = copy();
    mkdirSync(join(root, "collections/globals"));
    writeFileSync(join(root, "collections/customers/harbor.md"), "# Harbor\n");
    writeFileSync(join(root, "collections/customers/Acme.json"), "{}");
    writeFileSync(join(root, "collections/customers/README"), "x");
    writeFileSync(join(root, "globals/site.name.json"), '{"$schema":"corpus/global/v0.1"}');
    const found = run(root);
    expect(found.map((f) => `${f.severity} ${f.rule}`).sort()).toEqual([
      "error collections/duplicate-id",
      "error collections/entry-name",
      "error collections/name",
      "error globals/name",
      "warning collections/file-kind",
    ]);
  });
});
