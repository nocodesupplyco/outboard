// The editor's model: pure edits on blocks.
import { describe, expect, it } from "vitest";
import { type Block, caret, deleteRange, indent, inputRule, insertBlocks, insertText, joinBackward, picksAtom, removeAtom, setLink, splitBlock, toggleMark } from "../src/overlay/editor/model.js";

const p = (text: string, extra: Partial<Block> = {}): Block => ({ key: Math.random().toString(36), type: "p", runs: text ? [{ text }] : [], ...extra });
const li = (text: string, level = 0, list: "bullet" | "number" = "bullet"): Block => p(text, { type: "li", level, list });
const shape = (bs: Block[]) => bs.map((b) => [b.type, b.runs.map((r) => r.text).join(""), b.level ?? null]);

describe("splitBlock", () => {
  it("continues a list, steps an empty item out a level, then out of the list", () => {
    let r = splitBlock([li("a", 1)], caret({ b: 0, o: 1 }));
    expect(shape(r.blocks)).toEqual([["li", "a", 1], ["li", "", 1]]);
    r = splitBlock(r.blocks, r.sel);
    expect(shape(r.blocks)).toEqual([["li", "a", 1], ["li", "", 0]]);
    r = splitBlock(r.blocks, r.sel);
    expect(shape(r.blocks)).toEqual([["li", "a", 1], ["p", "", null]]);
  });
  it("turns Return at a heading's end into a paragraph, at its start into one above", () => {
    expect(shape(splitBlock([p("Title", { type: "h", level: 2 })], caret({ b: 0, o: 5 })).blocks)).toEqual([["h", "Title", 2], ["p", "", null]]);
    const r = splitBlock([p("Title", { type: "h", level: 2 })], caret({ b: 0, o: 0 }));
    expect(shape(r.blocks)).toEqual([["p", "", null], ["h", "Title", 2]]);
    expect(r.sel.focus).toEqual({ b: 1, o: 0 });
  });
});

describe("joining and deleting", () => {
  it("turns a heading into text before joining", () => {
    const r = joinBackward([p("a"), p("b", { type: "h", level: 2 })], 1);
    expect(shape(r.blocks)).toEqual([["p", "a", null], ["p", "b", null]]);
    expect(shape(joinBackward(r.blocks, 1).blocks)).toEqual([["p", "ab", null]]);
  });
  it("picks a divider before the caret, then removes it", () => {
    const blocks = [p("a"), { key: "x", type: "hr", runs: [] } as Block, p("b")];
    const r = joinBackward(blocks, 2);
    expect(r.blocks).toBe(blocks);
    expect(r.sel).toEqual(caret({ b: 1, o: 0 }));
    expect(picksAtom(r.blocks, r.sel)).toBe(true);
    const gone = removeAtom(r.blocks, 1, -1);
    expect(shape(gone.blocks)).toEqual([["p", "a", null], ["p", "b", null]]);
    expect(gone.sel).toEqual(caret({ b: 0, o: 1 }));
  });
  it("drops an empty line after a divider on the way to picking it, and types after a picked one", () => {
    const r = joinBackward([p("a"), { key: "x", type: "hr", runs: [] } as Block, p(""), p("b")], 2);
    expect(shape(r.blocks)).toEqual([["p", "a", null], ["hr", "", null], ["p", "b", null]]);
    expect(r.sel).toEqual(caret({ b: 1, o: 0 }));
    const t = insertText(r.blocks, r.sel, "x");
    expect(shape(t.blocks)).toEqual([["p", "a", null], ["hr", "", null], ["p", "x", null], ["p", "b", null]]);
    expect(t.sel).toEqual(caret({ b: 2, o: 1 }));
  });
  it("deletes across blocks, keeping the first block's kind", () => {
    const r = deleteRange([p("hello", { type: "h", level: 3 }), p("mid"), p("world")], { anchor: { b: 0, o: 2 }, focus: { b: 2, o: 3 } });
    expect(shape(r.blocks)).toEqual([["h", "held", 3]]);
  });
  it("stops before a block the range only reaches the start of: the heading under a deleted paragraph stays a heading", () => {
    const button: Block = { key: "btn", type: "button", runs: [], text: "Start free", target: "page.signup" };
    const blocks = [p("Title", { type: "h", level: 2 }), p("More than 12,000 teams"), button, p("How work moves", { type: "h", level: 2 }), p("Three stages")];
    const r = deleteRange(blocks, { anchor: { b: 1, o: 0 }, focus: { b: 3, o: 0 } });
    expect(shape(r.blocks)).toEqual([["h", "Title", 2], ["p", "", null], ["h", "How work moves", 2], ["p", "Three stages", null]]);
    expect(r.sel).toEqual(caret({ b: 1, o: 0 }));
    // Typing over it, or Return, leaves the heading as it was too.
    expect(shape(insertText(blocks, { anchor: { b: 1, o: 0 }, focus: { b: 3, o: 0 } }, "x").blocks)[2]).toEqual(["h", "How work moves", 2]);
  });
  it("still joins two blocks when only the line break between them is selected", () => {
    const r = deleteRange([p("ab"), p("cd", { type: "h", level: 2 })], { anchor: { b: 0, o: 2 }, focus: { b: 1, o: 0 } });
    expect(shape(r.blocks)).toEqual([["p", "abcd", null]]);
    expect(shape(joinBackward([p("ab"), p("cd")], 1).blocks)).toEqual([["p", "abcd", null]]);
  });
});

describe("marks and links", () => {
  it("toggles a mark over a selection, off when all of it has it", () => {
    const on = toggleMark([p("abcd")], { anchor: { b: 0, o: 1 }, focus: { b: 0, o: 3 } }, "strong");
    expect(on[0]!.runs).toEqual([{ text: "a" }, { text: "bc", marks: ["strong"] }, { text: "d" }]);
    expect(toggleMark(on, { anchor: { b: 0, o: 1 }, focus: { b: 0, o: 3 } }, "strong")[0]!.runs).toEqual([{ text: "abcd" }]);
  });
  it("changes a whole link from a caret inside it", () => {
    const b: Block = { key: "a", type: "p", runs: [{ text: "go " }, { text: "here", href: "a" }] };
    const r = setLink([b], caret({ b: 0, o: 5 }), "b");
    expect(r.blocks[0]!.runs).toEqual([{ text: "go " }, { text: "here", href: "b" }]);
    expect(setLink([b], caret({ b: 0, o: 5 }), null).blocks[0]!.runs).toEqual([{ text: "go here" }]);
  });
});

describe("typing shortcuts", () => {
  it("turns ## and - into blocks, --- into a divider", () => {
    expect(shape(inputRule([p("## ")], { b: 0, o: 3 })!.blocks)).toEqual([["h", "", 2]]);
    expect(shape(inputRule([p("- x")], { b: 0, o: 2 })!.blocks)).toEqual([["li", "x", 0]]);
    expect(inputRule([p("---")], { b: 0, o: 3 })!.blocks.map((b) => b.type)).toEqual(["hr", "p"]);
  });
  it("closes inline marks and leaves typing plain", () => {
    const r = inputRule([p("a **bold**")], { b: 0, o: 10 })!;
    expect(r.blocks[0]!.runs).toEqual([{ text: "a " }, { text: "bold", marks: ["strong"] }]);
    expect(r.sel.focus.o).toBe(6);
    expect(r.typing).toEqual({});
    expect(inputRule([p("see [docs](https://x.y)")], { b: 0, o: 23 })!.blocks[0]!.runs).toEqual([{ text: "see " }, { text: "docs", href: "https://x.y" }]);
  });
  it("leaves a lone star and snake_case alone", () => {
    expect(inputRule([p("2 * 3 *")], { b: 0, o: 7 })).toBeNull();
    expect(inputRule([p("snake_case_")], { b: 0, o: 11 })).toBeNull();
  });
});

describe("lists and insertion", () => {
  it("nests no deeper than one past the item above", () => {
    const r = indent([li("a"), li("b")], { anchor: { b: 1, o: 0 }, focus: { b: 1, o: 0 } }, 1)!;
    expect(shape(r)).toEqual([["li", "a", 0], ["li", "b", 1]]);
    expect(indent(r, { anchor: { b: 1, o: 0 }, focus: { b: 1, o: 0 } }, 1)).toBeNull();
  });
  it("splits the block around pasted blocks", () => {
    const r = insertBlocks([p("abcd")], caret({ b: 0, o: 2 }), [p("X", { type: "h", level: 2 })]);
    expect(shape(r.blocks)).toEqual([["p", "ab", null], ["h", "X", 2], ["p", "cd", null]]);
  });
});
