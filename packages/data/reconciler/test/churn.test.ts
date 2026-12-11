import type { ContentDoc } from "@nocodesupplyco/outboard-schema";
import { describe, expect, it } from "vitest";
import { reconcile } from "../src/index.js";
import { type Edit, type Reminter, runEdit, table } from "./churn-harness.js";
import {
  clone,
  findBlock,
  idsOf,
  pricingFixture,
  remint,
  remintSlug,
  runs,
  siblingsOf,
  text,
} from "./helpers.js";

/**
 * The nine-edit churn suite (step 1's exit condition).
 *
 * Nine single edits to the pricing fixture, each re-minted before reconciling.
 * See `churn-harness.ts` for what is measured and why.
 *
 * Exit condition: ≤ 1 unintended id change PER EDIT — a per-edit budget, not a
 * sum, because a sum lets one edit costing six hide behind eight zeros. The
 * suite also runs under two different id derivations: `b.fresh-N`, which can
 * never collide with a stored id, and heading slugs, which collide constantly.
 */
const BUDGET = 1;

const asSection = (doc: ContentDoc, id: string) => {
  const block = findBlock(doc, id);
  if (block.type !== "section") throw new Error(`${id} is not a section`);
  return block;
};
const asItem = (doc: ContentDoc, id: string) => {
  const block = findBlock(doc, id);
  if (block.type !== "item") throw new Error(`${id} is not an item`);
  return block;
};
const asText = (doc: ContentDoc, id: string) => {
  const block = findBlock(doc, id);
  if (block.type !== "text") throw new Error(`${id} is not a text block`);
  return block;
};
const asList = (doc: ContentDoc, id: string) => {
  const block = findBlock(doc, id);
  if (block.type !== "list") throw new Error(`${id} is not a list`);
  return block;
};

const EDITS: Edit[] = [
  {
    // 1. Insert — a new paragraph under the hero.
    name: "insert a paragraph",
    apply: (doc) => {
      const hero = asSection(doc, "b.hero");
      hero.blocks.splice(1, 0, text("b.new-hero-note", "All prices are in USD, billed monthly."));
    },
  },
  {
    // 2. Reorder — the FAQ moves above the logo strip.
    name: "reorder two top-level blocks",
    apply: (doc) => {
      const from = doc.blocks.findIndex((b) => b.id === "b.faq");
      const [faq] = doc.blocks.splice(from, 1);
      const to = doc.blocks.findIndex((b) => b.id === "b.social-proof");
      if (faq) doc.blocks.splice(to, 0, faq);
    },
  },
  {
    // 3. Rename a section — the edit measured at 10 of 46 ids lost
    //    without a reconciler.
    name: "rename a section",
    apply: (doc) => {
      asSection(doc, "b.proof").title = "The numbers behind that";
    },
  },
  {
    // 4. Add a bullet to a plan's feature list.
    name: "add a bullet",
    apply: (doc) => {
      asList(doc, "b.plan-team-features").items.push(runs("Guided onboarding"));
    },
  },
  {
    // 5. Reword a paragraph, claim bindings and all.
    name: "reword a paragraph",
    apply: (doc) => {
      asText(doc, "b.hero-copy").content = [
        { t: "Over 12,000 teams", marks: ["strong"], claimRef: "claim.teams-12k" },
        { t: " build and ship with Meridian, and every plan opens with a " },
        { t: "14-day free trial — no credit card required", claimRef: "claim.no-card-trial" },
        { t: "." },
      ];
    },
  },
  {
    // 6. Rename an item — an FAQ question rephrased.
    name: "rename an item",
    apply: (doc) => {
      asItem(doc, "b.faq-trial").title = "Do you offer a free trial?";
    },
  },
  {
    // 7. Rename AND reword the same item at once — called out separately
    //    as the case that must survive.
    name: "rename and reword together",
    apply: (doc) => {
      const plan = asItem(doc, "b.plan-enterprise");
      plan.title = "Enterprise Plus";
      asText(doc, "b.plan-enterprise-desc").content = runs(
        "Governance, procurement, and support for organisations that need every control.",
      );
    },
  },
  {
    // 8. Split a paragraph in two (the id stays on the first fragment).
    name: "split a paragraph",
    apply: (doc) => {
      const copy = asText(doc, "b.final-cta-copy");
      const { list, index } = siblingsOf(doc, "b.final-cta-copy");
      copy.content = [
        { t: "Join the " },
        { t: "12,000+ teams", claimRef: "claim.teams-12k" },
        { t: " already building on Meridian." },
      ];
      list.splice(index + 1, 0, text("b.new-final-cta-tail", "It takes about two minutes to start."));
    },
  },
  {
    // 9. Drag a block into a section — a cross-container move.
    name: "move a block into another section",
    apply: (doc) => {
      const { list, index } = siblingsOf(doc, "b.testimonial");
      const [quote] = list.splice(index, 1);
      if (quote) asSection(doc, "b.proof").blocks.push(quote);
    },
  },
];

const SUITES: Array<{ name: string; remint: Reminter }> = [
  { name: "positional fresh ids (b.fresh-N)", remint },
  { name: "slug-derived fresh ids", remint: remintSlug },
];

for (const suite of SUITES) {
  describe(`nine-edit churn suite over fixtures/corpus/pages/pricing — ${suite.name}`, () => {
    const rows = EDITS.map((edit) => runEdit(edit, suite.remint));

    it("prints the table", () => {
      // eslint-disable-next-line no-console
      console.log(
        table(`nine-edit churn suite — pricing/content.json, ${suite.name}`, rows, BUDGET),
      );
      expect(rows).toHaveLength(9);
    });

    for (const row of rows) {
      it(`"${row.edit}" costs ${row.unintended} unintended id change(s)`, () => {
        expect(row.unintended, row.slipped.join("; ")).toBeLessThanOrEqual(BUDGET);
      });
    }

    it("never resolves a block it is not confident about", () => {
      // Across all nine edits, every fresh block is either matched, cleanly
      // minted, or listed as residue — never silently handed a stored id, and
      // never wearing an id the report also calls retired.
      for (const edit of EDITS) {
        const stored = pricingFixture();
        const expected = clone(stored);
        edit.apply(expected);
        const { doc: out, report } = reconcile(stored, suite.remint(clone(expected)));
        expect(report.counts.matched + report.counts.minted + report.counts.unresolved).toBe(
          report.counts.fresh,
        );
        const storedIds = new Set(idsOf(stored));
        for (const record of report.unresolved) {
          expect(storedIds.has(record.finalId)).toBe(false);
        }
        const live = new Set(idsOf(out));
        for (const gone of report.retired) expect(live.has(gone)).toBe(false);
      }
    });
  });
}

describe("nine-edit churn suite — invariants", () => {
  it("is not vacuous: the fresh documents really do arrive with re-minted ids", () => {
    const stored = pricingFixture();
    const fresh = remint(clone(stored));
    expect(idsOf(fresh).every((id) => id.startsWith("b.fresh-"))).toBe(true);
    expect(idsOf(fresh)).not.toEqual(idsOf(stored));
  });

  it("rename + reword simultaneously survives (called out separately)", () => {
    const stored = pricingFixture();
    const expected = clone(stored);
    const edit = EDITS[6];
    if (!edit) throw new Error("missing edit");
    edit.apply(expected);
    const { doc: reconciled, report } = reconcile(stored, remint(clone(expected)));

    expect(idsOf(reconciled)).toEqual(idsOf(expected));
    expect(report.retired).toEqual([]);
    expect(report.unresolved).toEqual([]);
    // And the ids landed on the rewritten content, not on a neighbour.
    const plan = findBlock(reconciled, "b.plan-enterprise");
    expect(plan.type === "item" && plan.title).toBe("Enterprise Plus");
    const desc = findBlock(reconciled, "b.plan-enterprise-desc");
    expect(desc.type === "text" && desc.content[0]?.t).toContain("Governance");
  });
});
