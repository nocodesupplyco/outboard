import { describe, expect, it } from "vitest";
import { ownPath } from "../src/server/own.js";

describe("Outboard's own files", () => {
  it("are everything under its folder", () => {
    for (const path of ["outboard", "outboard/outboard.json", "outboard/threads/main/1.json", "outboard/mods/index.tsx", "outboard/contents.json"]) expect(ownPath("outboard", path), path).toBe(true);
  });
  it("but not the site's content inside it, nor anything outside", () => {
    for (const path of ["outboard/content", "outboard/content/pages/home/content.json", "outboard/content/assets/logo.png", "src/pages/index.astro", "outboarding/x.json"]) expect(ownPath("outboard", path), path).toBe(false);
  });
  it("whatever the capitals, as a disk that ignores them reads it", () => {
    expect(ownPath("outboard", "Outboard/users.json")).toBe(true);
    expect(ownPath("outboard", "OUTBOARD/Content/pages/home/content.json")).toBe(false);
  });
  it("whatever the folder is called", () => {
    expect(ownPath("/site/cms/", "site/cms/users.json")).toBe(true);
    expect(ownPath("site/cms", "site/cms/content/claims/claims.json")).toBe(false);
  });
});
