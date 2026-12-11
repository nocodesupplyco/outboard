// Two people's edits to one entry, put together: each part takes the
// side that changed it, and only a part both changed differently conflicts.

import { describe, expect, it } from "vitest";
import { blocksOf, mergeDocs, mergeText } from "../src/overlay/merge.js";
import type { EntryDoc } from "../src/server/types.js";

const body = (...p: string[]) => p.join("\n\n") + "\n";

describe("mergeText", () => {
  const base = body("# Plans", "Our plans start at $10.", "Every plan has support.", "Cancel any time.");

  it("keeps both people's changes to different paragraphs", () => {
    const mine = body("# Plans", "Our plans start at $12.", "Every plan has support.", "Cancel any time.");
    const theirs = body("# Plans", "Our plans start at $10.", "Every plan has email support.", "Cancel any time.");
    expect(mergeText(base, mine, theirs)).toEqual({ text: body("# Plans", "Our plans start at $12.", "Every plan has email support.", "Cancel any time.") });
  });

  it("keeps a paragraph one side added beside the other's change", () => {
    const mine = body("# Plans", "Our plans start at $10.", "New: annual billing.", "Every plan has support.", "Cancel any time.");
    const theirs = body("# Plans", "Our plans start at $10.", "Every plan has support.", "Cancel whenever you like.");
    expect(mergeText(base, mine, theirs)).toEqual({ text: body("# Plans", "Our plans start at $10.", "New: annual billing.", "Every plan has support.", "Cancel whenever you like.") });
  });

  it("takes a paragraph one side removed", () => {
    const mine = body("# Plans", "Our plans start at $10.", "Cancel any time.");
    const theirs = body("# Pricing", "Our plans start at $10.", "Every plan has support.", "Cancel any time.");
    expect(mergeText(base, mine, theirs)).toEqual({ text: body("# Pricing", "Our plans start at $10.", "Cancel any time.") });
  });

  it("names the paragraph both changed differently", () => {
    const mine = body("# Plans", "Our plans start at $12.", "Every plan has support.", "Cancel any time.");
    const theirs = body("# Plans", "Our plans start at $9.", "Every plan has support.", "Cancel any time.");
    expect(mergeText(base, mine, theirs)).toEqual({ conflicts: ["“Our plans start at $10.”"] });
  });

  it("agrees when both made the same change", () => {
    const same = body("# Plans", "Our plans start at $12.", "Every plan has support.", "Cancel any time.");
    expect(mergeText(base, same, same)).toEqual({ text: same });
  });

  it("keeps a fenced code block with blank lines in it as one block", () => {
    expect(blocksOf("Intro\n\n```js\na()\n\nb()\n```\n\nOutro")).toEqual(["Intro", "```js\na()\n\nb()\n```", "Outro"]);
  });
});

describe("mergeDocs", () => {
  const page = (over: Partial<Extract<EntryDoc, { kind: "page" }>> = {}): EntryDoc => ({ kind: "page", title: "Pricing", description: "Plans for every team.", body: body("Intro.", "Details."), unsupported: [], path: "/pricing", ...over });

  it("merges a page's fields and its body", () => {
    const merged = mergeDocs(page(), page({ title: "Plans and pricing" }), page({ body: body("Intro.", "More details.") }));
    expect(merged).toEqual({ doc: page({ title: "Plans and pricing", body: body("Intro.", "More details.") }) });
  });

  it("names every part both changed", () => {
    const merged = mergeDocs(page(), page({ title: "A", body: body("Hi.", "Details.") }), page({ title: "B", body: body("Hello.", "Details.") }));
    expect(merged).toEqual({ conflicts: ["The title", "“Intro.”"] });
  });

  it("merges an entry's fields by path", () => {
    const f = (a: string, b: string): EntryDoc => ({ kind: "json", fields: [ { path: "name", label: "Name", value: a, editable: true }, { path: "role", label: "Role", value: b, editable: true } ] });
    expect(mergeDocs(f("Ana", "Design"), f("Ana Ruiz", "Design"), f("Ana", "Design lead"))).toEqual({ doc: f("Ana Ruiz", "Design lead") });
    expect(mergeDocs(f("Ana", "Design"), f("Ana R", "Design"), f("Ana Ruiz", "Design"))).toEqual({ conflicts: ["Name"] });
  });

  it("merges a claim's statement and value", () => {
    const c = (statement: string, value: string): EntryDoc => ({ kind: "claim", statement, value });
    expect(mergeDocs(c("Over 12,000 teams", "12,000+"), c("Over 12,000 teams", "13,000+"), c("More than 12,000 teams", "12,000+"))).toEqual({ doc: c("More than 12,000 teams", "13,000+") });
  });
});

describe("a list field merges as a whole", () => {
  const doc = (tags: string[], title = "T"): EntryDoc => ({ kind: "json", fields: [{ path: "title", label: "Title", value: title, editable: true }, { path: "tags", label: "Tags", value: tags.join(", "), editable: true, kind: "list", items: tags }] });
  it("takes the side that changed it, and refuses when both did", () => {
    const mine = mergeDocs(doc(["a"]), doc(["a", "b"]), doc(["a"], "New"));
    expect("doc" in mine && mine.doc).toEqual(doc(["a", "b"], "New"));
    const theirs = mergeDocs(doc(["a"]), doc(["a"], "Mine"), doc(["a", "c"]));
    expect("doc" in theirs && theirs.doc).toEqual(doc(["a", "c"], "Mine"));
    expect("conflicts" in mergeDocs(doc(["a"]), doc(["a", "b"]), doc(["a", "c"]))).toBe(true);
  });
});
