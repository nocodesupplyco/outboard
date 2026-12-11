// @vitest-environment jsdom
// Which lists the page lets Edit mode reorder: a group's items
// always, any other list only inside an element that says it follows the
// content; what moves is each block's own box in the row.

import { beforeAll, describe, expect, it } from "vitest";
import { findLists } from "../src/overlay/move.js";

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
