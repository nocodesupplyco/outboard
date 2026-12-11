// A site's own Markdown as collections: outboard.json names the
// folders, the content editor opens each file as an entry with typed
// fields, and a save lands in the same file — on a site with no corpus.

import { describe, expect, it } from "vitest";
import { parseCollections } from "../src/server/collections.js";
import { memoryStore } from "../src/server/store.js";
import type { EntryField } from "../src/server/types.js";
import { CONFIG, USERS, signIn, testOutboard } from "./helpers.js";

const HELLO = `---
# written by hand
title: "Hello, world"
pubDate: 2026-11-02
tags: [news, launch]
draft: false
author: ana
---

import Chart from "../../components/Chart.astro";

The first post.

<Chart client:load />
`;
const SECOND = `---
title: Second post
pubDate: 2026-11-09
tags:
  - news
---
More words about launch day.
`;
const BROKEN = "---\ntitle: [oops\n---\nBody\n";

const COLLECTIONS = {
  blog: {
    path: "src/content/blog",
    route: "/blog/:slug",
    fields: {
      title: { type: "string", required: true },
      pubDate: { type: "date", label: "Published" },
      draft: "boolean",
      status: { type: "string", options: ["idea", "ready"] },
      author: { type: "entry", collection: "authors" },
      related: { type: "list", of: "entry", collection: "blog" },
    },
  },
  authors: "src/content/authors",
};

function setup(files: Record<string, string> = {}) {
  const store = memoryStore({
    files: {
      "outboard/users.json": JSON.stringify(USERS),
      "outboard/outboard.json": JSON.stringify({ ...CONFIG, collections: COLLECTIONS }),
      "src/content/blog/hello.mdx": HELLO,
      "src/content/blog/second.md": SECOND,
      "src/content/blog/2025/old.md": "# An old one\n\nNo frontmatter at all.\n",
      "src/content/blog/notes.txt": "not an entry",
      "src/content/authors/ana.md": "---\nname: Ana Ruiz\n---\nWrites.\n",
      ...files,
    },
  });
  const { outboard } = testOutboard({ store, siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
  return { outboard, store };
}

const decode = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");

describe("parseCollections", () => {
  it("reads folders, shorthand and fields; warns about and drops what it can't use", () => {
    const warned: string[] = [];
    const out = parseCollections({ ...COLLECTIONS, Pages: "x", pages: "src/pages", up: "../secrets", bad: { path: "docs", route: "/docs", fields: { n: "nope", ok: { type: "list", of: "entry", collection: "blog" }, o: { type: "number", options: ["1"] } } } }, (m) => warned.push(m));
    expect(out.map((c) => c.name)).toEqual(["blog", "authors", "bad"]);
    expect(out[0]).toMatchObject({ path: "src/content/blog", label: "Blog", route: "/blog/:slug" });
    expect(out[0]!.fields!.draft).toEqual({ type: "boolean" });
    expect(out[2]!.fields).toEqual({ ok: { type: "list", of: "entry", collection: "blog" } });
    expect(out[2]!.route).toBeUndefined();
    expect(warned).toHaveLength(6);
  });
});

describe("a site's own Markdown in the content editor", () => {
  it("lists each folder's files as entries on a site without a corpus, with the page each is at", async () => {
    const { outboard } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const index = await cobie.json("GET", "/outboard/api/index");
    expect(index.body.corpus.collections).toEqual([
      { name: "blog", label: "Blog", count: 3 },
      { name: "authors", label: "Authors", count: 1 },
    ]);
    expect(index.body.corpus.items).toEqual([
      { kind: "entry", id: "blog/2025/old", title: "An old one", detail: "Blog · /blog/2025/old", path: "/blog/2025/old" },
      { kind: "entry", id: "blog/hello", title: "Hello, world", detail: "Blog · /blog/hello", path: "/blog/hello" },
      { kind: "entry", id: "blog/second", title: "Second post", detail: "Blog · /blog/second", path: "/blog/second" },
      { kind: "entry", id: "authors/ana", title: "Ana Ruiz", detail: "Authors" },
    ]);
    const hits = await cobie.json("GET", "/outboard/api/search?q=launch");
    expect(hits.body.hits.map((h: { id: string }) => h.id).sort()).toEqual(["blog/hello", "blog/second"]);
  });

  it("opens a file with its frontmatter typed: declared first, the rest guessed, references by slug, tags suggested", async () => {
    const { outboard } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=blog/second");
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({ id: "blog/second", itemKind: "entry", title: "Second post", file: "src/content/blog/second.md", path: "/blog/second" });
    expect(open.body.doc.body).toBe("More words about launch day.\n");
    expect(open.body.doc.fields.map((f: EntryField) => [f.path, f.kind, f.missing ?? false])).toEqual([
      ["title", "text", false],
      ["pubDate", "date", false],
      ["draft", "boolean", true],
      ["status", "choice", true],
      ["author", "entry", true],
      ["related", "list", true],
      ["tags", "list", false],
    ]);
    const by = (path: string) => open.body.doc.fields.find((f: EntryField) => f.path === path) as EntryField;
    expect(by("pubDate").label).toBe("Published");
    expect(by("author")).toMatchObject({ collection: "authors", refs: "slug" });
    expect(by("tags")).toMatchObject({ of: "text", items: ["news"], suggest: ["launch", "news"] });
  });

  it("saves fields into the file's own YAML, comments and the body left byte for byte", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=blog/hello");
    const fields = open.body.doc.fields.map((f: EntryField) =>
      f.path === "tags" ? { ...f, items: ["news", "launch", "team"] } : f.path === "draft" ? { ...f, value: "true" } : f.path === "related" ? { ...f, items: ["second"] } : f.path === "status" ? { ...f, value: "ready" } : f,
    );
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=blog/hello", { version: open.body.version, doc: { ...open.body.doc, fields } });
    expect(saved.status).toBe(200);
    const commit = store.commits[store.commits.length - 1]!;
    expect(commit.message).toBe("Edit blog/hello");
    expect(commit.author.name).toBe("Cobie Moss");
    expect(commit.paths).toEqual(["src/content/blog/hello.mdx"]);
    const text = decode(await store.read("main", "src/content/blog/hello.mdx"));
    expect(text).toBe(
      HELLO.replace("tags: [news, launch]", "tags: [news, launch, team]").replace("draft: false", "draft: true").replace("author: ana\n", "author: ana\nstatus: ready\nrelated:\n  - second\n"),
    );
    // A stale save is refused; one change names its field.
    expect((await cobie.json("PUT", "/outboard/api/entries?id=blog/hello", { version: open.body.version, doc: open.body.doc })).status).toBe(409);
    const again = await cobie.json("PUT", "/outboard/api/entries?id=blog/hello", { version: saved.body.version, doc: { ...saved.body.doc, fields: saved.body.doc.fields.map((f: EntryField) => (f.path === "title" ? { ...f, value: "Hello again" } : f)) } });
    expect(again.status).toBe(200);
    expect(store.commits[store.commits.length - 1]!.message).toBe("Edit blog/hello · title");
    expect(decode(await store.read("main", "src/content/blog/hello.mdx"))).toContain('title: "Hello again"\n');
  });

  it("saves the body, the frontmatter untouched; adds frontmatter to a file that had none", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=blog/second");
    await cobie.json("PUT", "/outboard/api/entries?id=blog/second", { version: open.body.version, doc: { ...open.body.doc, body: "New words.\n" } });
    expect(decode(await store.read("main", "src/content/blog/second.md"))).toBe(SECOND.replace("More words about launch day.\n", "New words.\n"));
    const old = await cobie.json("GET", "/outboard/api/entries?id=blog/2025/old");
    const fields = old.body.doc.fields.map((f: EntryField) => (f.path === "title" ? { ...f, value: "An old one" } : f));
    expect((await cobie.json("PUT", "/outboard/api/entries?id=blog/2025/old", { version: old.body.version, doc: { ...old.body.doc, fields } })).status).toBe(200);
    expect(decode(await store.read("main", "src/content/blog/2025/old.md"))).toBe("---\ntitle: An old one\n---\n# An old one\n\nNo frontmatter at all.\n");
  });

  it("refuses what doesn't fit, a commenter's save, and a file whose frontmatter can't be read", async () => {
    const { outboard } = setup({ "src/content/blog/broken.md": BROKEN });
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=blog/second");
    const bad = (path: string, value: string) => cobie.json("PUT", "/outboard/api/entries?id=blog/second", { version: open.body.version, doc: { ...open.body.doc, fields: open.body.doc.fields.map((f: EntryField) => (f.path === path ? { ...f, value } : f)) } });
    expect((await bad("status", "someday")).status).toBe(422);
    expect((await bad("pubDate", "tomorrow")).status).toBe(422);
    expect((await bad("title", "")).status).toBe(422);
    const broken = await cobie.json("GET", "/outboard/api/entries?id=blog/broken");
    expect(broken.body.readOnly).toMatch(/frontmatter/);
    expect((await cobie.json("PUT", "/outboard/api/entries?id=blog/broken", { version: broken.body.version, doc: broken.body.doc })).status).toBe(422);
    expect((await cobie.json("GET", "/outboard/api/entries?id=blog/nope")).status).toBe(404);
    const bo = await signIn(outboard, "bo@example.com");
    const read = await bo.json("GET", "/outboard/api/entries?id=blog/second");
    expect(read.body.readOnly).toMatch(/comment/);
    expect((await bo.json("PUT", "/outboard/api/entries?id=blog/second", { version: read.body.version, doc: read.body.doc })).status).toBe(403);
  });
});
