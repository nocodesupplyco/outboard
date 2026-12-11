import type { Block, ContentDoc, GroupBlock, ItemBlock, SectionBlock } from "@nocodesupplyco/outboard-schema";
import { describe, expect, it } from "vitest";
import { reconcile } from "../src/index.js";
import { type Edit, runEdit, table } from "./churn-harness.js";
import {
  clone,
  findBlock,
  idsOf,
  item,
  media,
  pricingFixture,
  remintSlug,
  runs,
  siblingsOf,
  text,
} from "./helpers.js";

/**
 * The compound-edit churn suite — the one that is allowed to fail.
 *
 * Two things separate it from the nine-edit suite:
 *
 * 1. **The fresh ids are derived slugs, not `b.fresh-N`.** A positional
 *    prefix makes a stored/fresh id collision impossible by construction,
 *    which quietly excuses the entire de-collision path — and the de-collision
 *    path is where a retired id was being handed to new content. Real
 *    derivation mints heading slugs, and `b.plans`, `b.faq`, `b.pricing…` are
 *    exactly what both documents produce.
 * 2. **The edits are compound.** One edit per test flatters a position-based
 *    matcher: a lone insert leaves every other block matching by content, so
 *    nothing ever reaches the fuzzy pass. Real sessions delete a paragraph
 *    *and* rewrite its neighbour, swap two sections *and* retitle them.
 *
 * The budget is per edit, not a sum. A sum lets one edit costing six hide
 * behind eight zeros.
 */
const BUDGET = 1;

const asSection = (doc: ContentDoc, id: string): SectionBlock => {
  const block = findBlock(doc, id);
  if (block.type !== "section") throw new Error(`${id} is not a section`);
  return block;
};
const asItem = (doc: ContentDoc, id: string): ItemBlock => {
  const block = findBlock(doc, id);
  if (block.type !== "item") throw new Error(`${id} is not an item`);
  return block;
};
const asGroup = (doc: ContentDoc, id: string): GroupBlock => {
  const block = findBlock(doc, id);
  if (block.type !== "group") throw new Error(`${id} is not a group`);
  return block;
};
const asText = (doc: ContentDoc, id: string): void => {
  const block = findBlock(doc, id);
  if (block.type !== "text") throw new Error(`${id} is not a text block`);
};

const reword = (doc: ContentDoc, id: string, content: string): void => {
  asText(doc, id);
  const block = findBlock(doc, id);
  if (block.type === "text") block.content = runs(content);
};

const remove = (doc: ContentDoc, id: string): void => {
  const { list, index } = siblingsOf(doc, id);
  list.splice(index, 1);
};

const EDITS: Edit[] = [
  {
    // 1. The S1 shape: a delete and a rewording in the SAME container, so
    //    position alone would shift every survivor by one slot.
    name: "delete a stat and reword the rest",
    apply: (doc) => {
      remove(doc, "b.stat-teams");
      const ship = findBlock(doc, "b.stat-ship");
      if (ship.type === "item") ship.title = "faster release cadence, measured quarterly";
      const uptime = findBlock(doc, "b.stat-uptime");
      if (uptime.type === "item") uptime.title = "uptime SLA on every Enterprise contract";
    },
  },
  {
    // 2. Insert at the FRONT of a container and rewrite two of its members.
    name: "insert an FAQ at the front and reword two",
    apply: (doc) => {
      const faq = asGroup(doc, "b.faq");
      faq.items.unshift(
        item("b.new-faq-discount", "Do you offer non-profit pricing?", [
          text("b.new-faq-discount-answer", "Yes — registered non-profits get 40% off any plan."),
        ]) as ItemBlock,
      );
      asItem(doc, "b.faq-security").title = "What about security and compliance?";
      reword(
        doc,
        "b.faq-security-answer",
        "We hold SOC 2 Type II. Enterprise adds SSO, SCIM, audit logs and a signed DPA.",
      );
      asItem(doc, "b.faq-switch").title = "Can I move between plans?";
    },
  },
  {
    // 3. Two sibling sections swap places and are both retitled. Position is
    //    order-preserving, so it can only pair each with the other's content;
    //    the children they still hold are what say where each one went.
    name: "swap two sections and retitle both",
    apply: (doc) => {
      const a = doc.blocks.findIndex((b) => b.id === "b.freelancer-cta");
      const b = doc.blocks.findIndex((b) => b.id === "b.final-cta");
      const first = doc.blocks[a];
      const second = doc.blocks[b];
      if (!first || !second) throw new Error("missing sections");
      doc.blocks[a] = second;
      doc.blocks[b] = first;
      asSection(doc, "b.freelancer-cta").title = "Going it alone?";
      asSection(doc, "b.final-cta").title = "Ship faster, starting today";
    },
  },
  {
    // 4. A block changes parent AND content in one go.
    name: "move a quote into a section and reword it",
    apply: (doc) => {
      const { list, index } = siblingsOf(doc, "b.testimonial");
      const [quote] = list.splice(index, 1);
      if (!quote || quote.type !== "quote") throw new Error("missing quote");
      quote.content = runs(
        "We retired four internal tools in a quarter. Releases finally have one source of truth.",
      );
      asSection(doc, "b.proof").blocks.push(quote);
    },
  },
  {
    // 5. Duplicate a block: two blocks now share a fingerprint.
    name: "duplicate an action",
    apply: (doc) => {
      const hero = asSection(doc, "b.hero");
      const cta = findBlock(doc, "b.hero-cta-start");
      if (cta.type !== "action") throw new Error("not an action");
      hero.blocks.push({ ...clone(cta), id: "b.new-hero-cta-repeat" });
    },
  },
  {
    // 6. A group changes its role — an edit to an existing block, so its ids
    //    must survive it.
    name: "change a group's role",
    apply: (doc) => {
      asGroup(doc, "b.social-proof").role = "testimonials";
    },
  },
  {
    // 7. Delete a group and write a different one with the same role in the
    //    same slot. Nothing distinguishes this from "rewrote it in place".
    name: "replace a logo group with a new one",
    apply: (doc) => {
      const index = doc.blocks.findIndex((b) => b.id === "b.social-proof");
      doc.blocks[index] = {
        id: "b.new-partners",
        type: "group",
        role: "logos",
        items: [
          item("b.new-logo-contoso", "Contoso", [media("b.new-logo-contoso-img", "Contoso logo")]),
          item("b.new-logo-fabrikam", "Fabrikam", [media("b.new-logo-fabrikam-img", "Fabrikam logo")]),
        ] as ItemBlock[],
      } satisfies GroupBlock;
    },
  },
  {
    // 8. The two ends of the page at once.
    name: "edit the first and last blocks together",
    apply: (doc) => {
      reword(
        doc,
        "b.hero-copy",
        "Over 12,000 teams plan and ship with Meridian, and every plan opens with a free trial.",
      );
      reword(doc, "b.final-cta-copy", "Join the teams already building on Meridian today.");
    },
  },
  {
    // 9. Rename a container and rewrite everything inside it. §3.5's flagship
    //    case, at section scale: the ids must survive, and nothing else may.
    name: "rename a section and rewrite its contents",
    apply: (doc) => {
      asSection(doc, "b.freelancer-cta").title = "Solo, for now";
      reword(
        doc,
        "b.freelancer-cta-copy",
        "One person, every capability — and an upgrade path that keeps your work.",
      );
      const action = findBlock(doc, "b.freelancer-cta-action");
      if (action.type === "action") action.label = "Try Freelancer free";
    },
  },
];

describe("compound-edit churn suite (slug-derived fresh ids)", () => {
  const rows = EDITS.map((edit) => runEdit(edit, remintSlug));

  it("prints the table", () => {
    // eslint-disable-next-line no-console
    console.log(table("compound-edit churn suite — slug-derived fresh ids", rows, BUDGET));
    expect(rows).toHaveLength(EDITS.length);
  });

  it("is not vacuous: the fresh ids are derived slugs that really do collide", () => {
    const stored = pricingFixture();
    const fresh = remintSlug(clone(stored));
    const freshIds = idsOf(fresh);
    const storedIds = new Set(idsOf(stored));
    expect(freshIds).not.toEqual(idsOf(stored));
    // Slug derivation independently arrives at ids the stored document owns —
    // which is what makes the reserved-id-space rule testable at all.
    expect(freshIds.filter((id) => storedIds.has(id)).length).toBeGreaterThan(0);
  });

  for (const row of rows) {
    it(`"${row.edit}" costs ${row.unintended} unintended id change(s)`, () => {
      expect(row.unintended, row.slipped.join("; ")).toBeLessThanOrEqual(BUDGET);
    });
  }

  it("never lets a retired id reappear, in any edit", () => {
    for (const edit of EDITS) {
      const stored = pricingFixture();
      const expected = clone(stored);
      edit.apply(expected);
      const { doc: out, report } = reconcile(stored, remintSlug(clone(expected)));
      const live = new Set(idsOf(out));
      for (const retired of report.retired) {
        expect(live.has(retired), `${edit.name}: ${retired} came back`).toBe(false);
      }
      expect(report.counts.matched + report.counts.minted + report.counts.unresolved).toBe(
        report.counts.fresh,
      );
    }
  });

  it("recovers the swapped-and-retitled sections by evidence, not by position", () => {
    const stored = pricingFixture();
    const expected = clone(stored);
    const edit = EDITS[2];
    if (!edit) throw new Error("missing edit");
    edit.apply(expected);
    const { doc: out, report } = reconcile(stored, remintSlug(clone(expected)));
    expect(idsOf(out)).toEqual(idsOf(expected));
    // Both sections keep their ids ON THEIR OWN CONTENT — the thing position
    // alone cannot do, since an order-preserving alignment can only pair each
    // with the other's slot.
    expect(findBlock(out, "b.freelancer-cta").type === "section").toBe(true);
    const solo = findBlock(out, "b.freelancer-cta");
    const final = findBlock(out, "b.final-cta");
    expect(solo.type === "section" && solo.blocks[0]?.id).toBe("b.freelancer-cta-copy");
    expect(final.type === "section" && final.blocks[0]?.id).toBe("b.final-cta-copy");
    // At least one of the two was recovered by evidence rather than by slot.
    const anchored = report.matched.filter((m) => m.pass === "subtree-anchor").map((m) => m.storedId);
    expect(anchored).toContain("b.freelancer-cta");
    expect(report.retired).toEqual([]);
  });

  it("names the one edit that carries an id onto content sharing nothing with it", () => {
    // Replacing a group in place, with the sibling count unchanged, is the
    // residual ambiguity: it is the same document as "renamed and rewrote it",
    // which §3.5 requires to keep its id. The reconciler carries it — and says
    // so, with `corroborated: false` and a similarity of zero, instead of
    // reporting a clean match.
    const stored = pricingFixture();
    const expected = clone(stored);
    const edit = EDITS[6];
    if (!edit) throw new Error("missing edit");
    edit.apply(expected);
    const { doc: out, report } = reconcile(stored, remintSlug(clone(expected)));

    const carriedOnto = report.matched.find((m) => m.storedId === "b.social-proof");
    expect(carriedOnto?.corroborated).toBe(false);
    expect(carriedOnto?.similarity).toBeLessThan(0.34);
    // Nothing BELOW it migrated: the four logos and their images retire.
    expect(report.retired.sort()).toEqual([
      "b.logo-arcadia",
      "b.logo-arcadia-img",
      "b.logo-bluewater",
      "b.logo-bluewater-img",
      "b.logo-polaris",
      "b.logo-polaris-img",
      "b.logo-vector",
      "b.logo-vector-img",
    ]);
    const ids = new Set(idsOf(out));
    for (const gone of report.retired) expect(ids.has(gone)).toBe(false);
  });
});

// Keeps the structural imports honest for readers of the edit list.
export type _Block = Block;
