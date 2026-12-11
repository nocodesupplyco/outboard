// A claim's change carried into the words that cite it: the claim
// and every sentence holding its figure, in one commit; what can't be
// carried is left as written, and the content check notes it.

import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openData } from "@nocodesupplyco/outboard-data";
import { saysClaimFigure } from "@nocodesupplyco/outboard-validator";
import { describe, expect, it } from "vitest";
import { carryClaim } from "../src/server/claim-words.js";
import { citing } from "../src/server/claims.js";
import { seededStore, signIn, testOutboard } from "./helpers.js";

const MERIDIAN = fileURLToPath(new URL("../../../fixtures/corpus", import.meta.url));
const decode = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");

const was = { statement: "More than 12,000 teams use Meridian", value: "12,000+" };
const now = { statement: "More than 10,000 teams use Meridian", value: "10,000+" };

describe("carryClaim", () => {
  it("carries the statement, the value or its figure into words that hold them", () => {
    expect(carryClaim("More than 12,000 teams use Meridian", was, now)).toBe("More than 10,000 teams use Meridian");
    expect(carryClaim("12,000+ teams", was, now)).toBe("10,000+ teams");
    expect(carryClaim("More than 12,000 teams", was, now)).toBe("More than 10,000 teams");
  });

  it("leaves words that hold nothing of it", () => {
    expect(carryClaim("Thousands of teams", was, now)).toBeNull();
    expect(carryClaim("", was, now)).toBeNull();
  });
});

describe("saysClaimFigure", () => {
  it("notes words that cite a claim but state another figure", () => {
    expect(saysClaimFigure("More than 12,000 teams", "12,000+")).toBe(true);
    expect(saysClaimFigure("More than 12,000 teams", "10,000+")).toBe(false);
    expect(saysClaimFigure("Teams everywhere", "10,000+")).toBe(true);
  });
});

describe("PUT /outboard/api/entries on a claim", () => {
  it("rewrites the sentences citing it in the same commit, and leaves other words alone", async () => {
    const repo = mkdtempSync(join(tmpdir(), "outboard-claims-"));
    cpSync(MERIDIAN, join(repo, "outboard/content"), { recursive: true });
    const store = seededStore();
    const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=claim.teams-12k");
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=claim.teams-12k", { version: open.body.version, doc: { kind: "claim", ...now } });
    expect(saved.status).toBe(200);
    const pricing = decode(await store.read("main", "outboard/content/pages/pricing/content.json"));
    expect(pricing).toContain('"t": "More than 10,000 teams"');
    expect(pricing).toContain('"t": "10,000+ teams"');
    expect(pricing).not.toContain("12,000");
    expect(decode(await store.read("main", "outboard/content/pages/home/content.json"))).toContain("More than 10,000 teams");
    // The stat cites the claim's value: it renders from the claim, so its file needs nothing.
    expect(pricing).toContain('"claimRef": "claim.teams-12k"');
  });
});

describe("citing", () => {
  it("finds every entry that shows a claim: its stats, its sentences", () => {
    const view = { data: openData({ root: MERIDIAN }), text: (file: string) => readFileSync(join(MERIDIAN, file), "utf8") };
    const ids = citing(view, ["claim.teams-12k"]).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(["pages/pricing", "pages/home", "pages/about", "pages/product"]));
    expect(citing(view, [])).toEqual([]);
  });
});

