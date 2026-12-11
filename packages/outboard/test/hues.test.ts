// A release's colour: ten hues, picked when a release is made — the
// one fewest open releases have — and kept on it.

import { describe, expect, it } from "vitest";
import { isHue, pickHue, RELEASE_HUES, slugHue } from "../src/server/hues.js";
import { releaseHue } from "../src/overlay/format.js";
import { signIn, testOutboard } from "./helpers.js";

describe("pickHue", () => {
  it("takes a hue nobody has until all ten are taken, then the least used", () => {
    const taken: string[] = [];
    for (let i = 0; i < RELEASE_HUES.length; i++) taken.push(pickHue(`release-${i}`, taken));
    expect(new Set(taken).size).toBe(10);
    const eleventh = pickHue("one-more", taken);
    expect(isHue(eleventh)).toBe(true);
    expect(pickHue("twelfth", [...taken, eleventh])).not.toBe(eleventh);
  });
  it("starts from the slug's own hue when it's free", () => {
    expect(pickHue("spring-pricing", [])).toBe(slugHue("spring-pricing"));
  });
});

describe("releaseHue", () => {
  it("is green for the live site, the recorded hue for a release, else one from its slug", () => {
    expect(releaseHue("main")).toBe("green");
    expect(releaseHue("q1", [{ slug: "q1", hue: "plum" }])).toBe("plum");
    expect(releaseHue("old")).toBe(slugHue("old"));
  });
});

describe("creating releases", () => {
  it("records a hue on each, and ten open releases never share one", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const hues: string[] = [];
    for (let i = 1; i <= 10; i++) {
      const created = await cobie.json("POST", "/outboard/api/releases", { name: `Release ${i}` });
      expect(created.status).toBe(201);
      hues.push(created.body.hue);
    }
    expect(new Set(hues).size).toBe(10);
    const listed = await cobie.json("GET", "/outboard/api/releases");
    expect(listed.body.releases.map((r: { hue: string }) => r.hue).sort()).toEqual([...hues].sort());
  });
});
