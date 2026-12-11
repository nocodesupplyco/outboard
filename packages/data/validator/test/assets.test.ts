import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaBlock, SectionBlock } from "@nocodesupplyco/outboard-schema";
import { type Finding, type LoadedCorpus, loadCorpus, validateCorpus } from "../src/index.js";

// Asset rules: the index is checked against the disk when it loads,
// and against the pages when it validates.

const FIXTURE = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));
const NOW = new Date("2026-08-09T00:00:00.000Z");
const rules = (findings: Finding[]) => findings.map((f) => f.rule);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "outboard-assets-"));
  cpSync(FIXTURE, root, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("assets", () => {
  it("the fixture's index names every ref its pages carry, and every file exists", () => {
    const corpus = loadCorpus(root);
    expect(corpus.assets?.assets.length).toBeGreaterThan(20);
    expect(rules(validateCorpus(corpus, { now: NOW })).filter((r) => r.startsWith("assets/"))).toEqual([]);
  });

  it("assets/file-missing is an error caught at load", () => {
    rmSync(join(root, "assets", "home", "hero.svg"));
    const corpus = loadCorpus(root);
    const found = corpus.findings.find((f) => f.rule === "assets/file-missing");
    expect(found?.severity).toBe("error");
    expect(found?.path).toBe("asset.home.hero");
  });

  it("assets/unknown-ref is a warning: the page still publishes, the site shows a placeholder", () => {
    const corpus: LoadedCorpus = loadCorpus(root);
    const home = corpus.pages.get("home")!;
    const hero = home.content.blocks[0] as SectionBlock;
    const media = hero.blocks.find((b): b is MediaBlock => b.type === "media")!;
    media.assetRef = "asset.home.nowhere";
    const findings = validateCorpus(corpus, { now: NOW });
    const found = findings.find((f) => f.rule === "assets/unknown-ref");
    expect(found?.severity).toBe("warning");
    expect(found?.path).toBe(media.id);
  });

  it("assets/duplicate-id is an error; an asset is a file or a URL, never both", () => {
    const corpus = loadCorpus(root);
    corpus.assets!.assets.push({ id: "asset.home.hero", src: "https://example.com/hero.png" });
    expect(rules(validateCorpus(corpus, { now: NOW }))).toContain("assets/duplicate-id");
    writeFileSync(
      join(root, "assets", "assets.json"),
      JSON.stringify({ $schema: "corpus/assets/v0.1", assets: [{ id: "asset.x.y", file: "home/hero.svg", src: "https://example.com/a.png" }] }),
    );
    const reloaded = loadCorpus(root);
    expect(reloaded.assets).toBeNull();
    expect(reloaded.findings.some((f) => f.file === "assets/assets.json" && f.severity === "error")).toBe(true);
  });
});
