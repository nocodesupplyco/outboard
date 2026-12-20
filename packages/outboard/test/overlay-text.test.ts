// @vitest-environment jsdom
// Small text rules the dock shows: a removed page's name, an agent's bold.

import { describe, expect, it } from "vitest";
import { isValidElement } from "react";
import { agentLine, strong } from "../src/overlay/card.js";
import { canStop } from "../src/overlay/actions.js";
import type { Thread } from "../src/server/types.js";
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

describe("a stopped agent's line", () => {
  const thread = (agent: Partial<NonNullable<Thread["agent"]>>): Thread => ({ id: "main/1", scope: "main", number: 1, page: { path: "/" }, anchor: null, meta: {}, screenshot: null, tags: [], comments: [], resolved: null, agent: { id: "claude", state: "working", requestedBy: "cobie", requestedAt: "2026-12-20T10:00:00Z", updatedAt: "2026-12-20T10:00:00Z", ...agent } }) as unknown as Thread;
  const stopped = { by: "cobie", at: "2026-12-20T10:01:00Z" };
  it("says it is stopping, then that it stopped", () => {
    expect(agentLine(thread({ state: "working" }))).toMatch(/is working…$/);
    expect(agentLine(thread({ state: "working", stopped }))).toMatch(/^Stopping .+…$/);
    expect(agentLine(thread({ state: "done", stopped }))).toMatch(/ stopped$/);
    expect(agentLine(thread({ state: "done" }))).toMatch(/ replied$/);
  });
  it("can be stopped only while waiting or at work, once", () => {
    expect(canStop(thread({ state: "queued" }))).toBe(true);
    expect(canStop(thread({ state: "working" }))).toBe(true);
    expect(canStop(thread({ state: "working", stopped }))).toBe(false);
    expect(canStop(thread({ state: "done" }))).toBe(false);
    expect(canStop(thread({ state: "question" }))).toBe(false);
    expect(canStop({ ...thread({ state: "working" }), resolved: { by: "cobie", at: stopped.at } })).toBe(false);
  });
});
