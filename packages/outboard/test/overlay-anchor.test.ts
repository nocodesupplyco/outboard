// @vitest-environment jsdom
// The overlay's anchors: selector building, capture and re-anchoring, in jsdom.

import { beforeEach, describe, expect, it } from "vitest";
import { blockOf, buildSelector, captureAnchor, cssEscape, describeElement, fieldOf, fingerprint, resolveAnchor, sourceOf } from "../src/overlay/anchor.js";

function page(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

const PRICING = `
  <header><nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav></header>
  <main>
    <section><h2>Intro</h2><p>Hello</p></section>
    <section data-astro-source-file="src/pages/pricing.astro" data-astro-source-loc="40:3">
      <h2 class="k-section__title astro-x7f2ab">Plans for every team</h2>
      <article><h3>Team</h3><p>$49</p></article>
      <article><h3 data-outboard-field="pages/pricing#b.plan-pro.title" data-outboard-src="apps/site/src/Card.astro:8:48">Pro</h3><p>$99</p></article>
    </section>
  </main>`;

describe("buildSelector", () => {
  beforeEach(() => {
    page(PRICING);
  });

  it("builds a unique child path with nth-of-type where siblings share a tag", () => {
    const h2 = document.querySelectorAll("h2")[1]!;
    const sel = buildSelector(h2);
    expect(document.querySelectorAll(sel)).toHaveLength(1);
    expect(document.querySelector(sel)).toBe(h2);
    expect(sel).toContain("section:nth-of-type(2)");
    expect(sel).not.toContain("astro-x7f2ab");
  });

  it("prefers a stable attribute on the element", () => {
    const pro = document.querySelector("[data-outboard-field]")!;
    expect(buildSelector(pro)).toBe('h3[data-outboard-field="pages/pricing#b.plan-pro.title"]');
  });

  it("anchors on an ancestor's stable id and skips generated ids", () => {
    page(`<div id="pricing"><p>a</p><p>b</p></div><div id="astro-abc123"><span>x</span><span>y</span></div>`);
    const b = document.querySelectorAll("#pricing p")[1]!;
    expect(buildSelector(b)).toBe("#pricing > p:nth-of-type(2)");
    const y = document.querySelectorAll("span")[1]!;
    const sel = buildSelector(y);
    expect(sel).not.toContain("astro-abc123");
    expect(document.querySelector(sel)).toBe(y);
  });

  it("is unique for every element of a page", () => {
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const sel = buildSelector(el);
      expect(document.querySelectorAll(sel), sel).toHaveLength(1);
      expect(document.querySelector(sel), sel).toBe(el);
    }
  });
});

describe("cssEscape", () => {
  it("escapes what an id can hold", () => {
    expect(cssEscape("a.b")).toBe("a\\.b");
    expect(cssEscape("1st")).toBe("\\31 st");
    expect(cssEscape("plain-id_2")).toBe("plain-id_2");
  });
});

describe("capture", () => {
  beforeEach(() => {
    page(PRICING);
  });

  it("reads source and field annotations, nearest first", () => {
    const h2 = document.querySelectorAll("h2")[1]!;
    expect(sourceOf(h2)).toEqual({ file: "src/pages/pricing.astro", line: 40, column: 3 });
    const pro = document.querySelector("[data-outboard-field]")!;
    // data-outboard-src wins, parsed from the right
    expect(sourceOf(pro)).toEqual({ file: "apps/site/src/Card.astro", line: 8, column: 48 });
    expect(fieldOf(pro)).toEqual({ entry: "pages/pricing", path: "b.plan-pro.title" });
    expect(fieldOf(h2)).toBeUndefined();
  });

  it("names the block a frame with no field is, by the entry its own fields name", () => {
    document.body.innerHTML = `<main><div data-block="b.proof-ship" class="k-stat"><span class="num">2×</span><p data-outboard-field="pages/home#b.proof-ship.title">faster</p></div><div data-block="b.bare"><i>x</i></div></main>`;
    const frame = document.querySelector(".k-stat")!;
    expect(blockOf(frame)).toEqual({ entry: "pages/home", id: "b.proof-ship" });
    expect(blockOf(document.querySelector(".num")!)).toEqual({ entry: "pages/home", id: "b.proof-ship" });
    expect(captureAnchor(document.querySelector(".num")!, 0, 0).block).toEqual({ entry: "pages/home", id: "b.proof-ship" });
    // A field's own pin keeps to the field, and a block that names no entry is left out.
    const field = captureAnchor(document.querySelector("p")!, 0, 0);
    expect(field.field).toEqual({ entry: "pages/home", path: "b.proof-ship.title" });
    expect(field.block).toBeUndefined();
    expect(blockOf(document.querySelector("i")!)).toBeUndefined();
  });

  it("parses a source file that holds colons", () => {
    page(`<p data-outboard-src="C:/site/a.astro:12:5">x</p>`);
    expect(sourceOf(document.querySelector("p")!)).toEqual({ file: "C:/site/a.astro", line: 12, column: 5 });
  });

  it("records selector, text, tag, classes and the click offset as fractions", () => {
    const h2 = document.querySelectorAll("h2")[1]!;
    h2.getBoundingClientRect = () => ({ left: 100, top: 200, width: 400, height: 40, right: 500, bottom: 240, x: 100, y: 200, toJSON() {} }) as DOMRect;
    const a = captureAnchor(h2, 200, 230);
    expect(a.offset).toEqual({ x: 0.25, y: 0.75 });
    expect(a.text).toBe("Plans for every team");
    expect(a.tag).toBe("h2");
    expect(a.classes).toEqual(["k-section__title"]);
    expect(document.querySelector(a.selector)).toBe(h2);
  });

  it("flattens whitespace in the fingerprint and labels elements", () => {
    page(`<p>  Bread   worth\n getting up </p>`);
    const p = document.querySelector("p")!;
    expect(fingerprint(p)).toBe("Bread worth getting up");
    expect(describeElement(p)).toBe("p · “Bread worth getting up”");
  });
});

describe("resolveAnchor", () => {
  it("finds the element by its selector", () => {
    page(PRICING);
    const h2 = document.querySelectorAll("h2")[1]!;
    const a = captureAnchor(h2, 0, 0);
    expect(resolveAnchor(a, document)).toEqual({ el: h2, by: "selector" });
  });

  it("falls back to the text when the layout moved the element", () => {
    page(PRICING);
    const a = captureAnchor(document.querySelectorAll("h2")[1]!, 0, 0);
    // A new section lands first: the old path now points at the wrong element.
    page(PRICING.replace("<main>", "<main><section><h2>Announcement</h2></section>"));
    const found = resolveAnchor(a, document);
    expect(found?.by).toBe("text");
    expect(found?.el.textContent).toBe("Plans for every team");
  });

  it("keeps the selector's element when only its words changed", () => {
    page(PRICING);
    const a = captureAnchor(document.querySelectorAll("h2")[1]!, 0, 0);
    page(PRICING.replace("Plans for every team", "Plans that grow with you"));
    const found = resolveAnchor(a, document);
    expect(found?.by).toBe("selector");
    expect(found?.el.textContent).toBe("Plans that grow with you");
  });

  it("falls back to the source location", () => {
    page(`<main><div><p data-outboard-src="src/A.astro:3:1">One</p></div></main>`);
    const a = captureAnchor(document.querySelector("p")!, 0, 0);
    page(`<main><section><span>new</span><p data-outboard-src="src/A.astro:3:1">Changed words</p></section></main>`);
    const found = resolveAnchor(a, document);
    expect(found?.by).toBe("source");
    expect(found?.el.textContent).toBe("Changed words");
  });

  it("returns null for an orphan", () => {
    page(PRICING);
    const a = captureAnchor(document.querySelectorAll("h3")[0]!, 0, 0);
    page(`<main><p>Nothing like it</p></main>`);
    expect(resolveAnchor(a, document)).toBeNull();
  });
});
