import { describe, expect, it } from "vitest";
import {
  ArchetypeDocSchema,
  FieldSpecSchema,
  BlockSchema,
  ClaimSchema,
  FootprintSchema,
  GuideDocSchema,
  InlineRunSchema,
  ManifestDocSchema,
  OptionSpecSchema,
  OverlayDocSchema,
  RegistryDocSchema,
  RegistryKeySchema,
  SCHEMAS_BY_ID,
  SectionManifestSchema,
  SegmentDocSchema,
} from "../src/index.js";

// Negative cases: the schemas must reject what the spec forbids, with the
// failure landing on the right field.

describe("blocks", () => {
  it("rejects unknown block types", () => {
    expect(
      BlockSchema.safeParse({ id: "b.x", type: "carousel", slides: [] }).success,
    ).toBe(false);
  });

  it("rejects blocks with unknown extra fields (strict)", () => {
    expect(
      BlockSchema.safeParse({
        id: "b.x",
        type: "text",
        content: [{ t: "hi" }],
        className: "text-xl",
      }).success,
    ).toBe(false);
  });

  it("rejects block ids without the b. prefix", () => {
    expect(
      BlockSchema.safeParse({ id: "hero", type: "text", content: [] }).success,
    ).toBe(false);
  });

  it("rejects unknown inline marks", () => {
    expect(InlineRunSchema.safeParse({ t: "x", marks: ["underline"] }).success).toBe(false);
  });

  it("accepts a nested section with derived-heading structure", () => {
    const result = BlockSchema.safeParse({
      id: "b.outer",
      type: "section",
      title: "Outer",
      blocks: [
        {
          id: "b.inner",
          type: "section",
          title: "Inner",
          blocks: [{ id: "b.copy", type: "text", content: [{ t: "hello" }] }],
        },
      ],
    });
    expect(result.success).toBe(true);
  });
});

describe("manifests", () => {
  it("locked sections require a variant", () => {
    expect(SectionManifestSchema.safeParse({ mode: "locked" }).success).toBe(false);
  });

  it("auto sections reject an empty allowed list", () => {
    expect(SectionManifestSchema.safeParse({ mode: "auto", allowed: [] }).success).toBe(false);
  });

  it("rejects unknown modes", () => {
    expect(
      SectionManifestSchema.safeParse({ mode: "suggested", variant: "hero.split" }).success,
    ).toBe(false);
  });

  it("auto sections may lean: a variant, who, a confidence in [0, 1]; locked ones may not", () => {
    expect(SectionManifestSchema.safeParse({ mode: "auto", prefer: { variant: "group.table", by: "a decision model", confidence: 0.82, at: "2026-09-19" } }).success).toBe(true);
    expect(SectionManifestSchema.safeParse({ mode: "auto", prefer: { variant: "group.table", by: "a decision model", confidence: 1.2 } }).success).toBe(false);
    expect(SectionManifestSchema.safeParse({ mode: "auto", prefer: { variant: "group.table" } }).success).toBe(false);
    expect(SectionManifestSchema.safeParse({ mode: "locked", variant: "group.cards", prefer: { variant: "group.table", by: "a decision model" } }).success).toBe(false);
  });

  it("rejects section keys that are not block ids", () => {
    expect(
      ManifestDocSchema.safeParse({
        $schema: "corpus/manifest/v0.1",
        page: "page.pricing",
        segment: "seg.baseline",
        sections: { hero: { mode: "auto" } },
      }).success,
    ).toBe(false);
  });
});

describe("overlays", () => {
  const doc = (patches: unknown[]) => ({
    $schema: "corpus/overlay/v0.1",
    page: "page.pricing",
    segment: "seg.enterprise",
    patches,
  });

  it("rejects unknown ops", () => {
    expect(
      OverlayDocSchema.safeParse(doc([{ op: "swap", block: "b.hero" }])).success,
    ).toBe(false);
  });

  it("rejects insert patches whose value is not a valid block", () => {
    expect(
      OverlayDocSchema.safeParse(
        doc([{ op: "insert-after", block: "b.hero", value: { id: "b.x", type: "nope" } }]),
      ).success,
    ).toBe(false);
  });

  it("rejects replace values that are block-shaped but invalid", () => {
    expect(
      OverlayDocSchema.safeParse(
        doc([{ op: "replace", block: "b.testimonial", value: { id: "b.testimonial", type: "quote" } }]),
      ).success,
    ).toBe(false);
  });

  it("accepts field-path targets like b.hero.title", () => {
    expect(
      OverlayDocSchema.safeParse(
        doc([{ op: "replace", block: "b.hero.title", value: "New title" }]),
      ).success,
    ).toBe(true);
  });

  it("rejects reorder without an order list", () => {
    expect(
      OverlayDocSchema.safeParse(doc([{ op: "reorder", block: "b.plans" }])).success,
    ).toBe(false);
  });
});

describe("claims and segments", () => {
  const claim = {
    id: "claim.x",
    statement: "…",
    kind: "market",
    evidence: "internal://x.pdf",
    approvedBy: "legal",
    approvedAt: "2026-01-01",
    surfaces: "*",
    segments: "*",
  };

  it("rejects unknown claim kinds", () => {
    expect(ClaimSchema.safeParse({ ...claim, kind: "opinion" }).success).toBe(false);
  });

  it("rejects malformed approval dates", () => {
    expect(ClaimSchema.safeParse({ ...claim, approvedAt: "June 2026" }).success).toBe(false);
  });

  it("rejects signal weights outside [0, 1]", () => {
    expect(
      SegmentDocSchema.safeParse({
        $schema: "corpus/segment/v0.1",
        id: "seg.x",
        label: "X",
        baseline: false,
        assignment: {
          inferred: {
            signals: [{ event: "pageview", match: "page.x", weight: 1.5 }],
            threshold: 0.5,
            decay: { halfLifeHours: 24 },
          },
        },
      }).success,
    ).toBe(false);
  });
});

describe("affordance registry", () => {
  it("rejects footprints where min exceeds max", () => {
    expect(FootprintSchema.safeParse({ minColumns: 4, maxColumns: 2 }).success).toBe(false);
  });

  it("rejects ideal outside the min–max range", () => {
    expect(
      FootprintSchema.safeParse({ minColumns: 2, idealColumns: 6, maxColumns: 4 }).success,
    ).toBe(false);
  });

  it("rejects malformed registry keys", () => {
    expect(RegistryKeySchema.safeParse("GroupCards").success).toBe(false);
    expect(RegistryKeySchema.safeParse("group.cards").success).toBe(true);
    expect(RegistryKeySchema.safeParse("group.logo-strip").success).toBe(true);
  });

  // --- v0.4: composition expressions --------------------------------------

  // A registry doc around one affordance — the rejection cases each bend
  // one field of this valid composition entry.
  const composeRegistry = (affordance: unknown) => ({
    $schema: "corpus/registry/v0.3",
    affordances: { "compose.media-right-8-4": affordance },
  });
  const composeEntry = {
    accepts: { type: "section", has: ["media"] },
    footprint: { minColumns: 8, maxColumns: 12 },
    traits: { visualWeight: "text-led" },
    compose: {
      rows: [
        { cols: [{ span: 8, slot: "content" }, { span: 4, slot: "media" }] },
        { cols: [{ span: 12, slot: "actions" }], justify: "center" },
      ],
    },
  };
  const withRows = (rows: unknown[]) => composeRegistry({ ...composeEntry, compose: { rows } });

  it("accepts a v0.3 registry with a valid compose entry", () => {
    expect(RegistryDocSchema.safeParse(composeRegistry(composeEntry)).success).toBe(true);
  });

  it("an embed affordance declares typed props and a slot", () => {
    const embed = {
      accepts: { type: "embed" },
      footprint: { minColumns: 2, maxColumns: 12 },
      slot: "content",
      props: { placeholder: { type: "string", default: "Ask anything else" }, scope: { type: "string" }, limit: { type: "number", values: [3, 5], default: 5 } },
    };
    expect(RegistryDocSchema.safeParse(composeRegistry(embed)).success).toBe(true);
    // A default must match its type and its values.
    expect(RegistryDocSchema.safeParse(composeRegistry({ ...embed, props: { limit: { type: "number", default: "five" } } })).success).toBe(false);
    expect(RegistryDocSchema.safeParse(composeRegistry({ ...embed, props: { limit: { type: "number", values: [3, 5], default: 4 } } })).success).toBe(false);
    // Unknown prop types and slots are refused.
    expect(RegistryDocSchema.safeParse(composeRegistry({ ...embed, props: { on: { type: "object" } } })).success).toBe(false);
    expect(RegistryDocSchema.safeParse(composeRegistry({ ...embed, slot: "sidebar" })).success).toBe(false);
  });

  it("rejects col spans outside 2..12", () => {
    expect(
      RegistryDocSchema.safeParse(
        withRows([{ cols: [{ span: 1, slot: "content" }, { span: 11, slot: "media" }] }]),
      ).success,
    ).toBe(false);
    expect(
      RegistryDocSchema.safeParse(withRows([{ cols: [{ span: 13, slot: "content" }] }])).success,
    ).toBe(false);
  });

  it("rejects unknown slots (closed enum)", () => {
    expect(
      RegistryDocSchema.safeParse(withRows([{ cols: [{ span: 12, slot: "screenshot" }] }]))
        .success,
    ).toBe(false);
  });

  it("rejects more than 4 cols in a row and more than 4 rows", () => {
    const col = (slot: string) => ({ span: 2, slot });
    expect(
      RegistryDocSchema.safeParse(
        withRows([
          { cols: [col("heading"), col("content"), col("media"), col("actions"), col("rest")] },
        ]),
      ).success,
    ).toBe(false);
    const row = { cols: [{ span: 12, slot: "content" }] };
    expect(RegistryDocSchema.safeParse(withRows([row, row, row, row, row])).success).toBe(false);
  });

  it("rejects repeat spans outside {3, 4, 6, 12}", () => {
    expect(RegistryDocSchema.safeParse(withRows([{ repeat: { span: 5 } }])).success).toBe(false);
  });

  it("rejects a row carrying both cols and repeat", () => {
    expect(
      RegistryDocSchema.safeParse(
        withRows([{ cols: [{ span: 12, slot: "content" }], repeat: { span: 4 } }]),
      ).success,
    ).toBe(false);
  });

  it("rejects unknown accepts.has values (closed enum)", () => {
    expect(
      RegistryDocSchema.safeParse(
        composeRegistry({ ...composeEntry, accepts: { type: "section", has: ["stat"] } }),
      ).success,
    ).toBe(false);
  });
});

describe("v0.3: archetypes, options, traits", () => {
  const archetype = {
    $schema: "corpus/archetype/v0.1",
    id: "archetype.convert",
    label: "Convert",
    prefersIntent: ["conversion"],
    character: { density: "compact", visualWeight: "balanced", actionEmphasis: "focused" },
    preferences: [
      { match: { type: "section", role: "hero" }, rank: ["hero.split", "hero.centered"] },
    ],
    rhythm: { maxConsecutive: { "group.cards": 2 }, alternate: ["hero.split"] },
    optionDefaults: { "group.cards": { columns: 3, cardStyle: "elevated" } },
    guidance: ["Keep sections brief; lead with the outcome."],
  };

  it("accepts a full archetype doc", () => {
    expect(ArchetypeDocSchema.safeParse(archetype).success).toBe(true);
  });

  it("rejects out-of-scale character values and bad ids", () => {
    expect(
      ArchetypeDocSchema.safeParse({ ...archetype, character: { density: "cramped" } }).success,
    ).toBe(false);
    expect(ArchetypeDocSchema.safeParse({ ...archetype, id: "page.convert" }).success).toBe(false);
  });

  it("requires option defaults to be members of their values", () => {
    expect(
      OptionSpecSchema.safeParse({ values: ["flat", "elevated"], default: "outline" }).success,
    ).toBe(false);
    expect(
      OptionSpecSchema.safeParse({ values: [2, 3, 4], default: 3 }).success,
    ).toBe(true);
  });

  it("accepts registry v0.2 with traits + options; v0.1 stays valid", () => {
    const affordances = {
      "group.cards": {
        accepts: { type: "group" },
        footprint: { minColumns: 3, maxColumns: 4 },
        traits: { density: "balanced", visualWeight: "media-led" },
        options: { columns: { values: [2, 3, 4], default: 3 } },
      },
    };
    expect(
      RegistryDocSchema.safeParse({ $schema: "corpus/registry/v0.2", affordances }).success,
    ).toBe(true);
    expect(
      RegistryDocSchema.safeParse({
        $schema: "corpus/registry/v0.1",
        affordances: {
          "group.cards": { accepts: { type: "group" }, footprint: { minColumns: 3, maxColumns: 4 } },
        },
      }).success,
    ).toBe(true);
  });

  it("manifest v0.2: archetype ref + option pins on locked only", () => {
    const base = { $schema: "corpus/manifest/v0.2", page: "page.a", segment: "seg.baseline" };
    expect(
      ManifestDocSchema.safeParse({
        ...base,
        archetype: "archetype.convert",
        sections: {
          "b.hero": { mode: "locked", variant: "hero.split", options: { mediaAspect: "1:1" } },
        },
      }).success,
    ).toBe(true);
    expect(
      ManifestDocSchema.safeParse({
        ...base,
        sections: { "b.hero": { mode: "auto", options: { mediaAspect: "1:1" } } },
      }).success,
    ).toBe(false);
  });
});

describe("guides", () => {
  const guide = {
    $schema: "corpus/guide/v0.1",
    id: "guide.audience-freelancers",
    kind: "audience",
    title: "Freelancers & agencies",
    summary: "Solo operators and small agencies who run client work end to end.",
    body: "Markdown prose…",
    relates: ["seg.freelancer", "page.pricing"],
    guidance: "Lead with time-to-value.",
  };

  it("accepts a full guide doc", () => {
    expect(GuideDocSchema.safeParse(guide).success).toBe(true);
  });

  it("requires summary and body", () => {
    const { summary: _summary, ...noSummary } = guide;
    expect(GuideDocSchema.safeParse(noSummary).success).toBe(false);
    const { body: _body, ...noBody } = guide;
    expect(GuideDocSchema.safeParse(noBody).success).toBe(false);
  });

  it("rejects ids outside guide.<segment> kebab-case", () => {
    expect(GuideDocSchema.safeParse({ ...guide, id: "guide.Foo" }).success).toBe(false);
    expect(GuideDocSchema.safeParse({ ...guide, id: "audience-freelancers" }).success).toBe(false);
    // SEG grammar: no trailing or doubled hyphens, same as every
    // other Outboard id class.
    expect(GuideDocSchema.safeParse({ ...guide, id: "guide.foo-" }).success).toBe(false);
    expect(GuideDocSchema.safeParse({ ...guide, id: "guide.a--b" }).success).toBe(false);
    expect(GuideDocSchema.safeParse({ ...guide, id: "guide.-foo" }).success).toBe(false);
  });

  it("rejects kinds that are not open slugs", () => {
    expect(GuideDocSchema.safeParse({ ...guide, kind: "Audience Personas" }).success).toBe(false);
  });

  it("rejects unknown extra fields (strict)", () => {
    expect(GuideDocSchema.safeParse({ ...guide, renderAs: "hero.split" }).success).toBe(false);
  });

  it("is registered under corpus/guide/v0.1", () => {
    expect(SCHEMAS_BY_ID["corpus/guide/v0.1"]).toBe(GuideDocSchema);
  });
});

describe("collection fields", () => {
  const field = (spec: unknown) => FieldSpecSchema.safeParse(spec).success;
  it("a list says what it holds; options and a collection fit what they qualify", () => {
    expect(field({ type: "list", of: "entry", collection: "authors" })).toBe(true);
    expect(field({ type: "list", options: ["a", "b"] })).toBe(true);
    expect(field({ type: "string", options: ["draft", "live"] })).toBe(true);
    expect(field({ type: "entry", collection: "authors" })).toBe(true);
  });
  it("refuses them where they don't fit", () => {
    expect(field({ type: "string", of: "string" })).toBe(false);
    expect(field({ type: "list", of: "list" })).toBe(false);
    expect(field({ type: "number", options: ["1"] })).toBe(false);
    expect(field({ type: "list", of: "entry", options: ["a"] })).toBe(false);
    expect(field({ type: "string", collection: "authors" })).toBe(false);
  });
});
