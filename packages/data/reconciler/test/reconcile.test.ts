import type { Block, GroupBlock, ItemBlock } from "@nocodesupplyco/outboard-schema";
import { describe, expect, it } from "vitest";
import { reconcile, typedFingerprint, walk } from "../src/index.js";
import {
  action,
  clone,
  doc,
  findBlock,
  idsOf,
  list,
  plainText,
  pricingFixture,
  remint,
  section,
  text,
} from "./helpers.js";

/** id of the block at a pre-order position, for terse assertions. */
const at = (d: ReturnType<typeof doc>, i: number): string => idsOf(d)[i] ?? "";

describe("fingerprints", () => {
  it("ignore the id and the position", () => {
    const a = text("b.one", "Ship faster");
    const b = text("b.two", "Ship faster");
    expect(typedFingerprint(a)).toBe(typedFingerprint(b));
  });

  it("are stable under attribute key order", () => {
    const one: ItemBlock = { id: "b.a", type: "item", attrs: { price: "29", period: "mo" }, blocks: [] };
    const two: ItemBlock = { id: "b.b", type: "item", attrs: { period: "mo", price: "29" }, blocks: [] };
    expect(typedFingerprint(one)).toBe(typedFingerprint(two));
  });

  it("exclude a container's subtree, so editing a child cannot retire the parent", () => {
    const before = section("b.s", "Proof", [text("b.t", "one")]);
    const after = section("b.s", "Proof", [text("b.t", "one"), text("b.u", "two")]);
    expect(typedFingerprint(before)).toBe(typedFingerprint(after));
  });

  it("distinguish blocks that differ only in a mark", () => {
    const plain: Block = { id: "b.a", type: "text", content: [{ t: "hi" }] };
    const strong: Block = { id: "b.a", type: "text", content: [{ t: "hi", marks: ["strong"] }] };
    expect(typedFingerprint(plain)).not.toBe(typedFingerprint(strong));
  });
});

describe("pass 1 — exact content fingerprint", () => {
  it("survives reordering", () => {
    const stored = doc([text("b.a", "alpha"), text("b.b", "beta"), text("b.c", "gamma")]);
    const fresh = remint(doc([text("x", "gamma"), text("y", "alpha"), text("z", "beta")]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.c", "b.a", "b.b"]);
    expect(report.matched.every((m) => m.pass === "fingerprint")).toBe(true);
    expect(report.retired).toEqual([]);
  });

  it("survives indenting a block into a section (a cross-container move)", () => {
    const stored = doc([section("b.s", "Proof", []), text("b.loose", "a fact")]);
    const fresh = remint(doc([section("x", "Proof", [text("y", "a fact")])]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.loose"]);
    expect(report.retired).toEqual([]);
  });

  it("declines a document-scope match when the same content appears twice", () => {
    // Two identical actions in two different sections. Nothing distinguishes
    // them at document scope, so the tie is recorded rather than guessed.
    const stored = doc([
      section("b.s1", "One", [action("b.a1", "Start free")]),
      section("b.s2", "Two", [action("b.a2", "Start free")]),
    ]);
    const fresh = remint(
      doc([section("x", "One", [action("y", "Start free")]), section("p", "Two", [action("q", "Start free")])]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    // Resolved under the matched parents, in order — never across them.
    expect(idsOf(out)).toEqual(["b.s1", "b.a1", "b.s2", "b.a2"]);
    expect(report.matched.filter((m) => m.scope === "container").map((m) => m.storedId).sort()).toEqual([
      "b.a1",
      "b.a2",
    ]);
  });
});

describe("pass 2 — same-type nearest position", () => {
  it("survives rewording", () => {
    const stored = doc([section("b.s", "Proof", [text("b.t", "We ship weekly.")])]);
    const fresh = remint(doc([section("x", "Proof", [text("y", "We ship every week.")])]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.t"]);
    expect(report.matched.find((m) => m.storedId === "b.t")?.pass).toBe("nearest-position");
  });

  it("survives renaming a section while its children stay put", () => {
    const stored = doc([section("b.s", "Proof, not promises", [text("b.t", "one"), text("b.u", "two")])]);
    const fresh = remint(doc([section("x", "The numbers", [text("y", "one"), text("z", "two")])]));
    const { doc: out } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.t", "b.u"]);
  });

  it("survives rename and reword at the same time", () => {
    const stored = doc([
      section("b.s", "Proof, not promises", [
        text("b.t", "Teams ship 40% faster."),
        text("b.u", "Uptime is 99.99%."),
      ]),
    ]);
    // Every string on the page changed. Nothing matches by content at all.
    const fresh = remint(
      doc([
        section("x", "What the numbers say", [
          text("y", "Our customers ship two fifths quicker."),
          text("z", "We stay up 99.99% of the time."),
        ]),
      ]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.t", "b.u"]);
    expect(report.retired).toEqual([]);
    expect(report.matched.every((m) => m.pass === "nearest-position")).toBe(true);
  });

  it("is order preserving — matches never cross", () => {
    // Both paragraphs reworded AND swapped. A crossing match would be a
    // silent identity swap; the monotone alignment refuses to cross.
    const stored = doc([section("b.s", "S", [text("b.first", "AAA"), text("b.second", "BBB")])]);
    const fresh = remint(doc([section("x", "S", [text("y", "bbb!"), text("z", "aaa!")])]));
    const { doc: out } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.first", "b.second"]);
    const first = findBlock(out, "b.first");
    expect(plainText(first)).toBe("bbb!");
  });

  it("respects maxPositionDrift, reporting residue instead of reaching", () => {
    const stored = doc([section("b.s", "S", [text("b.a", "one"), text("b.b", "two")])]);
    // An image is inserted between them, so the reworded "two" drifts by one.
    const fresh = remint(
      doc([
        section("x", "S", [
          text("p", "one"),
          { id: "m", type: "media", intent: "illustration", alt: "A dashboard" },
          text("q", "two, rewritten"),
        ]),
      ]),
    );
    // Default: drift is unbounded, so the id follows the reworded paragraph.
    expect(idsOf(reconcile(stored, fresh).doc)).toEqual(["b.s", "b.a", "b.fresh-3", "b.b"]);
    // Tightened: the matcher refuses to reach, and says so.
    const tight = reconcile(stored, fresh, { maxPositionDrift: 0 });
    expect(idsOf(tight.doc)).toEqual(["b.s", "b.a", "b.fresh-3", "b.fresh-4"]);
    expect(tight.report.retired).toEqual(["b.b"]);
    expect(tight.report.unresolved).toEqual([
      {
        freshId: "b.fresh-4",
        finalId: "b.fresh-4",
        path: "blocks[0].blocks[2]",
        reason: "no-confident-candidate",
        candidates: ["b.b"],
      },
    ]);
  });
});

describe("id semantics under editing", () => {
  it("move / indent / reorder preserve the id", () => {
    const stored = doc([
      section("b.s1", "One", [text("b.moved", "a fact"), text("b.stays", "context")]),
      section("b.s2", "Two", []),
    ]);
    // Same block, now inside the other section, and the sections swapped.
    const fresh = remint(
      doc([
        section("q", "Two", [text("r", "a fact")]),
        section("x", "One", [text("y", "context")]),
      ]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s2", "b.moved", "b.s1", "b.stays"]);
    expect(report.retired).toEqual([]);
  });

  it("split keeps the id on the FIRST fragment and mints one for the second", () => {
    const stored = doc([section("b.s", "S", [text("b.copy", "Ready to ship faster? Start free today.")])]);
    const fresh = remint(
      doc([section("x", "S", [text("y", "Ready to ship faster?"), text("z", "Start free today.")])]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(at(out, 1)).toBe("b.copy");
    expect(plainText(findBlock(out, "b.copy"))).toBe("Ready to ship faster?");
    expect(at(out, 2)).not.toBe("b.copy");
    expect(report.minted).toContain(at(out, 2));
    expect(report.retired).toEqual([]);
  });

  it("merge keeps the surviving block's id and retires the other", () => {
    const stored = doc([
      section("b.s", "S", [text("b.first", "Ready to ship faster?"), text("b.second", "Start free today.")]),
    ]);
    const fresh = remint(
      doc([section("x", "S", [text("y", "Ready to ship faster? Start free today.")])]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.first"]);
    expect(report.retired).toEqual(["b.second"]);
  });

  it("retype (list -> text) preserves the id", () => {
    const stored = doc([section("b.s", "S", [list("b.body", ["Unlimited collaborators"])])]);
    const fresh = remint(doc([section("x", "S", [text("y", "Unlimited collaborators")])]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.body"]);
    expect(report.matched.find((m) => m.storedId === "b.body")?.pass).toBe("fingerprint-retype");
    expect(report.retired).toEqual([]);
  });

  it("retype preserves the id even when the block did not move alone", () => {
    // list -> text with an unrelated insert above it: the type-agnostic
    // fingerprint still finds it, and the new paragraph is minted.
    const stored = doc([section("b.s", "S", [list("b.body", ["one", "two"])])]);
    const fresh = remint(
      doc([section("x", "S", [text("n", "New intro"), text("y", "one\ntwo")])]),
    );
    const { doc: out } = reconcile(stored, fresh);
    expect(idsOf(out)[2]).toBe("b.body");
  });
});

describe("residue is reported, never guessed", () => {
  it("mints, rather than resolving, when nothing stored is going spare", () => {
    // Two stored paragraphs, three fresh ones. Two align; the third has no
    // stored paragraph left to be, so it is genuinely new content.
    const stored = doc([section("b.s", "S", [text("b.a", "alpha"), text("b.b", "beta")])]);
    const fresh = remint(
      doc([section("x", "S", [text("p", "alpha!"), text("q", "beta!"), text("r", "gamma!")])]),
    );
    const { doc: out, report } = reconcile(stored, fresh, { maxPositionDrift: 0 });
    expect(idsOf(out)).toEqual(["b.s", "b.a", "b.b", "b.fresh-4"]);
    expect(report.unresolved).toEqual([]);
    expect(report.minted).toEqual(["b.fresh-4"]);
  });

  it("reports an ambiguous fingerprint rather than picking one", () => {
    // Identical content twice under a container that itself did not survive:
    // there is no parent correspondence to disambiguate under.
    const stored = doc([
      section("b.s1", "One", [text("b.a", "Same words")]),
      section("b.s2", "Two", [text("b.b", "Same words")]),
    ]);
    const fresh = remint(doc([text("x", "Same words")]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.fresh-1"]);
    expect(report.unresolved).toHaveLength(1);
    expect(report.unresolved[0]?.reason).toBe("ambiguous-fingerprint");
    expect(report.unresolved[0]?.candidates).toEqual(["b.a", "b.b"]);
    expect(report.retired.sort()).toEqual(["b.a", "b.b", "b.s1", "b.s2"]);
  });

  it("reports retired stored ids so anchors can be pruned, not retargeted", () => {
    const stored = doc([section("b.s", "S", [text("b.gone", "removed"), text("b.kept", "kept")])]);
    const fresh = remint(doc([section("x", "S", [text("y", "kept")])]));
    const { report } = reconcile(stored, fresh);
    expect(report.retired).toEqual(["b.gone"]);
    expect(report.minted).toEqual([]);
  });

  it("counts add up: every fresh block is matched, minted, or unresolved", () => {
    const stored = doc([section("b.s", "S", [text("b.a", "one"), text("b.b", "two")])]);
    const fresh = remint(doc([section("x", "S", [text("p", "one"), text("q", "two point five"), text("r", "new")])]));
    const { report } = reconcile(stored, fresh);
    expect(report.counts.matched + report.counts.minted + report.counts.unresolved).toBe(
      report.counts.fresh,
    );
  });
});

describe("nesting", () => {
  it("a reordered section carries its whole subtree", () => {
    const stored = doc([
      section("b.s1", "One", [text("b.a", "alpha"), list("b.l", ["x", "y"])]),
      section("b.s2", "Two", [text("b.b", "beta")]),
    ]);
    const fresh = remint(
      doc([
        section("q", "Two", [text("r", "beta")]),
        section("x", "One", [text("y", "alpha"), list("z", ["x", "y"])]),
      ]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s2", "b.b", "b.s1", "b.a", "b.l"]);
    expect(report.retired).toEqual([]);
  });

  it("carries ids three levels down: group -> item -> block", () => {
    const group: GroupBlock = {
      id: "b.plans",
      type: "group",
      role: "plans",
      items: [
        { id: "b.p1", type: "item", title: "Team", blocks: [text("b.p1-desc", "For teams")] },
        { id: "b.p2", type: "item", title: "Enterprise", blocks: [text("b.p2-desc", "For big teams")] },
      ],
    };
    const stored = doc([group]);
    // Both item titles renamed and both descriptions reworded — nothing
    // matches by content, so every id must ride the nesting down.
    const freshGroup: GroupBlock = {
      id: "g",
      type: "group",
      role: "plans",
      items: [
        { id: "i1", type: "item", title: "Squad", blocks: [text("t1", "For small groups")] },
        { id: "i2", type: "item", title: "Org", blocks: [text("t2", "For whole companies")] },
      ],
    };
    const { doc: out, report } = reconcile(stored, remint(doc([freshGroup])));
    expect(idsOf(out)).toEqual(["b.plans", "b.p1", "b.p1-desc", "b.p2", "b.p2-desc"]);
    expect(report.retired).toEqual([]);
  });

  it("never slides an id across a container boundary onto different content", () => {
    // b.a is deleted from section One; an unrelated paragraph appears in
    // section Two at the same index. A document-wide nearest-position matcher
    // would hand b.a's id to it. This one must retire b.a instead.
    const stored = doc([
      section("b.s1", "One", [text("b.a", "The old fact")]),
      section("b.s2", "Two", [text("b.b", "Context")]),
    ]);
    const fresh = remint(
      doc([
        section("x", "One", []),
        section("p", "Two", [text("q", "Context"), text("r", "A brand new sentence")]),
      ]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(report.retired).toEqual(["b.a"]);
    expect(idsOf(out)).toEqual(["b.s1", "b.s2", "b.b", "b.fresh-4"]);
    // The new sentence did NOT inherit b.a.
    expect(out.blocks.flatMap((b) => idsOf(doc([b])))).not.toContain("b.a");
  });

  it("does not descend into a container that failed to match", () => {
    // The section became a group — a different container in the same slot, so
    // nothing corresponds. Its paragraph must NOT slide onto the item's
    // paragraph just because both sit first inside "the container here".
    const stored = doc([section("b.s", "One", [text("b.t", "The old fact")])]);
    const fresh = remint(
      doc([
        {
          id: "g",
          type: "group",
          role: "faq",
          items: [{ id: "i", type: "item", title: "One", blocks: [text("t", "A new answer")] }],
        } satisfies GroupBlock,
      ]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.fresh-1", "b.fresh-2", "b.fresh-3"]);
    expect(report.retired.sort()).toEqual(["b.s", "b.t"]);
    expect(report.matched).toEqual([]);
  });

  it("carries a container matched only by position, subtree and all", () => {
    // Same slot, same type, everything inside rewritten: nearest-position
    // holds the group, and the descent then holds its items.
    const stored = doc([
      {
        id: "b.g",
        type: "group",
        role: "logos",
        items: [{ id: "b.i", type: "item", title: "Arcadia", blocks: [] }],
      } satisfies GroupBlock,
    ]);
    const fresh = remint(
      doc([
        {
          id: "g",
          type: "group",
          role: "faq",
          items: [{ id: "i", type: "item", title: "Is there a trial?", blocks: [] }],
        } satisfies GroupBlock,
      ]),
    );
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.g", "b.i"]);
    expect(report.matched.every((m) => m.pass === "nearest-position")).toBe(true);
  });
});

describe("limits of position-only matching", () => {
  it("does NOT slide an id within a container when the earlier sibling is deleted", () => {
    // Delete the first paragraph and reword the second in place. Position says
    // the survivor is the first slot; the child count says a slot may have
    // shifted, so position is not trusted on its own and content decides. The
    // id follows its own content, and the deleted paragraph retires.
    //
    // The pre-correction behaviour — b.a landing on b.b's content, b.b retired
    // — was pinned here as an accepted limit. It was not a limit; it was the
    // head of a family of silent retargets (see test/defects.test.ts, S1).
    const stored = doc([section("b.s", "S", [text("b.a", "AAA"), text("b.b", "BBB")])]);
    const fresh = remint(doc([section("x", "S", [text("y", "BBB, rewritten")])]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.b"]);
    expect(plainText(findBlock(out, "b.b"))).toBe("BBB, rewritten");
    expect(report.retired).toEqual(["b.a"]);
    // Under a tightened drift the matcher refuses to reach at all, and the
    // paragraph is minted instead — cautious, and still never a retarget.
    expect(idsOf(reconcile(stored, fresh, { maxPositionDrift: 0 }).doc)).toEqual(["b.s", "b.fresh-2"]);
  });

  it("retires both rather than guessing when the survivor resembles neither", () => {
    // The floor's real job: with a changed child count and nothing to
    // corroborate a pairing, the correct outcome is a clean retirement.
    const stored = doc([section("b.s", "S", [text("b.a", "AAA"), text("b.b", "BBB")])]);
    const fresh = remint(doc([section("x", "S", [text("y", "CCC")])]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.fresh-2"]);
    expect(report.retired).toEqual(["b.a", "b.b"]);
    expect(report.unresolved[0]?.reason).toBe("no-confident-candidate");
  });

  it("REMAINS ambiguous when a block is replaced in place and nothing else moves", () => {
    // The residual limit, stated exactly. Same slot, same sibling count,
    // everything about the block different: "I rewrote this section" and "I
    // deleted it and wrote another" are the same document. §3.5 requires the
    // first reading (rename + reword must survive), so the id is carried — but
    // the match is flagged uncorroborated with a similarity of 0, so a caller
    // can see the risk instead of being told nothing happened.
    const stored = doc([section("b.s", "Customers", [text("b.t", "Arcadia and Polaris trust us.")])]);
    const fresh = remint(doc([section("x", "Partners", [text("y", "Contoso and Fabrikam build with us.")])]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s", "b.t"]);
    expect(report.matched.every((m) => !m.corroborated)).toBe(true);
    // Similarity is recorded even where it was not required, so "carried on
    // position, resembling nothing" is a visible state. (It is not a floor
    // check: two unrelated short sentences still share their function words,
    // which is exactly why the floor is a backstop and not the main defence.)
    expect(report.matched.every((m) => (m.similarity ?? 1) < 0.4)).toBe(true);
    expect(report.counts.positionOnly).toBe(2);
  });

  it("does NOT slide when the deletion and the rewording are in different containers", () => {
    // The same shape, one container apart: scoping catches it (see the
    // "never slides an id across a container boundary" test above).
    const stored = doc([
      section("b.s1", "One", [text("b.a", "AAA")]),
      section("b.s2", "Two", [text("b.b", "BBB")]),
    ]);
    const fresh = remint(doc([section("p", "Two", [text("q", "BBB, rewritten")])]));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(["b.s2", "b.b"]);
    expect(report.retired.sort()).toEqual(["b.a", "b.s1"]);
  });
});

describe("mechanics", () => {
  it("is deterministic — the same inputs give byte-identical output", () => {
    const stored = doc([
      section("b.s", "S", [text("b.a", "one"), list("b.l", ["x"]), action("b.act", "Start")]),
    ]);
    const fresh = remint(doc([section("x", "S", [action("c", "Start"), text("y", "one!"), list("z", ["x"])])]));
    const first = reconcile(stored, fresh);
    const second = reconcile(clone(stored), clone(fresh));
    expect(JSON.stringify(second.doc)).toBe(JSON.stringify(first.doc));
    expect(JSON.stringify(second.report)).toBe(JSON.stringify(first.report));
  });

  it("changes nothing but ids", () => {
    const stored = doc([section("b.s", "S", [text("b.a", "one")])]);
    const fresh = remint(doc([section("x", "S", [text("y", "one reworded")])]));
    const { doc: out } = reconcile(stored, fresh);
    const strip = (d: typeof out): string =>
      JSON.stringify(d, (key, value) => (key === "id" && typeof value === "string" && value.startsWith("b.") ? "?" : value));
    expect(strip(out)).toBe(strip(fresh));
  });

  it("de-collides a fresh id that happens to equal a carried-over stored id", () => {
    // The fresh doc arrived using the literal id `b.a` for different content.
    const stored = doc([text("b.a", "alpha"), text("b.b", "beta")]);
    const fresh = doc([text("b.z", "alpha"), text("b.a", "something new entirely")]);
    const { doc: out, report } = reconcile(stored, fresh, { maxPositionDrift: 0 });
    expect(idsOf(out)[0]).toBe("b.a");
    expect(idsOf(out)[1]).toBe("b.b");
    expect(report.renamed).toEqual([]);
    // Now force the collision: nothing for `b.a` (fresh) to match.
    const fresh2 = doc([text("b.z", "alpha"), text("b.a", "brand new"), text("b.q", "also new")]);
    const { doc: out2, report: report2 } = reconcile(
      doc([text("b.a", "alpha")]),
      fresh2,
      { maxPositionDrift: 0 },
    );
    expect(idsOf(out2)[0]).toBe("b.a");
    expect(report2.renamed).toEqual([{ from: "b.a", to: "b.a-r2", reason: "collision" }]);
    expect(idsOf(out2)).toEqual(["b.a", "b.a-r2", "b.q"]);
  });

  it("handles an empty stored document (everything is minted)", () => {
    const fresh = remint(doc([text("x", "hello")]));
    const { report } = reconcile(doc([]), fresh);
    expect(report.counts).toMatchObject({ stored: 0, fresh: 1, matched: 0, minted: 1, retired: 0 });
  });

  it("walks group items and section blocks alike", () => {
    const stored = doc([
      {
        id: "b.g",
        type: "group",
        role: "faq",
        items: [{ id: "b.i", type: "item", title: "Q", blocks: [text("b.t", "A")] }],
      } satisfies GroupBlock,
    ]);
    expect(walk(stored).nodes.map((n) => n.path)).toEqual([
      "blocks[0]",
      "blocks[0].items[0]",
      "blocks[0].items[0].blocks[0]",
    ]);
  });
});

describe("the fixture corpus", () => {
  it("is a fixed point: re-derived with fresh ids and unchanged content, every id comes back", () => {
    const stored = pricingFixture();
    const fresh = remint(clone(stored));
    const { doc: out, report } = reconcile(stored, fresh);
    expect(idsOf(out)).toEqual(idsOf(stored));
    expect(report.retired).toEqual([]);
    expect(report.minted).toEqual([]);
    expect(report.unresolved).toEqual([]);
  });

  it("has no duplicate ids after reconciliation", () => {
    const stored = pricingFixture();
    const fresh = remint(clone(stored));
    const ids = idsOf(reconcile(stored, fresh).doc);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
