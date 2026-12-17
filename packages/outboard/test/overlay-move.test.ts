// @vitest-environment jsdom
// Which lists the page lets Edit mode reorder: a group's items
// always, any other list only inside an element that says it follows the
// content; what moves is each block's own box in the row.

import { beforeAll, describe, expect, it } from "vitest";
import { findLists, isAcross, nearestGap } from "../src/overlay/move.js";

beforeAll(() => {
  // jsdom lays nothing out: every element is drawn, in a column.
  Element.prototype.getClientRects = function () {
    return [{}] as unknown as DOMRectList;
  };
});

const lists = { "": ["b.hero", "b.cards", "b.close"], "b.cards": ["b.cards-group"], "b.cards-group": ["b.a", "b.b", "b.c"] };
const page = (marked: boolean) => {
  document.body.innerHTML = `
    <main><div ${marked ? 'data-outboard-order="pages/home"' : ""} style="display:contents">
      <section data-block="b.hero"><h1>Hi</h1><figure data-block="b.hero-shot"></figure></section>
      <section data-block="b.cards"><div data-block="b.cards-group"><div class="row">
        <div class="col"><div data-block="b.a"><h3>A</h3></div></div>
        <div class="col"><div data-block="b.b"><h3>B</h3></div></div>
        <div class="col"><div data-block="b.c"><h3>C</h3></div></div>
      </div></div></section>
      <section data-block="b.close"></section>
    </div></main>`;
  return document;
};

describe("findLists", () => {
  it("finds a group's items, each moving with its column", () => {
    const found = findLists(page(false), "pages/home", lists, (p) => p === "b.cards-group");
    expect(found.map((l) => l.parent)).toEqual(["b.cards-group"]);
    const cards = found[0]!;
    expect(cards.units.every((u) => u.classList.contains("col"))).toBe(true);
    expect(cards.units.map((u) => cards.ids.get(u))).toEqual(["b.a", "b.b", "b.c"]);
  });

  it("finds a page's sections only where the page says they follow the content", () => {
    const found = findLists(page(true), "pages/home", lists, (p) => p === "b.cards-group");
    expect(found.map((l) => l.parent).sort()).toEqual(["", "b.cards-group"]);
    expect(found.find((l) => l.parent === "")!.units.map((u) => u.getAttribute("data-block"))).toEqual(["b.hero", "b.cards", "b.close"]);
  });

  it("skips a list the page draws out of the content's order", () => {
    const doc = page(false);
    const row = doc.querySelector(".row")!;
    row.appendChild(row.firstElementChild!);
    expect(findLists(doc, "pages/home", lists, (p) => p === "b.cards-group")).toEqual([]);
  });
});

describe("nearestGap", () => {
  const box = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h });
  // Three sections of unequal height, stacked.
  const column = [box(0, 0, 800, 100), box(0, 100, 800, 600), box(0, 700, 800, 200)];
  // Three cards in a row with a 20px gutter, then one wrapped below.
  const row = [box(0, 0, 200, 150), box(220, 0, 200, 150), box(440, 0, 200, 150), box(0, 170, 200, 150)];

  it("tells a row from a column", () => {
    expect(isAcross(column)).toBe(false);
    expect(isAcross(row)).toBe(true);
  });

  it("picks the gap by distance, so a tall neighbour doesn't flip back and forth", () => {
    // Anywhere in the tall section's upper half, the gap above it; its lower half, the gap below.
    expect(nearestGap(column, false, 400, 150).index).toBe(1);
    expect(nearestGap(column, false, 400, 390).index).toBe(1);
    expect(nearestGap(column, false, 400, 410).index).toBe(2);
    expect(nearestGap(column, false, 400, 880)).toMatchObject({ index: 3, at: 900, lo: 0, hi: 800 });
    expect(nearestGap(column, false, 400, -50).index).toBe(0);
  });

  it("draws a row's line in the gutter, and keeps to the pointer's own row where the row wraps", () => {
    expect(nearestGap(row, true, 215, 60)).toMatchObject({ index: 1, at: 210, lo: 0, hi: 150 });
    expect(nearestGap(row, true, 630, 60).index).toBe(3);
    expect(nearestGap(row, true, 10, 250)).toMatchObject({ index: 3, lo: 170, hi: 320 });
    expect(nearestGap(row, true, 190, 250).index).toBe(4);
  });
});
