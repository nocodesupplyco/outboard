import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ActionBlock, GroupBlock, SectionBlock, TextBlock } from "@nocodesupplyco/outboard-schema";
import {
  type Finding,
  type LoadedCorpus,
  loadCorpus,
  validateCorpus,
} from "../src/index.js";

const FIXTURE = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));
const NOW = new Date("2026-08-09T00:00:00.000Z");

function fresh(): LoadedCorpus {
  return loadCorpus(FIXTURE);
}

function run(corpus: LoadedCorpus, now: Date = NOW): Finding[] {
  return validateCorpus(corpus, { now });
}

function expectRule(findings: Finding[], rule: string, severity: "error" | "warning" = "error") {
  const hits = findings.filter((f) => f.rule === rule && f.severity === severity);
  expect(
    hits.length,
    `expected a ${severity} for rule ${rule}; got:\n${findings.map((f) => `  [${f.severity}] ${f.rule}: ${f.message}`).join("\n")}`,
  ).toBeGreaterThan(0);
}

function pricing(corpus: LoadedCorpus) {
  return corpus.pages.get("pricing")!;
}

// Typed accessors into the fixture's known structure.
function heroSection(corpus: LoadedCorpus): SectionBlock {
  return pricing(corpus).content.blocks[0] as SectionBlock;
}
function heroCopy(corpus: LoadedCorpus): TextBlock {
  return heroSection(corpus).blocks[0] as TextBlock;
}
function plansGroup(corpus: LoadedCorpus): GroupBlock {
  return pricing(corpus).content.blocks[1] as GroupBlock;
}

describe("fixture corpus", () => {
  it("validates with zero findings", () => {
    const findings = run(fresh());
    expect(
      findings,
      findings.map((f) => `[${f.severity}] ${f.rule}: ${f.message}`).join("\n"),
    ).toEqual([]);
  });
});

describe("corpus-level rules", () => {
  it("segments/single-baseline — no baseline", () => {
    const corpus = fresh();
    corpus.segments.get("seg.baseline")!.baseline = false;
    expectRule(run(corpus), "segments/single-baseline");
  });

  it("segments/single-baseline — two baselines", () => {
    const corpus = fresh();
    corpus.segments.get("seg.enterprise")!.baseline = true;
    expectRule(run(corpus), "segments/single-baseline");
  });

  it("segments/file-name mismatch", () => {
    const corpus = fresh();
    const doc = corpus.segments.get("seg.enterprise")!;
    corpus.segments.delete("seg.enterprise");
    corpus.segments.set("enterprise", doc);
    expectRule(run(corpus), "segments/file-name", "warning");
  });

  it("claims/duplicate-id", () => {
    const corpus = fresh();
    const claims = corpus.claims!.claims;
    claims.push({ ...claims[0]! });
    expectRule(run(corpus), "claims/duplicate-id");
  });

  it("claims/unbound-figure — prose that asserts a number with no claim behind it", () => {
    const corpus = fresh();
    const page = corpus.pages.get("pricing")!;
    const hero = page.content.blocks[0]!;
    if (hero.type !== "section") throw new Error("fixture changed");
    hero.blocks.push({ id: "b.hero.brag", type: "text", content: [{ t: "Over 40 integrations, and 2× faster releases." }] });
    const findings = run(corpus).filter((f) => f.rule === "claims/unbound-figure");
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "warning", path: "b.hero.brag" });
    // Bound in the same block: no warning.
    hero.blocks[hero.blocks.length - 1] = { id: "b.hero.brag", type: "text", content: [{ t: "Over 40 integrations", claimRef: corpus.claims!.claims[0]!.id }, { t: ", and 2× faster releases." }] };
    expect(run(corpus).filter((f) => f.rule === "claims/unbound-figure")).toHaveLength(0);
  });

  it("claims/unbound-figure — a literal price or figure in an item's attributes", () => {
    const corpus = fresh();
    const page = corpus.pages.get("pricing")!;
    const plans = page.content.blocks.flatMap((b) => (b.type === "section" ? b.blocks : [b])).find((b) => b.type === "group" && b.role === "plans");
    if (!plans || plans.type !== "group") throw new Error("fixture changed");
    const team = plans.items.find((i) => i.title === "Team")!;
    team.attrs = { ...team.attrs, price: 49, uptimeSla: "99.99%", seats: 10, year: 2026 };
    const findings = run(corpus).filter((f) => f.rule === "claims/unbound-figure" && f.path?.startsWith(team.id));
    expect(findings.map((f) => f.path)).toEqual([`${team.id}#price`, `${team.id}#uptimeSla`]);
    expect(findings[0]!.message).toContain('"Team": price 49');
  });

  it("claims/unreviewed — an imported claim nobody has signed", () => {
    const corpus = fresh();
    corpus.claims!.claims[0]!.approvedBy = "unreviewed";
    expectRule(run(corpus), "claims/unreviewed", "warning");
  });

  it("claims/expiry-order", () => {
    const corpus = fresh();
    corpus.claims!.claims[0]!.expires = "2020-01-01";
    // Also makes the ref expired; the ordering warning is what we assert.
    expectRule(run(corpus), "claims/expiry-order", "warning");
  });

  it("claims/surface-names unknown surface", () => {
    const corpus = fresh();
    corpus.claims!.claims[0]!.surfaces = ["print"];
    expectRule(run(corpus), "claims/surface-names", "warning");
  });

  it("claims/segment-exists unknown segment", () => {
    const corpus = fresh();
    corpus.claims!.claims[0]!.segments = ["seg.ghost"];
    expectRule(run(corpus), "claims/segment-exists");
  });

  it("voice/file-name mismatch", () => {
    const corpus = fresh();
    const doc = corpus.voices.get("web.baseline")!;
    corpus.voices.delete("web.baseline");
    corpus.voices.set("web.default", doc);
    expectRule(run(corpus), "voice/file-name", "warning");
  });

  it("surfaces/voice-default missing profile", () => {
    const corpus = fresh();
    corpus.surfaces.get("web")!.voiceDefault = "voice.web.ghost";
    expectRule(run(corpus), "surfaces/voice-default");
  });

  it("config/surfaces-exist missing surface file", () => {
    const corpus = fresh();
    corpus.config!.surfaces.push("surface.print");
    expectRule(run(corpus), "config/surfaces-exist");
  });
});

describe("content rules", () => {
  it("content/duplicate-block-id", () => {
    const corpus = fresh();
    heroCopy(corpus).id = "b.hero";
    expectRule(run(corpus), "content/duplicate-block-id");
  });

  it("claims/unknown-ref", () => {
    const corpus = fresh();
    heroCopy(corpus).content[0]!.claimRef = "claim.nope";
    expectRule(run(corpus), "claims/unknown-ref");
  });

  it("claims/expired-ref when validating past expiry", () => {
    const corpus = fresh();
    // claim.ship-2x expires 2026-12-31; b.stat-ship references it.
    expectRule(run(corpus, new Date("2027-06-01T00:00:00.000Z")), "claims/expired-ref");
  });

  it("claims/segment-scope — segment-restricted claim in baseline content", () => {
    const corpus = fresh();
    // claim.f500-40 is restricted to seg.enterprise.
    heroCopy(corpus).content[0]!.claimRef = "claim.f500-40";
    expectRule(run(corpus), "claims/segment-scope");
  });

  it("claims/surface-scope — claim permits no configured surface", () => {
    const corpus = fresh();
    const claim = corpus.claims!.claims.find((c) => c.id === "claim.teams-12k")!;
    claim.surfaces = ["print"];
    expectRule(run(corpus), "claims/surface-scope");
  });

  it("content/media-alt — diagram with empty alt", () => {
    const corpus = fresh();
    heroSection(corpus).blocks.push({
      id: "b.arch-diagram",
      type: "media",
      intent: "diagram",
      alt: "   ",
    });
    expectRule(run(corpus), "content/media-alt");
  });

  it("content/action-target — dangling page reference fails", () => {
    const corpus = fresh();
    (heroSection(corpus).blocks[1] as ActionBlock).target = "page.ghost";
    expectRule(run(corpus), "content/action-target");
  });

  it("content/link-target — dangling page reference in a run fails", () => {
    const corpus = fresh();
    heroSection(corpus).blocks.push({
      id: "b.dangling-link",
      type: "text",
      content: [{ t: "read more", marks: ["link"], target: "page.does-not-exist" }],
    });
    expectRule(run(corpus), "content/link-target");
  });
});

describe("guide rules", () => {
  it("loads guides from guides/ keyed by basename", () => {
    const corpus = fresh();
    expect(corpus.guides.size).toBe(4);
    expect(corpus.guides.get("tone")!.id).toBe("guide.tone");
  });

  it("guides/duplicate-id — same id in two files", () => {
    const corpus = fresh();
    corpus.guides.set("zz-dupe", { ...corpus.guides.get("tone")! });
    expectRule(run(corpus), "guides/duplicate-id");
  });

  it("guides/file-name — basename must match the id segment", () => {
    const corpus = fresh();
    const doc = corpus.guides.get("tone")!;
    corpus.guides.delete("tone");
    corpus.guides.set("brand-tone", doc);
    expectRule(run(corpus), "guides/file-name", "warning");
  });

  it("guides/relates-exist — unknown ref warns", () => {
    const corpus = fresh();
    corpus.guides.get("tone")!.relates = ["seg.ghost"];
    expectRule(run(corpus), "guides/relates-exist", "warning");
  });

  it("guides/relates-exist — segment, page, and guide refs all resolve", () => {
    const corpus = fresh();
    corpus.guides.get("tone")!.relates = ["seg.freelancer", "page.pricing", "guide.competitors"];
    const findings = run(corpus).filter((f) => f.rule === "guides/relates-exist");
    expect(findings).toEqual([]);
  });
});

describe("voice rules", () => {
  it("voice/banned-term — a banned term in baseline content is an error", () => {
    const corpus = fresh();
    heroCopy(corpus).content = [{ t: "A revolutionary way to ship pages." }];
    const findings = run(corpus).filter((f) => f.rule === "voice/banned-term");
    expect(findings.length).toBe(1);
    expect(findings[0]!.file).toBe("pages/pricing/content.json");
    expect(findings[0]!.message).toContain("revolutionary");
    // Both baseline voices (web + email) ban the term; either may govern.
    expect(findings[0]!.message).toMatch(/voice\.(web|email)\.baseline/);
  });

  it("voice/banned-term — a baseline term is reported once, not re-flagged per overlay", () => {
    const corpus = fresh();
    heroCopy(corpus).content = [{ t: "Truly game-changing collaboration." }];
    const findings = run(corpus).filter((f) => f.rule === "voice/banned-term");
    expect(findings.length).toBe(1);
    expect(findings[0]!.file).toBe("pages/pricing/content.json");
  });

  it("voice/banned-term — matches whole words only", () => {
    const corpus = fresh();
    // "synergyx" contains a banned term as a substring but not as a word.
    heroCopy(corpus).content = [{ t: "The synergyx protocol." }];
    const findings = run(corpus).filter((f) => f.rule === "voice/banned-term");
    expect(findings).toEqual([]);
  });

  it("voice/banned-term — attribution lists EVERY governing voice, sorted", () => {
    const corpus = fresh();
    // "synergy" is banned by both baseline voices (web + email).
    heroCopy(corpus).content = [{ t: "Pure synergy for teams." }];
    const findings = run(corpus).filter((f) => f.rule === "voice/banned-term");
    expect(findings.length).toBe(1);
    expect(findings[0]!.message).toBe(
      '"synergy" is banned by voice.email.baseline, voice.web.baseline',
    );
  });

  it("voice/banned-term — a renamed baseline segment still gates the baseline view", () => {
    const corpus = fresh();
    // The baseline segment is whatever doc says baseline: true — rename it
    // to seg.default, with matching voice ids, and enforcement must hold.
    const baseline = corpus.segments.get("seg.baseline")!;
    corpus.segments.delete("seg.baseline");
    corpus.segments.set("seg.default", { ...baseline, id: "seg.default" });
    for (const [base, voice] of [...corpus.voices]) {
      if (!voice.id.endsWith(".baseline")) continue;
      corpus.voices.delete(base);
      corpus.voices.set(base.replace(/\.baseline$/, ".default"), {
        ...voice,
        id: voice.id.replace(/\.baseline$/, ".default"),
      });
    }
    heroCopy(corpus).content = [{ t: "Truly game-changing collaboration." }];
    const findings = run(corpus).filter((f) => f.rule === "voice/banned-term");
    expect(findings.length).toBe(1);
    expect(findings[0]!.file).toBe("pages/pricing/content.json");
    expect(findings[0]!.message).toBe(
      '"game-changing" is banned by voice.email.default, voice.web.default',
    );
  });

  it("voice/banned-term — terms with punctuation boundaries match ('e.g.')", () => {
    const corpus = fresh();
    // ASCII \b never matched a term ending in "." followed by a space.
    corpus.voices.get("web.baseline")!.banned!.push("e.g.");
    heroCopy(corpus).content = [{ t: "All the features, e.g. this one." }];
    const findings = run(corpus).filter((f) => f.rule === "voice/banned-term");
    expect(findings.length).toBe(1);
    expect(findings[0]!.message).toBe('"e.g." is banned by voice.web.baseline');
  });
});

