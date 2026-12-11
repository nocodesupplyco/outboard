import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { outboardLiveLoader } from "../src/astro.js";
import { openData } from "../src/data.js";
import { snapshotFiles } from "../src/read.js";
import { scopedCorpus, withCorpus } from "../src/scope.js";

const PLAIN = fileURLToPath(new URL("../../../../fixtures/corpus-plain", import.meta.url));

/** The fixture as an in-memory corpus, as a host reads a draft. */
function snapshot(edit: (files: Map<string, string>) => void = () => {}) {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(json|md)$/.test(name)) files.set(relative(PLAIN, p).split("\\").join("/"), readFileSync(p, "utf8"));
    }
  };
  walk(PLAIN);
  edit(files);
  return snapshotFiles(files);
}

const retitle = (files: Map<string, string>) => {
  const page = [...files.keys()].find((k) => k.startsWith("pages/") && k.endsWith(".json"))!;
  const doc = JSON.parse(files.get(page)!);
  doc.meta.title = "Retitled on the draft";
  files.set(page, JSON.stringify(doc));
};

describe("a request's corpus", () => {
  it("openData reads the scoped files inside withCorpus, the disk outside", () => {
    const files = snapshot(retitle);
    const titles = (d: ReturnType<typeof openData>) => d.entries("pages").map((e) => (e.kind === "page" ? e.data.meta.title : ""));
    expect(titles(openData({ root: PLAIN }))).not.toContain("Retitled on the draft");
    withCorpus(files, () => {
      expect(scopedCorpus()).toBe(files);
      expect(titles(openData({ root: PLAIN }))).toContain("Retitled on the draft");
      // Read once per request, however many lookups.
      expect(openData({ root: PLAIN })).toBe(openData({ root: PLAIN }));
    });
    expect(scopedCorpus()).toBeUndefined();
  });

  it("keeps each request's corpus its own across awaits", async () => {
    const a = snapshot();
    const b = snapshot(retitle);
    const seen = await Promise.all([a, b].map((files) => withCorpus(files, async () => {
      await new Promise((r) => setTimeout(r, 5));
      return scopedCorpus();
    })));
    expect(seen).toEqual([a, b]);
  });
});

describe("outboardLiveLoader", () => {
  it("loads pages and Markdown entries as the content loader stores them, claims resolved", async () => {
    const pages = outboardLiveLoader({ collection: "pages", root: PLAIN });
    const all = await pages.loadCollection({ collection: "pages" });
    expect("entries" in all && all.entries.length).toBeGreaterThan(0);
    const first = "entries" in all ? all.entries[0]! : null;
    const one = await pages.loadEntry({ collection: "pages", filter: { id: first!.id } });
    expect(one && "data" in one ? one.data : null).toEqual(first!.data);
    expect(await pages.loadEntry({ collection: "pages", filter: { id: "no-such-page" } })).toBeUndefined();

    const posts = outboardLiveLoader({ collection: "posts", root: PLAIN });
    const list = await posts.loadCollection({ collection: "posts" });
    const post = "entries" in list ? list.entries.find((e) => e.id === "review-in-place") : null;
    expect(post?.data["summary"]).toContain("finish reviews in half the time");
    expect(String(post?.data["body"])).toContain("finish reviews in half the time");
    expect(String(post?.data["body"])).not.toContain("@claim");
  });

  it("reads the request's corpus inside withCorpus", async () => {
    const pages = outboardLiveLoader({ collection: "pages", root: PLAIN });
    const titles = async () => {
      const all = await pages.loadCollection({ collection: "pages" });
      return "entries" in all ? all.entries.map((e) => (e.data as { meta: { title: string } }).meta.title) : [];
    };
    expect(await titles()).not.toContain("Retitled on the draft");
    expect(await withCorpus(snapshot(retitle), titles)).toContain("Retitled on the draft");
  });
});
