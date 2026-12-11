// @vitest-environment jsdom
// An agent's quick change on the page at once: a block taken
// out is hidden, a block moved lands after its new neighbour, and a reply
// from before the page loaded is left alone (the page already shows it).

import { beforeAll, describe, expect, it } from "vitest";
import { showChange, showChanges } from "../src/overlay/quick.js";
import type { Thread } from "../src/server/types.js";

beforeAll(() => {
  // jsdom has no media queries: reduced motion, so changes land at once.
  window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

const page = () => {
  document.body.innerHTML = `
    <ul class="grid">
      <li><article data-block="b.a"><h3>A</h3></article></li>
      <li><article data-block="b.b"><h3>B</h3></article></li>
      <li><article data-block="b.c"><h3>C</h3></article></li>
    </ul>`;
};
const order = () => [...document.querySelectorAll("[data-block]")].map((e) => e.getAttribute("data-block"));

describe("showChange", () => {
  it("hides a block taken out", () => {
    page();
    expect(showChange(document, { kind: "remove", entry: "pages/home", id: "b.b" })).toBe(true);
    // Its grid cell goes, so no gap is left where it stood.
    expect((document.querySelector('[data-block="b.b"]')!.parentElement as HTMLElement).hidden).toBe(true);
    expect((document.querySelector('[data-block="b.a"]')!.parentElement as HTMLElement).hidden).toBe(false);
  });

  it("moves the block's cell after its new neighbour, and first with its siblings named", () => {
    page();
    expect(showChange(document, { kind: "move", entry: "pages/home", id: "b.a", after: "b.c" })).toBe(true);
    expect(order()).toEqual(["b.b", "b.c", "b.a"]);
    // The cells moved, not the cards out of them.
    expect(document.querySelector(".grid")!.children).toHaveLength(3);
    expect(showChange(document, { kind: "move", entry: "pages/home", id: "b.a", after: null }, ["b.b", "b.c", "b.a"])).toBe(true);
    expect(order()).toEqual(["b.a", "b.b", "b.c"]);
  });

  it("hides one line of a block, and leaves the block", () => {
    page();
    const a = document.querySelector<HTMLElement>('[data-block="b.a"]')!;
    a.insertAdjacentHTML("beforeend", '<p data-outboard-field="pages/home#b.a.subtitle">Sub</p>');
    expect(showChange(document, { kind: "remove", entry: "pages/home", id: "b.a", field: "subtitle" })).toBe(true);
    expect(a.querySelector<HTMLElement>("p")!.hidden).toBe(true);
    expect(a.hidden).toBe(false);
    expect(showChange(document, { kind: "remove", entry: "pages/home", id: "b.a", field: "nope" })).toBe(false);
  });

  it("says so when the page doesn't draw the block", () => {
    page();
    expect(showChange(document, { kind: "remove", entry: "pages/home", id: "b.nope" })).toBe(false);
  });
});

describe("showChanges", () => {
  it("shows a new reply's change once, and leaves one from before the page loaded", () => {
    page();
    const t = (at: string, id = "c2") => ({ id: "main/1", comments: [{ id: "c1", author: "cobie", body: "x", at }, { id, author: "claude", kind: "agent", body: "Moved", at, change: { kind: "move", entry: "pages/home", id: "b.a", after: "b.b" } }] }) as unknown as Thread;
    showChanges([t("2000-01-01T00:00:00Z")]);
    expect(order()).toEqual(["b.a", "b.b", "b.c"]);
    const now = new Date(Date.now() + 1000).toISOString();
    showChanges([t(now, "c3")]);
    expect(order()).toEqual(["b.b", "b.a", "b.c"]);
    // Once: a person moving it back isn't undone by the next poll.
    showChange(document, { kind: "move", entry: "pages/home", id: "b.a", after: null }, ["b.b", "b.a", "b.c"]);
    showChanges([t(now, "c3")]);
    expect(order()).toEqual(["b.a", "b.b", "b.c"]);
  });
});

describe("a block as edited", () => {
  it("swaps in the words of each line that changed and hides each taken out; marked-up words wait for the live layer", () => {
    document.body.innerHTML = `
      <article data-block="b.a">
        <span data-outboard-field="pages/home#b.a.attrs.badge">Popular</span>
        <h3 data-outboard-field="pages/home#b.a.title">A</h3>
        <p data-outboard-field="pages/home#b.a.subtitle">Old <em>words</em></p>
        <small data-outboard-field="pages/home#b.a.attrs.period">per month</small>
      </article>`;
    const at = (key: string) => document.querySelector<HTMLElement>(`[data-outboard-field="pages/home#b.a.${key}"]`)!;
    // Never the whole of it: the live layer still reads the change.
    expect(showChange(document, { kind: "edit", entry: "pages/home", id: "b.a", set: { title: "Alpha", subtitle: "New words", "attrs.badge": "Best value" }, drop: ["attrs.period"] })).toBe(false);
    expect(at("title").textContent).toBe("Alpha");
    expect(at("attrs.badge").textContent).toBe("Best value");
    expect(at("subtitle").innerHTML).toBe("Old <em>words</em>");
    expect(at("attrs.period").hidden).toBe(true);
  });
});

describe("a change on its way", () => {
  it("shows what the quick turn made before its reply, and not again when the reply comes", () => {
    page();
    const coming = { kind: "move", entry: "pages/home", id: "b.c", after: null } as const;
    const asked = { id: "main/9", coming, comments: [{ id: "c1", author: "cobie", body: "x", at: "" }] } as unknown as Thread;
    showChanges([asked]);
    expect(order()).toEqual(["b.c", "b.a", "b.b"]);
    // A person moves it on; the reply's own change, the same one, leaves that be.
    showChange(document, { kind: "move", entry: "pages/home", id: "b.c", after: "b.b" });
    const now = new Date(Date.now() + 1000).toISOString();
    const replied = { id: "main/9", comments: [{ id: "c1", author: "cobie", body: "x", at: now }, { id: "c2", author: "claude", kind: "agent", body: "Moved", at: now, change: { ...coming } }] } as unknown as Thread;
    showChanges([asked, replied]);
    expect(order()).toEqual(["b.a", "b.b", "b.c"]);
  });
});

describe("onlyRearranged", () => {
  const doc = (body: string, title = "Home") => ({ kind: "page", title, description: "", body, unsupported: [] }) as never;
  const a = "## Boards\n\nGroup work.\n\n## Automations\n\nWrite a rule once.\n\n## Approvals\n\nAsk for sign-off.\n";
  it("is true for blocks taken out or put in another order, and false once a word changes", async () => {
    const { onlyRearranged } = await import("../src/overlay/inplace.js");
    expect(onlyRearranged(doc(a), doc("## Boards\n\nGroup work.\n\n## Approvals\n\nAsk for sign-off.\n"))).toBe(true);
    expect(onlyRearranged(doc(a), doc("## Approvals\n\nAsk for sign-off.\n\n## Boards\n\nGroup work.\n\n## Automations\n\nWrite a rule once.\n"))).toBe(true);
    expect(onlyRearranged(doc(a), doc(a.replace("Group work.", "Group all work.")))).toBe(false);
    expect(onlyRearranged(doc(a), doc(a, "Welcome"))).toBe(false);
    expect(onlyRearranged(doc(a), doc(`${a}\nA new line.\n`))).toBe(false);
  });
});
