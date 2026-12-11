// @vitest-environment jsdom
// A saved change shown on the page at once: a claim wherever the
// page shows it, an entry's field wherever it is rendered; what can't be
// swapped word for word waits for its build.

import { beforeEach, describe, expect, it } from "vitest";
import { echoField, fieldWords, showSaved } from "../src/overlay/inplace.js";

beforeEach(() => {
  document.body.innerHTML = `
    <div class="k-stat" data-claim="claim.teams-12k">
      <div class="h2" data-outboard-field="pages/pricing#b.stat-teams.attrs.value">12,000+</div>
      <p data-outboard-field="pages/pricing#b.stat-teams.title">teams building on Meridian</p>
    </div>
    <p>Join the <span data-claim="claim.teams-12k">12,000+ teams</span> already building.</p>
    <figure data-claim="claim.teams-12k"><blockquote>More than 12,000 teams use Meridian</blockquote></figure>
    <small data-outboard-field="footer#copyright">© 2026 Meridian</small>
    <span data-outboard-field="footer#copyright">© 2026 Meridian</span>
    <h2 data-outboard-field="footer#tagline">Plan, <em>build</em>, ship</h2>`;
});

describe("showSaved", () => {
  it("swaps a claim's value, statement and figure wherever the page shows them", () => {
    const before = { kind: "claim" as const, statement: "More than 12,000 teams use Meridian", value: "12,000+" };
    const after = { kind: "claim" as const, statement: "More than 10,000 teams use Meridian", value: "10,000+" };
    expect(showSaved("claim.teams-12k", before, after)).toBe(true);
    expect(document.querySelector(".h2")!.textContent).toBe("10,000+");
    expect(document.querySelector("figure blockquote")!.textContent).toBe("More than 10,000 teams use Meridian");
    // A sentence citing it gets its new figure, as the save carried it.
    expect(document.querySelector("p span")!.textContent).toBe("10,000+ teams");
  });

  it("swaps an entry's field everywhere it is rendered as plain words", () => {
    const f = (value: string) => ({ kind: "json" as const, fields: [{ path: "copyright", label: "Copyright", value, editable: true }] });
    expect(showSaved("footer", f("© 2026 Meridian"), f("© 2026 Meridian Inc."))).toBe(true);
    expect(Array.from(document.querySelectorAll('[data-outboard-field="footer#copyright"]')).map((e) => e.textContent)).toEqual(["© 2026 Meridian Inc.", "© 2026 Meridian Inc."]);
  });

  it("leaves to the build what it can't swap word for word: formatted words, a page's body", () => {
    const f = (value: string) => ({ kind: "json" as const, fields: [{ path: "tagline", label: "Tagline", value, editable: true }] });
    expect(showSaved("footer", f("Plan, build, ship"), f("Plan and ship"))).toBe(false);
    const page = (body: string) => ({ kind: "page" as const, title: "Pricing", description: "", body, unsupported: [] });
    expect(showSaved("pages/pricing", page("a"), page("b"))).toBe(false);
  });
});

describe("showSaved, from another viewer's change", () => {
  it("counts words already showing the change as shown, so a change that reaches the page twice is no failure", () => {
    const f = (value: string) => ({ kind: "json" as const, fields: [{ path: "copyright", label: "Copyright", value, editable: true }] });
    // Edit mode already put the new words in one place.
    document.querySelector("small")!.textContent = "© 2026 Meridian Inc.";
    expect(showSaved("footer", f("© 2026 Meridian"), f("© 2026 Meridian Inc."))).toBe(true);
    expect(document.querySelector('span[data-outboard-field="footer#copyright"]')!.textContent).toBe("© 2026 Meridian Inc.");
    // And the same change again changes nothing and still reads as shown.
    expect(showSaved("footer", f("© 2026 Meridian"), f("© 2026 Meridian Inc."))).toBe(true);
  });

  it("swaps a page body's words block by block, skipping blocks already showing theirs", () => {
    document.body.innerHTML = `
      <h2 data-outboard-field="pages/pricing#b.h.content">Plans</h2>
      <p data-outboard-field="pages/pricing#b.p1.content">One plan for every team.</p>
      <p data-outboard-field="pages/pricing#b.p2.content">Cancel any time.</p>`;
    const page = (body: string) => ({ kind: "page" as const, title: "Pricing", description: "", body, unsupported: [] });
    const before = page("## Plans\n\nOne plan for every team.\n\nCancel any time.");
    const after = page("## Plans\n\nOne plan for **every** team.\n\nCancel whenever you like.");
    // A teammate's Edit mode change already shows on the page.
    document.querySelectorAll("p")[1]!.textContent = "Cancel whenever you like.";
    expect(showSaved("pages/pricing", before, after)).toBe(true);
    expect(document.querySelectorAll("p")[0]!.innerHTML).toBe("One plan for <strong>every</strong> team.");
  });
});

describe("showSaved, a field taken out", () => {
  const doc = (fields: [string, string][]) => ({ kind: "json" as const, fields: fields.map(([path, value]) => ({ path, label: path, value, editable: true })) });

  it("hides the field's element, as its build leaves it out, and brings it back when the field returns", () => {
    document.body.innerHTML = `
      <div class="eyebrow" style="display: flex" data-outboard-field="pages/home#b.hero.attrs.eyebrow">New in 2026</div>
      <h1 data-outboard-field="pages/home#b.hero.title">Ship together</h1>`;
    const eyebrow = document.querySelector<HTMLElement>(".eyebrow")!;
    const before = doc([["b.hero.attrs.eyebrow", "New in 2026"], ["b.hero.title", "Ship together"]]);
    const without = doc([["b.hero.title", "Ship together"]]);
    expect(showSaved("pages/home", before, without)).toBe(true);
    expect(eyebrow.style.display).toBe("none");
    // The same change again is already shown.
    expect(showSaved("pages/home", without, without)).toBe(true);
    // Put back with new words: its own display returns.
    expect(showSaved("pages/home", without, doc([["b.hero.attrs.eyebrow", "Just shipped"], ["b.hero.title", "Ship together"]]))).toBe(true);
    expect(eyebrow.style.display).toBe("flex");
    expect(eyebrow.textContent).toBe("Just shipped");
  });

  it("leaves to the build an element showing more than the field's words", () => {
    document.body.innerHTML = `<p data-outboard-field="pages/home#b.hero.attrs.eyebrow">New <em>in</em> 2026</p>`;
    expect(showSaved("pages/home", doc([["b.hero.attrs.eyebrow", "New in 2026"]]), doc([]))).toBe(false);
    expect(document.querySelector("p")!.style.display).toBe("");
  });
});

describe("echoField", () => {
  it("brings the field's other places along with an Edit mode change", () => {
    const typed = document.querySelector("small")!;
    typed.textContent = "© 2026 Meridian Inc.";
    echoField("footer#copyright", "© 2026 Meridian", "© 2026 Meridian Inc.");
    expect(document.querySelector('span[data-outboard-field="footer#copyright"]')!.textContent).toBe("© 2026 Meridian Inc.");
  });
});

describe("live.js, for Outboard's own screenshots", () => {
  it("shows every change it can and says whether all of it shows", async () => {
    await import("../src/overlay/live-entry.js");
    const f = (value: string) => ({ kind: "json" as const, fields: [{ path: "copyright", label: "Copyright", value, editable: true }] });
    expect(window.__outboardShowLive!([{ id: "footer", before: f("© 2026 Meridian"), after: f("© 2026 Meridian Inc.") }])).toBe(true);
    expect(document.querySelector("small")!.textContent).toBe("© 2026 Meridian Inc.");
    // A change only its build shows, or a new entry: not all of it.
    expect(window.__outboardShowLive!([{ id: "footer", before: f("a"), after: f("b"), build: true }])).toBe(false);
    expect(window.__outboardShowLive!([{ id: "posts/new", before: null, after: f("b") }])).toBe(false);
  });
});

describe("soft returns", () => {
  it("reads a <br> as a newline, the source's own whitespace as a space", () => {
    const el = document.createElement("h2");
    el.innerHTML = "\n  One workspace,<br>\n  no   copies<br data-filler>";
    expect(fieldWords(el)).toBe("One workspace,\nno copies");
    el.innerHTML = "One workspace, <br><br> no copies<br>";
    expect(fieldWords(el)).toBe("One workspace,\nno copies");
    el.innerHTML = "One workspace, no copies";
    expect(fieldWords(el)).toBe("One workspace, no copies");
  });

  it("draws a saved newline as a line break wherever the page shows the field", () => {
    document.body.innerHTML = `<h2 data-outboard-field="pages/about#b.hero.title">One workspace, no copies</h2><span data-outboard-field="pages/about#b.hero.title">One workspace, no copies</span>`;
    echoField("pages/about#b.hero.title", "One workspace, no copies", "One workspace,\nno copies");
    for (const el of Array.from(document.querySelectorAll("[data-outboard-field]"))) expect(el.innerHTML).toBe("One workspace,<br>no copies");
  });

  it("swaps a field whose only change is a line break", () => {
    document.body.innerHTML = `<h2 data-outboard-field="pages/about#b.hero.title">One workspace, no copies</h2>`;
    const before = { kind: "json" as const, fields: [{ path: "b.hero.title", label: "Title", value: "One workspace, no copies" }] };
    const after = { kind: "json" as const, fields: [{ path: "b.hero.title", label: "Title", value: "One workspace,\nno copies" }] };
    expect(showSaved("pages/about", before as never, after as never)).toBe(true);
    expect(document.querySelector("h2")!.innerHTML).toBe("One workspace,<br>no copies");
  });
});
