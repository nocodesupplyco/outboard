// The content check on a branch read through the store: in memory,
// with a file the corpus names there even when it isn't text.

import { describe, expect, it } from "vitest";
import { checkCorpus } from "../src/server/check.js";
import { Corpus } from "../src/server/content.js";
import { memoryStore } from "../src/server/store.js";

const CONFIG = JSON.stringify({ $schema: "corpus/config/v0.1", name: "Test", locale: "en-US" });
const ASSETS = JSON.stringify({ $schema: "corpus/assets/v0.1", assets: [{ id: "asset.logo", file: "logo.png", alt: "The logo", width: 10, height: 10 }] });

describe("the content check through the store", () => {
  it("validates a branch's corpus from memory, and an image only has to be there", async () => {
    const store = memoryStore({ files: { "site/outboard/content/corpus.config.json": CONFIG, "site/outboard/content/assets/assets.json": ASSETS, "site/outboard/content/assets/logo.png": "\u0089PNG" } });
    const hosted = { ...store, switchTo: undefined, dirty: undefined } as typeof store;
    const corpus = new Corpus("/site/outboard/content", "site/outboard/content");
    const ok = await checkCorpus(hosted, "main", corpus);
    expect(ok.problems.filter((p) => p.rule === "assets/file-missing")).toEqual([]);

    await store.commit("main", [{ path: "site/outboard/content/assets/logo.png", content: null }], "Remove the logo", { name: "T", email: "t@example.com" });
    const missing = await checkCorpus(hosted, "main", corpus);
    expect(missing.problems.find((p) => p.rule === "assets/file-missing")).toMatchObject({ severity: "error", path: "asset.logo" });
    expect(missing.errors).toBeGreaterThan(ok.errors);
  });
});
