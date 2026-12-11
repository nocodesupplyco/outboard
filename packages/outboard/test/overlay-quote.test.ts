// @vitest-environment jsdom
// Comments on selected words: capturing a quote from a selection and
// finding the words again after the page changes.

import { describe, expect, it } from "vitest";
import { describeQuote, findQuote, quoteHost, quoteOf } from "../src/overlay/quote.js";

function select(root: Element, words: string, nth = 0): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    let i = n.data.indexOf(words);
    while (i !== -1) {
      if (seen++ === nth) {
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + words.length);
        return r;
      }
      i = n.data.indexOf(words, i + 1);
    }
  }
  throw new Error(`no "${words}"`);
}

describe("quotes", () => {
  it("captures the words, collapsed, with context either side", () => {
    document.body.innerHTML = `<main><p id="p">Plans   for
      every team, <em>billed</em> monthly.</p></main>`;
    const p = document.getElementById("p")!;
    const r = document.createRange();
    r.setStart(p.firstChild!, 6);
    r.setEnd(p.querySelector("em")!.firstChild!, 6);
    expect(quoteHost(r)).toBe(p);
    const q = quoteOf(r, p)!;
    expect(q.exact).toBe("for every team, billed");
    expect(q.prefix).toBe("Plans ");
    expect(q.suffix).toBe(" monthly.");
  });

  it("spans elements: the host is the nearest element holding the whole selection", () => {
    document.body.innerHTML = `<section id="s"><h2>Pro</h2><p>For growing teams</p></section>`;
    const s = document.getElementById("s")!;
    const r = document.createRange();
    r.setStart(s.querySelector("h2")!.firstChild!, 0);
    r.setEnd(s.querySelector("p")!.firstChild!, 3);
    expect(quoteHost(r)).toBe(s);
    expect(quoteOf(r, s)!.exact).toBe("ProFor");
  });

  it("returns null for a selection of only whitespace, and no host at the body", () => {
    document.body.innerHTML = `<p id="p">a   b</p>`;
    const p = document.getElementById("p")!;
    const r = document.createRange();
    r.setStart(p.firstChild!, 1);
    r.setEnd(p.firstChild!, 4);
    expect(quoteOf(r, p)).toBeNull();
    const all = document.createRange();
    all.selectNodeContents(document.body);
    expect(quoteHost(all)).toBeNull();
  });

  it("finds the same words again — the right one of several, by context", () => {
    document.body.innerHTML = `<div id="d"><p>Start free today.</p><p>Start   free with Pro.</p></div>`;
    const d = document.getElementById("d")!;
    const q = quoteOf(select(d, "Start", 1), d)!;
    expect(q.exact).toBe("Start");
    // The markup is reformatted; the words and their context are not.
    d.innerHTML = `<p>Start free
      today.</p>
      <p>Start free with <b>Pro</b>.</p>`;
    const found = findQuote(d, q)!;
    expect(found.toString()).toBe("Start");
    expect(found.startContainer.parentElement!.textContent).toContain("with");
  });

  it("finds words across element boundaries and returns null once they are gone", () => {
    document.body.innerHTML = `<p id="p">Billed <em>yearly</em> at $99</p>`;
    const p = document.getElementById("p")!;
    const r = document.createRange();
    r.setStart(p.firstChild!, 0);
    r.setEnd(p.querySelector("em")!.firstChild!, 6);
    const q = quoteOf(r, p)!;
    expect(q.exact).toBe("Billed yearly");
    expect(findQuote(p, q)!.toString()).toBe("Billed yearly");
    p.innerHTML = "Billed monthly at $99";
    expect(findQuote(p, q)).toBeNull();
  });

  it("describes a quote short enough for a label", () => {
    expect(describeQuote({ exact: "Plans for every team" })).toBe("“Plans for every team”");
    expect(describeQuote({ exact: "a ".repeat(40) }, 10).length).toBeLessThanOrEqual(12);
  });
});
