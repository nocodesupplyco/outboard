// @vitest-environment jsdom
// Small text rules the dock shows: a removed page's name, an agent's bold.

import { describe, expect, it } from "vitest";
import { isValidElement } from "react";
import { strong } from "../src/overlay/card.js";
import { titleFromPath } from "../src/overlay/content.js";

describe("titleFromPath", () => {
  it("names a page the site no longer lists from its path's last part", () => {
    expect(titleFromPath("/spring-offer")).toBe("Spring offer");
    expect(titleFromPath("/blog/release_notes/")).toBe("Release notes");
    expect(titleFromPath("/")).toBe("Home");
  });
});

describe("strong", () => {
  it("bolds **words** and leaves everything else as typed", () => {
    expect(strong("plain *one* star")).toBe("plain *one* star");
    const parts = strong("- **Hero:** the fundamentals") as unknown[];
    expect(parts[0]).toBe("- ");
    expect(isValidElement(parts[1]) && (parts[1] as { type: unknown }).type).toBe("strong");
    expect(parts[2]).toBe(" the fundamentals");
  });
});
