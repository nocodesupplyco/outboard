// @vitest-environment jsdom
// Who is typing where: a teammate's beat names a field, and this
// page finds it — on this page and release only, never for oneself.

import { beforeEach, describe, expect, it } from "vitest";
import { typistIn } from "../src/overlay/peers.js";
import { store } from "../src/overlay/store.js";
import type { Present } from "../src/server/presence.js";

const ana = (over: Partial<Present> = {}): Present => ({ handle: "ana", name: "Ana Ruiz", page: location.pathname, scope: "main", state: "editing", where: { field: "pages/pricing#b3.text" }, at: 0, ...over });

beforeEach(() => {
  document.body.innerHTML = `<p data-outboard-field="pages/pricing#b3.text">Our plans</p><p data-outboard-field="pages/pricing#b4.text">Support</p><h1 data-outboard-src="src/index.html:4:3">Hi</h1>`;
  store.set({ scope: "main", session: { user: { handle: "cobie", name: "Cobie" } } as never });
});

describe("typistIn", () => {
  const el = (sel: string) => document.querySelector(sel)!;

  it("finds the teammate in a field on this page and release", () => {
    expect(typistIn(el('[data-outboard-field$="b3.text"]'), [ana()])?.handle).toBe("ana");
    expect(typistIn(el('[data-outboard-field$="b4.text"]'), [ana()])).toBeNull();
  });

  it("finds a source-position element on a site without a corpus", () => {
    expect(typistIn(el("h1"), [ana({ where: { src: "src/index.html:4:3" } })])?.handle).toBe("ana");
  });

  it("ignores another release, another page, and oneself", () => {
    const p = el('[data-outboard-field$="b3.text"]');
    expect(typistIn(p, [ana({ scope: "spring" })])).toBeNull();
    expect(typistIn(p, [ana({ page: "/elsewhere" })])).toBeNull();
    expect(typistIn(p, [ana({ handle: "cobie" })])).toBeNull();
  });
});
