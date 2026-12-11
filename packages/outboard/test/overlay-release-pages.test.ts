// A release's pages in the overlay: an addition or a removal shows
// at once, and a comment just posted puts its page in the list before the
// server says so.

import { describe, expect, it } from "vitest";
import type { Thread } from "../src/server/types.js";
import { applyChange, releaseList } from "../src/overlay/release-list.js";

const page = (path: string, extra: Partial<{ status: "added" | "modified" | "deleted" | null; kept: boolean; comments: number }> = {}) => ({ path, status: null, kept: false, comments: 0, ...extra });

describe("adding and taking out pages", () => {
  it("adds a page at the end, marks one already there as kept, and takes out only what nothing else holds", () => {
    const list = [page("/a", { status: "modified" }), page("/b", { kept: true })];
    expect(applyChange(list, ["/c", "/a"], [])).toEqual([page("/a", { status: "modified", kept: true }), page("/b", { kept: true }), page("/c", { kept: true })]);
    expect(applyChange(list, [], ["/b"])).toEqual([page("/a", { status: "modified" })]);
    expect(applyChange([page("/a", { status: "modified", kept: true })], [], ["/a"])).toEqual([page("/a", { status: "modified" })]);
  });
});

describe("the list as shown", () => {
  const thread = (path: string, over: Partial<Thread> = {}) => ({ id: "x/1", page: { path }, anchor: { selector: "h1", offset: { x: 0, y: 0 } }, resolved: false, request: null, ...over }) as unknown as Thread;
  it("counts open comments from the threads here, and adds a page commented on just now", () => {
    const rp = { scope: "x", pages: [page("/a", { status: "modified", comments: 3 }), page("/b", { kept: true })], sitewide: 0, at: 0, loading: false };
    const out = releaseList(rp, [thread("/a"), thread("/c/"), thread("/d", { resolved: true }), thread("/e", { anchor: null }), thread("/outboard/x")]);
    expect(out).toEqual([page("/a", { status: "modified", comments: 1 }), page("/b", { kept: true }), page("/c", { comments: 1 })]);
    expect(releaseList(null, [thread("/a")])).toEqual([]);
  });
});
