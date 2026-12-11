// Reading by content id: on a hosted site a draft's corpus reads
// only the files that draft changed, drafts share the text they have in
// common, and the inbox re-reads only the threads that changed.

import { describe, expect, it } from "vitest";
import { Corpus } from "../src/server/content.js";
import { memoryStore, type RepoStore } from "../src/server/store.js";
import { CONFIG, signIn, testOutboard, USERS } from "./helpers.js";

const author = { name: "Ana Ruiz", email: "ana@example.com" };
const CORPUS_CONFIG = JSON.stringify({ $schema: "corpus/config/v0.1", name: "Test", locale: "en-US" });

/** A hosted store (nothing checked out) that counts reads by path. */
function counted(files: Record<string, string>) {
  const memory = memoryStore({ files });
  const reads: string[] = [];
  const store = {
    ...memory,
    switchTo: undefined,
    dirty: undefined,
    read: (branch: string, path: string) => {
      reads.push(path);
      return memory.read(branch, path);
    },
  } as RepoStore;
  return { memory, store, reads };
}

function corpusFiles(n: number): Record<string, string> {
  const files: Record<string, string> = { "outboard/content/corpus.config.json": CORPUS_CONFIG };
  for (let i = 1; i <= n; i++) files[`outboard/content/blog/post-${i}.md`] = `---\ntitle: Post ${i}\n---\n\nWords for post ${i}.\n`;
  return files;
}

describe("a draft's corpus by content id", () => {
  it("reads only what a draft changed, and shares the rest with the live site", async () => {
    const { memory, store, reads } = counted(corpusFiles(40));
    const corpus = new Corpus("/outboard/content", "outboard/content");

    const live = await corpus.on(store, "main");
    expect(reads.length).toBe(41);
    expect(live.text("blog/post-7.md")).toContain("Post 7");

    await memory.createBranch("outboard/spring", "main");
    await memory.commit("outboard/spring", [{ path: "outboard/content/blog/post-7.md", content: new TextEncoder().encode("---\ntitle: Post seven\n---\n\nNew words.\n") }], "Edit post 7", author);
    reads.length = 0;
    const draft = await corpus.on(store, "outboard/spring");
    expect(reads).toEqual(["outboard/content/blog/post-7.md"]);
    expect(draft.text("blog/post-7.md")).toContain("Post seven");
    expect(draft.text("blog/post-8.md")).toBe(live.text("blog/post-8.md"));
    // The live view is untouched.
    expect(live.text("blog/post-7.md")).toContain("Post 7");

    // After a write everything is forgotten but the text, which can't go stale.
    corpus.refresh();
    reads.length = 0;
    await corpus.on(store, "main");
    expect(reads).toEqual([]);
  });

  it("falls back to reading every file when the store has no ids", async () => {
    const { store, reads } = counted(corpusFiles(5));
    const corpus = new Corpus("/outboard/content", "outboard/content");
    const view = await corpus.on({ ...store, ids: undefined }, "main");
    expect(reads.length).toBe(6);
    expect(view.text("blog/post-3.md")).toContain("Post 3");
  });
});

describe("the inbox by content id", () => {
  it("re-reads only the thread that changed", async () => {
    const { store, reads } = counted({ "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify(CONFIG) });
    const { outboard } = testOutboard({ store });
    const cobie = await signIn(outboard, "cobie@example.com");
    for (const word of ["one", "two", "three"]) {
      expect((await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: `Comment ${word}` })).status).toBe(201);
    }
    const first = await cobie.json("GET", "/outboard/api/threads?scope=main");
    expect(first.body.threads.map((t: { number: number }) => t.number)).toEqual([1, 2, 3]);

    expect((await cobie.json("POST", "/outboard/api/threads/main/2/comments", { body: "A reply" })).status).toBe(200);
    reads.length = 0;
    const second = await cobie.json("GET", "/outboard/api/threads?scope=main");
    expect(second.body.threads[1].comments).toHaveLength(2);
    expect(reads.filter((p) => p.includes("/threads/main/"))).toEqual(["outboard/threads/main/2.json"]);
  });
});
