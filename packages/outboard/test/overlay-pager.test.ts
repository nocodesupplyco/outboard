import { describe, expect, it } from "vitest";
import { stepFrom } from "../src/overlay/canvas-layout.js";

describe("stepping through a release's pages", () => {
  it("wraps at both ends", () => {
    expect(stepFrom(0, 1, 3)).toBe(1);
    expect(stepFrom(2, 1, 3)).toBe(0);
    expect(stepFrom(0, -1, 3)).toBe(2);
  });
  it("enters the release from a page it doesn't hold", () => {
    expect(stepFrom(-1, 1, 3)).toBe(0);
    expect(stepFrom(-1, -1, 3)).toBe(2);
    expect(stepFrom(-1, 1, 0)).toBe(-1);
  });
});
