// @vitest-environment jsdom
// A comment on part of an element: the box dragged out, as fractions
// of the smallest element holding it, and back to pixels.

import { describe, expect, it } from "vitest";
import { areaBox, captureArea, containingElement, describeAnchor } from "../src/overlay/anchor.js";

/** jsdom lays nothing out: each element gets the box it's given. */
function box(el: Element, left: number, top: number, width: number, height: number): void {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

function page() {
  document.body.innerHTML = `<main><section id="steps"><h2>How work moves</h2><figure><img alt="Plan"></figure></section></main>`;
  const main = document.querySelector("main")!;
  const section = document.querySelector("section")!;
  const h2 = document.querySelector("h2")!;
  const img = document.querySelector("img")!;
  box(document.body, 0, 0, 1000, 2000);
  box(main, 0, 0, 1000, 2000);
  box(section, 100, 100, 800, 600);
  box(h2, 100, 100, 800, 60);
  box(document.querySelector("figure")!, 100, 200, 400, 300);
  box(img, 100, 200, 400, 300);
  return { main, section, h2, img };
}

describe("containingElement", () => {
  it("climbs from where the box starts to the smallest element holding all of it", () => {
    const { section, h2, img } = page();
    expect(containingElement(img, { left: 120, top: 220, right: 300, bottom: 400 })).toBe(img);
    expect(containingElement(h2, { left: 150, top: 120, right: 600, bottom: 400 })).toBe(section);
    expect(containingElement(img, { left: 50, top: 50, right: 960, bottom: 900 })).toBe(document.querySelector("main"));
  });

  it("is <body> when nothing smaller holds it", () => {
    const { img } = page();
    expect(containingElement(img, { left: 0, top: 0, right: 1200, bottom: 2400 })).toBe(document.body);
  });
});

describe("captureArea", () => {
  it("keeps the box as fractions of its element, the pin at its top-right corner", () => {
    const { section } = page();
    const a = captureArea(section, { left: 180, top: 160, right: 500, bottom: 460 });
    expect(a.selector).toBe("#steps");
    expect(a.area).toEqual({ x: 0.1, y: 0.1, w: 0.4, h: 0.5 });
    expect(a.offset).toEqual({ x: 0.5, y: 0.1 });
    expect(describeAnchor(a)).toBe("Area in section · “How work moves”");
  });

  it("finds the box again wherever the element is now", () => {
    expect(areaBox({ x: 0.1, y: 0.1, w: 0.4, h: 0.5 }, { left: 0, top: -50, width: 400, height: 300 })).toEqual({ left: 40, top: -20, right: 200, bottom: 130 });
  });
});
