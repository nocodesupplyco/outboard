// @vitest-environment jsdom
// The sidebar's layout goes along to a release's preview, another address
// with its own storage.

import { beforeEach, describe, expect, it } from "vitest";
import { carryPrefs, DEFAULT_PREFS, EDITOR_MAX, EDITOR_WIDTH, editorWidthOf, loadPrefs, savePrefs } from "../src/overlay/prefs.js";

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/pricing");
});

describe("carrying the layout", () => {
  it("rides a link's fragment, is kept here and leaves the address clean", () => {
    const prefs = { ...DEFAULT_PREFS, layout: "split" as const, side: "left" as const, splitWidth: 420, sidebarOpen: true };
    const href = carryPrefs("/outboard/handoff?scope=spring&path=%2Fpricing#old", prefs);
    expect(href.startsWith("/outboard/handoff?scope=spring&path=%2Fpricing#outboard-prefs=")).toBe(true);
    // The redirects keep the fragment: the preview's page opens with it.
    history.replaceState(null, "", `/pricing?x=1${href.slice(href.indexOf("#"))}`);
    expect(loadPrefs()).toEqual(prefs);
    expect(location.hash).toBe("");
    expect(location.search).toBe("?x=1");
    // And it stays across a reload.
    expect(loadPrefs()).toEqual(prefs);
  });

  it("ignores a fragment that isn't one", () => {
    history.replaceState(null, "", "/pricing#outboard-prefs=%7Bnope");
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    history.replaceState(null, "", "/pricing#outboard=main/3");
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    expect(location.hash).toBe("#outboard=main/3");
  });
});

describe("the page editor's width", () => {
  it("opens at its own width until dragged, and is kept apart from the dock's", () => {
    expect(editorWidthOf(DEFAULT_PREFS)).toBe(EDITOR_WIDTH);
    savePrefs({ ...DEFAULT_PREFS, floatWidth: 400, editorWidth: 900 });
    const kept = loadPrefs();
    expect(kept.floatWidth).toBe(400);
    expect(editorWidthOf(kept)).toBe(900);
  });

  it("is held to its range", () => {
    savePrefs({ ...DEFAULT_PREFS, editorWidth: 5000 });
    expect(loadPrefs().editorWidth).toBe(EDITOR_MAX);
    savePrefs({ ...DEFAULT_PREFS, editorWidth: -3 });
    expect(loadPrefs().editorWidth).toBe(0);
  });
});

describe("the minimized dock", () => {
  it("is open until minimized, and stays minimized across a reload", () => {
    expect(loadPrefs().minimized).toBe(false);
    savePrefs({ ...DEFAULT_PREFS, minimized: true });
    expect(loadPrefs().minimized).toBe(true);
  });

  it("goes along to a release's preview with the layout", () => {
    location.hash = carryPrefs("https://preview.example/pricing", { ...DEFAULT_PREFS, minimized: true }).split("#")[1]!;
    expect(loadPrefs().minimized).toBe(true);
  });
});
