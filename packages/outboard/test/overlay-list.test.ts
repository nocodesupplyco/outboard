// The overlay's pure logic: the list's search, sort, tag filter and tabs;
// mention parsing and autocomplete; deep links; formatting.

import { describe, expect, it } from "vitest";
import type { Thread } from "../src/server/types.js";
import { listOf, normalizePath, openByPage, publishedGroups, splitPublished, parseDeepLink, parsePinLink, tagOptions, threadLink, visibleThreads } from "../src/overlay/list.js";
import { activeMention, insertMention, matchMentionables, mentionSegments, padMentions, stripPads, toShown, toText } from "../src/overlay/mentions.js";
import { browserLine, initials, relativeTime, wordDiff } from "../src/overlay/format.js";

function thread(n: number, opts: Partial<Thread> & { author?: string; body?: string; at?: string; tags?: string[] | Thread["tags"] } = {}): Thread {
  const tags = (opts.tags ?? []).map((t) => (typeof t === "string" ? { name: t, by: "agent" } : t));
  return {
    $schema: "outboard-thread/v0.1",
    id: `main/${n}`,
    scope: "main",
    number: n,
    page: { path: "/" },
    anchor: null,
    meta: {},
    screenshot: null,
    tags,
    comments: [{ id: "c1", author: opts.author ?? "cobie", body: opts.body ?? `Comment ${n}`, at: opts.at ?? `2026-10-0${n}T10:00:00.000Z` }],
    agent: opts.agent ?? null,
    resolved: opts.resolved ?? null,
    ...(opts.page ? { page: opts.page } : {}),
    ...(opts.anchor ? { anchor: opts.anchor } : {}),
    ...(opts.review ? { review: opts.review } : {}),
  };
}

const AT = "2026-10-04T10:00:00.000Z";
const threads = [
  thread(1, { author: "ana", body: "The hero copy is too long", tags: ["copy"] }),
  thread(2, { author: "cobie", body: "@claude fix the price", tags: ["bug", "copy"], agent: { id: "claude", state: "queued", requestedBy: "cobie", requestedAt: AT, updatedAt: AT } }),
  thread(3, { author: "bo", body: "Logo is blurry", tags: ["design"], resolved: { by: "cobie", at: AT } }),
  thread(4, { author: "cobie", body: "Spacing feels off", tags: ["layout", "custom-tag"] }),
  thread(5, { author: "ana", body: "Claude, a question", agent: { id: "claude", state: "question", requestedBy: "ana", requestedAt: AT, updatedAt: AT } }),
];
const names = { ana: "Ana Ruiz", cobie: "Cobie Moss", bo: "Bo Lee", claude: "Claude" };
const base = { tab: "open" as const, query: "", sort: "newest" as const, tags: [] as string[] };

describe("the list", () => {
  it("lists Open and Resolved; agents' work stays in Open", () => {
    expect(visibleThreads(threads, base).map((t) => t.number)).toEqual([5, 4, 2, 1]);
    expect(visibleThreads(threads, { ...base, tab: "resolved" }).map((t) => t.number)).toEqual([3]);
    expect(threads.map(listOf)).toEqual(["open", "open", "resolved", "open", "open"]);
  });

  it("sorts newest, oldest, or by user", () => {
    expect(visibleThreads(threads, { ...base, sort: "oldest" }).map((t) => t.number)).toEqual([1, 2, 4, 5]);
    expect(visibleThreads(threads, { ...base, sort: "user" }).map((t) => t.number)).toEqual([5, 1, 4, 2]);
  });

  it("searches by #number, number, @user, a name, or text", () => {
    const q = (query: string, tab: "open" | "resolved" = "open") => visibleThreads(threads, { ...base, tab, query }, names).map((t) => t.number);
    expect(q("#4")).toEqual([4]);
    expect(q("1")).toEqual([1]);
    expect(q("#2")).toEqual([2]); // waiting on an agent, and still open
    expect(q("#3")).toEqual([]); // #3 is resolved
    expect(q("#3", "resolved")).toEqual([3]);
    expect(q("@ana")).toEqual([5, 1]);
    expect(q("cobie")).toEqual([4, 2]);
    expect(q("Ruiz")).toEqual([5, 1]);
    expect(q("spacing")).toEqual([4]);
  });

  it("filters by tags: any selected tag matches", () => {
    expect(visibleThreads(threads, { ...base, tags: ["copy"] }).map((t) => t.number)).toEqual([2, 1]);
    expect(visibleThreads(threads, { ...base, tags: ["copy", "layout"] }).map((t) => t.number)).toEqual([4, 2, 1]);
  });

  it("counts a page's open comments as the chat does: no review items, no chat messages", () => {
    const pin = { selector: "h1", offset: { x: 0.5, y: 0.5 } } as Thread["anchor"];
    const list = [
      thread(1, { anchor: pin }),
      thread(2, { anchor: pin, page: { path: "/index.html" } }),
      thread(3, { anchor: pin, resolved: { by: "cobie", at: "2026-10-03T10:00:00.000Z" } }),
      thread(4, { anchor: pin, review: { title: "Check the headline" } as Thread["review"] }),
      thread(5, { page: { path: "/pricing" } }),
    ];
    expect([...openByPage(list)]).toEqual([["/", 2]]);
  });

  it("offers the tags in use, configured order first, custom ones after, selections kept", () => {
    const configured = ["copy", "design", "bug", "seo", "layout"];
    expect(tagOptions(threads, configured)).toEqual(["copy", "design", "bug", "layout", "custom-tag"]);
    expect(tagOptions([], configured, ["seo"])).toEqual(["seo"]);
  });
});

describe("paths and links", () => {
  it("treats /index.html, trailing slashes and queries as one page", () => {
    expect(normalizePath("/index.html")).toBe("/");
    expect(normalizePath("/about/")).toBe("/about");
    expect(normalizePath("/about/index.html?x=1#y")).toBe("/about");
    expect(normalizePath("/about.html")).toBe("/about.html");
  });

  it("builds and parses deep links", () => {
    const link = threadLink("http://localhost:4400", { id: "q1-launch/3", page: { path: "/pricing" } });
    expect(link).toBe("http://localhost:4400/pricing#outboard=q1-launch/3");
    expect(parseDeepLink("#outboard=q1-launch/3")).toBe("q1-launch/3");
    expect(parseDeepLink("#outboard=main/0")).toBeNull();
    expect(parseDeepLink("#other")).toBeNull();
    // A change's preview: the pin alone, the dock closed.
    expect(parsePinLink("#outboard-pin=q1-launch/3")).toBe("q1-launch/3");
    expect(parseDeepLink("#outboard-pin=q1-launch/3")).toBeNull();
    expect(parsePinLink("#outboard=q1-launch/3")).toBeNull();
  });
});

describe("mentions", () => {
  const people = [
    { handle: "claude", name: "Claude", agent: true },
    { handle: "cobie", name: "Cobie Moss" },
    { handle: "ana", name: "Ana Ruiz" },
    { handle: "bo", name: "Bo Lee" },
  ];

  it("finds the mention under the caret, and only a real one", () => {
    expect(activeMention("hi @co", 6)).toEqual({ start: 3, query: "co" });
    expect(activeMention("@", 1)).toEqual({ start: 0, query: "" });
    expect(activeMention("(@an", 4)).toEqual({ start: 1, query: "an" });
    expect(activeMention("mail ana@example", 16)).toBeNull();
    expect(activeMention("hi @co and", 10)).toBeNull();
  });

  it("ranks handle prefixes first, then a word of the name, agents ahead", () => {
    expect(matchMentionables("c", people).map((m) => m.handle)).toEqual(["claude", "cobie"]);
    expect(matchMentionables("ruiz", people).map((m) => m.handle)).toEqual(["ana"]);
    expect(matchMentionables("", people).map((m) => m.handle)[0]).toBe("claude");
    expect(matchMentionables("zzz", people)).toEqual([]);
    expect(matchMentionables("e", people).map((m) => m.handle)).toEqual(["claude", "bo", "cobie"]); // substring rank, agent first
  });

  it("inserts the pick as one token with a space after it", () => {
    expect(insertMention("ask @cl now", 4, 7, "claude")).toEqual({ text: "ask @claude now", caret: 12 });
    expect(insertMention("ask @cl", 4, 7, "claude")).toEqual({ text: "ask @claude ", caret: 12 });
  });

  it("splits a body into text and known mentions", () => {
    expect(mentionSegments("@claude make it @ANA's, not @nobody or a@b.c", ["claude", "ana"])).toEqual([
      { text: "@claude", mention: "claude" },
      { text: " make it " },
      { text: "@ANA", mention: "ana" },
      { text: "'s, not @nobody or a@b.c" },
    ]);
  });

  it("pads each known mention for the field and maps positions across the pads", () => {
    const shown = padMentions("hi @claude and @nobody", ["claude"]);
    expect(shown).toBe("hi \u200a\u2006@claude\u2006\u200a and @nobody");
    expect(stripPads(shown)).toBe("hi @claude and @nobody");
    expect(toShown(shown, 3)).toBe(3);
    expect(toShown(shown, 10)).toBe(12);
    expect(toShown(shown, 11)).toBe(15);
    expect(toText(shown, 14)).toBe(10);
    expect(toText(shown, shown.length)).toBe(22);
  });
});

describe("format", () => {
  it("writes relative times", () => {
    const now = Date.parse("2026-10-04T12:00:00Z");
    expect(relativeTime("2026-10-04T11:59:50Z", now)).toBe("now");
    expect(relativeTime("2026-10-04T11:55:00Z", now)).toBe("5m");
  });

  it("names the browser and system", () => {
    expect(browserLine("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe("Safari 18 · iOS");
    expect(browserLine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36")).toBe("Chrome 141 · macOS");
    expect(initials("Cobie Moss")).toBe("CM");
  });

  it("diffs words, with punctuation its own token", () => {
    const changed = (before: string, after: string) => wordDiff(before, after).filter((s) => s.op !== "same");
    // A comma added after a word is a comma added, not the word replaced.
    expect(changed("so is the open web", "so is the open, independent web")).toEqual([
      { text: ",", op: "ins" },
      { text: "independent ", op: "ins" },
    ]);
    expect(changed("Start free.", "Start free today.")).toEqual([{ text: " today", op: "ins" }]);
    expect(changed("Plans for teams", "Plans for small teams")).toEqual([{ text: "small ", op: "ins" }]);
    // The segments put back together are the text after.
    const segs = wordDiff("Don’t pay (yet).", "Don’t pay—ever.");
    expect(segs.filter((s) => s.op !== "del").map((s) => s.text).join("")).toBe("Don’t pay—ever.");
    expect(segs.filter((s) => s.op !== "ins").map((s) => s.text).join("")).toBe("Don’t pay (yet).");
  });
});

describe("General updates' published comments", () => {
  const resolvedAt = (at: string) => ({ by: "cobie", at });
  const publishes = [{ by: "cobie", at: "2026-10-03T00:00:00.000Z" }, { by: "ana", at: "2026-10-06T00:00:00.000Z" }];
  const list = [
    thread(1, { resolved: resolvedAt("2026-10-02T00:00:00.000Z") }),
    thread(2, { resolved: resolvedAt("2026-10-05T00:00:00.000Z") }),
    thread(3, { resolved: resolvedAt("2026-10-04T00:00:00.000Z") }),
    thread(4, { resolved: resolvedAt("2026-10-07T00:00:00.000Z") }),
    thread(5),
  ];

  it("leave the lists, each with the publish it went live with", () => {
    const { current, published } = splitPublished(list, { publishes });
    expect(current.map((t) => t.number)).toEqual([4, 5]);
    expect(current.map(listOf)).toEqual(["resolved", "open"]);
    const groups = publishedGroups(published, { publishes }, { query: "", sort: "oldest", tags: [] });
    expect(groups.map((g) => [g.publish.by, g.threads.map((t) => t.number)])).toEqual([["cobie", [1]], ["ana", [2, 3]]]);
    expect(publishedGroups(published, { publishes }, { query: "", sort: "newest", tags: [] }).map((g) => g.publish.by)).toEqual(["ana", "cobie"]);
    expect(publishedGroups(published, { publishes }, { query: "#1", sort: "oldest", tags: [] }).map((g) => g.threads.length)).toEqual([1]);
  });

  it("stay put where nothing has published", () => {
    expect(splitPublished(list, undefined).published).toEqual([]);
    expect(splitPublished(list, { publishes: [] }).current).toHaveLength(5);
  });

  it("count as live when resolved before the draft began, or while nothing drafts", () => {
    const one = [publishes[0]!];
    // Nothing in draft: every resolved comment is live, those no publish records last.
    const idle = splitPublished(list, { publishes: one, draftSince: null });
    expect(idle.current.map((t) => t.number)).toEqual([5]);
    const groups = publishedGroups(idle.published, { publishes: one, draftSince: null }, { query: "", sort: "oldest", tags: [] });
    expect(groups.map((g) => [g.publish === "live" ? "live" : g.publish.by, g.threads.map((t) => t.number)])).toEqual([["cobie", [1]], ["live", [2, 3, 4]]]);
    // A draft begun on the 5th: what was resolved before it is live; after it, in the draft.
    expect(splitPublished(list, { publishes: one, draftSince: "2026-10-05T00:00:00.000Z" }).current.map((t) => t.number)).toEqual([2, 4, 5]);
  });
});
