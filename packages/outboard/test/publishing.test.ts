// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { publishProgress, unreportedBuild, type Publishing } from "../src/overlay/publishing.js";

describe("a publish on a host that reports no build", () => {
  const waiting: Publishing = { slug: "main", name: "General updates", phase: "waiting", since: 1_000, hosted: true, commit: "abc", merged: 900 };

  it("waits a few seconds for word of a build, then takes it as under way", () => {
    expect(unreportedBuild(waiting, 5_000, undefined)).toBeNull();
    expect(unreportedBuild(waiting, 11_000, undefined)).toEqual({ startedAt: 900 });
    expect(unreportedBuild(waiting, 11_000, 95_000)).toEqual({ startedAt: 900, typicalMs: 95_000 });
    expect(unreportedBuild({ ...waiting, phase: "building" }, 11_000, undefined)).toBeNull();
  });

  it("moves the bar on past the wait, measured against the last publish", () => {
    expect(publishProgress(waiting, 120_000)).toBeLessThan(0.33);
    const building: Publishing = { ...waiting, phase: "building", since: 11_000, ...unreportedBuild(waiting, 11_000, 100_000) };
    const half = publishProgress(building, 50_900);
    expect(half).toBeGreaterThan(0.6);
    expect(half).toBeLessThan(0.7);
    expect(publishProgress(building, 600_000)).toBeLessThan(0.95);
  });
});
