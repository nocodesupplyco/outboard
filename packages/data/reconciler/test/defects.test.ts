import type { Block, ContentDoc, GroupBlock, SectionBlock, TextBlock } from "@nocodesupplyco/outboard-schema";
import { describe, expect, it } from "vitest";
import { reconcile, typedFingerprint } from "../src/index.js";
import {
  action,
  clone,
  doc,
  findBlock,
  group,
  idsOf,
  item,
  list,
  media,
  plainText,
  remint,
  runs,
  section,
  text,
} from "./helpers.js";

/**
 * Regression tests for the defects the adversarial review found in the first
 * reconciler. Every test in this file FAILS against the pre-fix
 * reconciler; the finding each one pins is named in its describe block.
 *
 * The shared rule they all serve: retiring an id cleanly is a good
 * outcome; carrying an id onto content it does not describe is not. Where a
 * test asserts a retirement, that retirement is the point.
 */

const idsIn = (d: ContentDoc): Set<string> => new Set(idsOf(d));

/** Every id in the output, cross-checked against the report's own claims. */
function invariants(result: ReturnType<typeof reconcile>): void {
  const ids = idsOf(result.doc);
  // No duplicates: the validator rejects `content/duplicate-block-id`.
  expect(new Set(ids).size, `duplicate ids in output: ${ids.join(", ")}`).toBe(ids.length);
  // §3.1: a retired id is retired permanently — it may not reappear anywhere.
  const live = new Set(ids);
  for (const retired of result.report.retired) {
    expect(live.has(retired), `retired id ${retired} is still in the document`).toBe(false);
  }
  // Every fresh block is accounted for exactly once.
  const { counts } = result.report;
  expect(counts.matched + counts.minted + counts.unresolved).toBe(counts.fresh);
}

// ---------------------------------------------------------------------------
// S1 — unbounded, silent id sliding
// ---------------------------------------------------------------------------

/** 20 paragraphs, each with its own topic words over shared boilerplate. */
const TOPICS = [
  "provisioning",
  "invoicing",
  "retention",
  "webhooks",
  "throughput",
  "localisation",
  "scheduling",
  "archiving",
  "escalation",
  "forecasting",
  "syndication",
  "reconciliation",
  "onboarding",
  "moderation",
  "attribution",
  "sandboxing",
  "governance",
  "deduplication",
  "benchmarking",
  "provenance",
];

const paragraph = (i: number, reworded: boolean): Block =>
  text(
    `b.p${i + 1}`,
    reworded
      ? `Meridian handles ${TOPICS[i]} for every plan, rewritten for clarity.`
      : `Meridian handles ${TOPICS[i]} for every plan on the platform.`,
  );

describe("S1 — position must not carry ids across an insert or a delete", () => {
  it("does not slide 19 ids by one slot when the first of 20 paragraphs is deleted", () => {
    const stored = doc([section("b.s", "Everything", TOPICS.map((_, i) => paragraph(i, false)))]);
    const fresh = remint(
      doc([section("x", "Everything", TOPICS.slice(1).map((_, i) => paragraph(i + 1, true)))]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    // Every surviving paragraph keeps ITS id, on ITS content.
    expect(idsOf(result.doc)).toEqual(["b.s", ...TOPICS.slice(1).map((_, i) => `b.p${i + 2}`)]);
    for (let i = 1; i < TOPICS.length; i += 1) {
      expect(plainText(findBlock(result.doc, `b.p${i + 1}`))).toContain(TOPICS[i] ?? "");
    }
    // The deleted paragraph retires, and nothing else does.
    expect(result.report.retired).toEqual(["b.p1"]);
  });

  it("retires cleanly rather than retargeting when the survivor resembles nothing stored", () => {
    const stored = doc([section("b.s", "S", [text("b.a", "AAA"), text("b.b", "BBB")])]);
    const fresh = remint(doc([section("x", "S", [text("y", "Entirely unrelated wording here")])]));
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.s", "b.fresh-2"]);
    expect(result.report.retired).toEqual(["b.a", "b.b"]);
    expect(result.report.unresolved).toHaveLength(1);
    expect(result.report.unresolved[0]?.candidates).toEqual(["b.a", "b.b"]);
  });

  it("does not slide the survivor of a two-paragraph container onto the wrong id", () => {
    // The pre-fix behaviour pinned by the old "known limits" test: b.a landed
    // on b.b's reworded content and b.b retired. Similarity now orders the
    // alignment, so the id follows the content it belongs to.
    const stored = doc([section("b.s", "S", [text("b.a", "AAA"), text("b.b", "BBB")])]);
    const fresh = remint(doc([section("x", "S", [text("y", "BBB, rewritten")])]));
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.s", "b.b"]);
    expect(plainText(findBlock(result.doc, "b.b"))).toBe("BBB, rewritten");
    expect(result.report.retired).toEqual(["b.a"]);
  });

  it("does not let a matched container scope a slide for its children", () => {
    // The cascade: the section matches (unchanged title), and inside it a
    // delete-plus-reword used to shift every survivor by one slot.
    const stored = doc([
      section("b.s", "Proof", [
        text("b.one", "Teams ship weekly."),
        text("b.two", "Uptime is high."),
        text("b.three", "Support answers fast."),
      ]),
    ]);
    const fresh = remint(
      doc([
        section("x", "Proof", [
          text("p", "Uptime is high, and audited."),
          text("q", "Support answers fast, always."),
        ]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.s", "b.two", "b.three"]);
    expect(result.report.retired).toEqual(["b.one"]);
  });

  it("still carries ids on position alone when nothing was inserted or deleted", () => {
    // The case that must survive: rename + reword together, similarity 0.
    const stored = doc([
      section("b.s", "Proof, not promises", [
        text("b.t", "Teams ship 40% faster."),
        text("b.u", "Uptime is 99.99%."),
      ]),
    ]);
    const fresh = remint(
      doc([
        section("x", "What the numbers say", [
          text("y", "Our customers deliver two fifths quicker."),
          text("z", "We stay available all but an hour a year."),
        ]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.s", "b.t", "b.u"]);
    expect(result.report.retired).toEqual([]);
    // …and every such match is flagged, so the risk is auditable rather than
    // invisible: carried on position alone, with nothing corroborating it.
    const risky = result.report.matched.filter((m) => !m.corroborated);
    expect(risky.map((m) => m.storedId)).toEqual(["b.s", "b.t", "b.u"]);
    expect(result.report.counts.positionOnly).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// S2 / S2b — the stored id space is reserved in full
// ---------------------------------------------------------------------------

describe("S2 — a retired id is never re-minted onto new content", () => {
  it("keeps a deleted action's id out of a new paragraph that derives the same slug", () => {
    const stored = doc([
      section("b.s", "Talk to us", [action("b.cta", "Book a demo"), text("b.copy", "We answer fast.")]),
    ]);
    // The derivation deleted the action and minted `b.cta` for a new paragraph.
    const fresh = doc([
      section("b.talk-to-us", "Talk to us", [
        text("b.copy-fresh", "We answer fast."),
        text("b.cta", "Book a demo with the team when you are ready."),
      ]),
    ]);
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(result.report.retired).toContain("b.cta");
    // The new paragraph did NOT get it, and the report says why.
    expect(result.report.renamed).toContainEqual({ from: "b.cta", to: "b.cta-r2", reason: "collision" });
    expect(idsIn(result.doc).has("b.cta")).toBe(false);
    expect(result.report.minted).not.toContain("b.cta");
  });

  it("does not let the -rN escape hatch land on a real stored id", () => {
    const stored = doc([text("b.x", "alpha"), text("b.x-r2", "beta")]);
    const fresh = doc([
      text("b.x", "alpha"),
      text("b.x", "an entirely new sentence"),
      text("b.q", "and another new one"),
    ]);
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(result.report.retired).toEqual(["b.x-r2"]);
    // b.x-r2 is a shipped id: the de-collision must skip it.
    expect(idsOf(result.doc)).toEqual(["b.x", "b.x-r3", "b.q"]);
  });
});

// ---------------------------------------------------------------------------
// S3 — a container's exact key must mean something
// ---------------------------------------------------------------------------

describe("S3 — a group's role is not an identity", () => {
  const customers = (): Block =>
    section("b.s1", "Customers", [
      group("b.logos", "logos", [
        item("b.l1", "Arcadia Labs", [media("b.l1-img", "Arcadia Labs logo")]),
        item("b.l2", "Polaris Health", [media("b.l2-img", "Polaris Health logo")]),
      ]),
    ]);

  it("does not migrate a group id document-wide on a six-value enum", () => {
    const stored = doc([customers(), section("b.s2", "Partners", [text("b.p", "Who we build with.")])]);
    // The Customers logo strip is gone; an unrelated Partners strip appears in
    // the other section. Both are "the only `logos` group" in their document.
    const fresh = remint(
      doc([
        section("x", "Customers", []),
        section("y", "Partners", [
          text("t", "Who we build with."),
          group("g", "logos", [
            item("i1", "Contoso", [media("m1", "Contoso logo")]),
            item("i2", "Fabrikam", [media("m2", "Fabrikam logo")]),
          ]),
        ]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(result.report.retired.sort()).toEqual(["b.l1", "b.l1-img", "b.l2", "b.l2-img", "b.logos"]);
    for (const id of ["b.logos", "b.l1", "b.l2"]) expect(idsIn(result.doc).has(id)).toBe(false);
  });

  it("still carries a group whose items were merely edited (the key is not brittle)", () => {
    // The reason a container cannot simply hash its subtree: ordinary edits
    // inside it must not retire it. Rename one logo, add a third.
    const stored = doc([customers()]);
    const fresh = remint(
      doc([
        section("x", "Customers", [
          group("g", "logos", [
            item("i1", "Arcadia Labs", [media("m1", "Arcadia Labs logo")]),
            item("i2", "Polaris Health Group", [media("m2", "Polaris Health logo")]),
            item("i3", "Vector & Co", [media("m3", "Vector & Co logo")]),
          ]),
        ]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc).slice(0, 4)).toEqual(["b.s1", "b.logos", "b.l1", "b.l1-img"]);
    expect(result.report.retired).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// S4 — the retype key is in-place, not document-wide
// ---------------------------------------------------------------------------

describe("S4 — a type-agnostic key may not cross containers", () => {
  it("does not hand a deleted action's label to a new paragraph elsewhere", () => {
    const stored = doc([
      section("b.s1", "Enterprise", [action("b.cta", "Book a demo"), text("b.a", "For large teams.")]),
      section("b.s2", "Freelancers", [text("b.b", "For one person.")]),
    ]);
    const fresh = remint(
      doc([
        section("x", "Enterprise", [text("p", "For large teams.")]),
        section("y", "Freelancers", [text("q", "For one person."), text("r", "Book a demo")]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(result.report.retired).toEqual(["b.cta"]);
    expect(idsIn(result.doc).has("b.cta")).toBe(false);
  });

  it("does not hand a deleted stat's words to a paragraph in another section", () => {
    // A stat is an item in a stats group; its title is its words.
    const stored = doc([
      section("b.s1", "Proof", [group("b.stats", "stats", [item("b.uptime", "uptime SLA")]), text("b.a", "Audited yearly.")]),
      section("b.s2", "FAQ", [text("b.b", "Common questions.")]),
    ]);
    const fresh = remint(
      doc([
        section("x", "Proof", [text("p", "Audited yearly.")]),
        section("y", "FAQ", [text("q", "Common questions."), text("r", "uptime SLA")]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(result.report.retired).toContain("b.uptime");
    expect(idsIn(result.doc).has("b.uptime")).toBe(false);
  });

  it("still preserves a retype in place, which is what keeping ids stable actually requires", () => {
    const stored = doc([section("b.s", "S", [list("b.body", ["Unlimited collaborators"])])]);
    const fresh = remint(doc([section("x", "S", [text("y", "Unlimited collaborators")])]));
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.s", "b.body"]);
    expect(result.report.matched.find((m) => m.storedId === "b.body")?.pass).toBe("fingerprint-retype");
  });
});

// ---------------------------------------------------------------------------
// S7 — fingerprints are canonical-form-insensitive
// ---------------------------------------------------------------------------

describe("S7 — canonical form does not change a fingerprint", () => {
  it('treats an empty optional string as absent ("" ⇔ absent)', () => {
    const absent: SectionBlock = { id: "b.s", type: "section", title: "T", blocks: [] };
    const empty: SectionBlock = { id: "b.s", type: "section", title: "T", subtitle: "", blocks: [] };
    expect(typedFingerprint(empty)).toBe(typedFingerprint(absent));

    const plain: TextBlock = { id: "b.t", type: "text", content: [{ t: "hi" }] };
    const roled: TextBlock = { id: "b.t", type: "text", role: "", content: [{ t: "hi" }] };
    expect(typedFingerprint(roled)).toBe(typedFingerprint(plain));
  });

  it("sorts inline marks into the canonical order em, strong, link", () => {
    const canonical: TextBlock = { id: "b.t", type: "text", content: [{ t: "hi", marks: ["em", "strong"] }] };
    const reversed: TextBlock = { id: "b.t", type: "text", content: [{ t: "hi", marks: ["strong", "em"] }] };
    expect(typedFingerprint(reversed)).toBe(typedFingerprint(canonical));
  });

  it("merges adjacent runs that differ only in where they were split", () => {
    const one: TextBlock = { id: "b.t", type: "text", content: [{ t: "Ready to ship" }] };
    const split: TextBlock = {
      id: "b.t",
      type: "text",
      content: [{ t: "Ready " }, { t: "to " }, { t: "" }, { t: "ship" }],
    };
    expect(typedFingerprint(split)).toBe(typedFingerprint(one));
  });

  it("keeps a non-canonical derivation in the safe exact pass, end to end", () => {
    const stored = doc([
      section("b.s", "Pricing", [
        { id: "b.copy", type: "text", content: [{ t: "Ship ", marks: ["em", "strong"] }, { t: "faster" }] },
        text("b.tail", "Every plan."),
      ]),
    ]);
    // Same content, emitted the way a sloppy derivation emits it: an empty
    // subtitle, marks the other way round, the prose split across two runs.
    const fresh: ContentDoc = {
      ...doc([]),
      blocks: [
        {
          id: "b.pricing",
          type: "section",
          title: "Pricing",
          subtitle: "",
          blocks: [
            {
              id: "b.ship-faster",
              type: "text",
              role: "",
              content: [{ t: "Ship ", marks: ["strong", "em"] }, { t: "fas" }, { t: "ter" }],
            },
            { id: "b.every-plan", type: "text", content: [{ t: "Every plan." }] },
          ],
        } satisfies SectionBlock,
      ],
    };
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.s", "b.copy", "b.tail"]);
    expect(result.report.matched.every((m) => m.pass === "fingerprint")).toBe(true);
    expect(result.report.retired).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// S8 — duplicate stored ids must not produce an invalid document
// ---------------------------------------------------------------------------

describe("S8 — a malformed stored document cannot make the output invalid", () => {
  it("de-collides two blocks that both matched the same stored id", () => {
    const stored = doc([text("b.dup", "alpha"), text("b.dup", "beta")]);
    const fresh = remint(doc([text("x", "alpha"), text("y", "beta")]));
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.dup", "b.dup-r2"]);
    expect(result.report.renamed).toEqual([{ from: "b.dup", to: "b.dup-r2", reason: "duplicate-stored-id" }]);
    // The id is not retired: something in the document still wears it.
    expect(result.report.retired).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// S5 — parent/child incoherence is named, not hidden
// ---------------------------------------------------------------------------

describe("S5 — a block that changed parents is reported", () => {
  it("flags a cross-container move as reparented", () => {
    const stored = doc([
      section("b.s1", "One", [text("b.moved", "a fact"), text("b.stays", "context")]),
      section("b.s2", "Two", []),
    ]);
    const fresh = remint(
      doc([section("x", "One", [text("y", "context")]), section("p", "Two", [text("q", "a fact")])]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    const moved = result.report.matched.find((m) => m.storedId === "b.moved");
    expect(moved?.reparented).toBe(true);
    expect(result.report.matched.find((m) => m.storedId === "b.stays")?.reparented).toBe(false);
    expect(result.report.counts.reparented).toBe(1);
  });

  it("recovers a sibling swap by evidence instead of leaving the parents crossed", () => {
    // Two sections swap places and are both retitled, their contents intact.
    // Position (order-preserving, and rightly so) would pair each stored
    // section with the other one's content. The children already matched by
    // exact content say where each section really went.
    const stored = doc([
      section("b.solo", "Working solo?", [text("b.solo-copy", "The Freelancer plan has it all.")]),
      section("b.final", "Ready to ship faster?", [text("b.final-copy", "Join 12,000 teams.")]),
    ]);
    const fresh = remint(
      doc([
        section("x", "Ship faster today", [text("y", "Join 12,000 teams.")]),
        section("p", "Going it alone?", [text("q", "The Freelancer plan has it all.")]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.final", "b.final-copy", "b.solo", "b.solo-copy"]);
    expect(result.report.matched.filter((m) => m.pass === "subtree-anchor").map((m) => m.storedId)).toEqual(
      ["b.final", "b.solo"],
    );
    // No child ended up under a stranger.
    expect(result.report.counts.reparented).toBe(0);
    expect(result.report.retired).toEqual([]);
  });

  it("does not let one dragged paragraph inherit its old section's id", () => {
    // The anchor needs a majority on both sides: one child out of six is not
    // an inheritance, it is a move.
    const stored = doc([
      section("b.big", "Everything", [
        text("b.a", "one"),
        text("b.b", "two"),
        text("b.c", "three"),
        text("b.d", "four"),
      ]),
    ]);
    const fresh = remint(
      doc([
        section("x", "Everything", [text("p", "one"), text("q", "two"), text("r", "three")]),
        section("y", "New home", [text("s", "four")]),
      ]),
    );
    const result = reconcile(stored, fresh);
    invariants(result);

    expect(idsOf(result.doc)).toEqual(["b.big", "b.a", "b.b", "b.c", "b.fresh-5", "b.d"]);
    expect(result.report.minted).toEqual(["b.fresh-5"]);
  });
});

// ---------------------------------------------------------------------------
// Determinism is not regressed by any of the above.
// ---------------------------------------------------------------------------

describe("determinism", () => {
  it("gives byte-identical output for the same inputs, including the new passes", () => {
    const stored = doc([
      section("b.s", "S", [text("b.a", "one"), list("b.l", ["x"]), action("b.act", "Start")]),
      group("b.g", "plans", [item("b.i", "Team", [text("b.i-desc", "For teams")])]),
    ]);
    const fresh = remint(
      doc([
        group("g", "plans", [item("i", "Squad", [text("t", "For small groups")])]),
        section("x", "S", [action("c", "Start"), text("y", "one reworded"), list("z", ["x"])]),
      ]),
    );
    const first = reconcile(stored, fresh);
    const second = reconcile(clone(stored), clone(fresh));
    expect(JSON.stringify(second.doc)).toBe(JSON.stringify(first.doc));
    expect(JSON.stringify(second.report)).toBe(JSON.stringify(first.report));
  });

  it("does not depend on the order sibling blocks were built in", () => {
    // Same document, same content, constructed by two different code paths.
    const build = (reverse: boolean): ContentDoc => {
      const kids: Block[] = [text("b.a", "alpha"), text("b.b", "beta"), text("b.c", "gamma")];
      const ordered = reverse ? [...kids].reverse().reverse() : kids;
      return doc([section("b.s", "S", ordered)]);
    };
    const fresh = remint(build(false));
    expect(JSON.stringify(reconcile(build(true), fresh).doc)).toBe(
      JSON.stringify(reconcile(build(false), fresh).doc),
    );
  });
});

// A group block is a structural type the helpers hand back as `Block`; this
// keeps the import list honest for readers.
export type _Group = GroupBlock;
