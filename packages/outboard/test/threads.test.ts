import { describe, expect, it } from "vitest";
import { deriveNotifications } from "../src/server/notifications.js";
import { addReply, agentReply, agentStart, createThread, matchesSearch, nextNumber, parseMentions, parseThreadId, sameElement, setResolved, setTags, sortThreads, tabCounts, tabOf } from "../src/server/threads.js";
import { keywordTagger, parseTagReply } from "../src/server/tagging.js";
import type { AgentConfig, Thread } from "../src/server/types.js";
import { seededStore, signIn, testOutboard } from "./helpers.js";

const claude: AgentConfig = { id: "claude", name: "Claude", context: "", skills: [] };
const known = ["cobie", "ana", "bo", "claude"];

function thread(body: string, author = "cobie", n = 1, at = "2026-10-04T10:00:00.000Z"): Thread {
  return createThread({ scope: "main", number: n, page: { path: "/pricing" }, anchor: null, meta: {}, body, author, at, known, agents: [claude] });
}

describe("mentions", () => {
  it("finds known handles and agents, once, in order", () => {
    expect(parseMentions("@claude please, and @Ana — not @nobody, @claude again", known)).toEqual(["claude", "ana"]);
    expect(parseMentions("mail ana@example.com", known)).toEqual([]);
    expect(parseMentions("(@bo) and “@cobie”", known)).toEqual(["bo", "cobie"]);
  });
});

describe("thread state", () => {
  it("numbers from 1 and takes max + 1", () => {
    expect(nextNumber([])).toBe(1);
    expect(nextNumber(["1.json", "1.webp", "7.json", "3.json", "x.json", "10.c2.webp"])).toBe(8);
  });

  it("parses ids strictly", () => {
    expect(parseThreadId("main/3")).toEqual({ scope: "main", number: 3 });
    expect(parseThreadId("q1-launch/12")).toEqual({ scope: "q1-launch", number: 12 });
    for (const bad of ["main/0", "../x/1", "main/1/2", "Main/1", "main/-1", 3]) expect(parseThreadId(bad)).toBeNull();
  });

  it("goes queued → working → question → queued → done, and the tabs follow", () => {
    let t = thread("@claude make the heading shorter");
    expect(t.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
    expect(t.comments[0]!.mentions).toEqual(["claude"]);
    expect(tabOf(t)).toBe("queued");

    const before = t.comments.length;
    t = agentStart(t, claude, "2026-10-04T10:01:00.000Z");
    expect(t.agent!.state).toBe("working");
    expect(t.comments).toHaveLength(before);
    expect(tabOf(t)).toBe("queued");

    t = agentReply(t, claude, "Shorter how?", "question", "2026-10-04T10:02:00.000Z").thread;
    expect(t.agent!.state).toBe("question");
    expect(t.comments.at(-1)!.kind).toBe("question");
    expect(tabOf(t)).toBe("open");

    // A reply without the mention leaves it open; a mention queues it again.
    t = addReply(t, { body: "Under five words", author: "cobie", at: "2026-10-04T10:03:00.000Z", known, agents: [claude] }).thread;
    expect(tabOf(t)).toBe("open");
    t = addReply(t, { body: "@claude under five words", author: "cobie", at: "2026-10-04T10:04:00.000Z", known, agents: [claude] }).thread;
    expect(t.agent!.state).toBe("queued");

    t = agentReply(t, claude, "Done.", "progress", "2026-10-04T10:05:00.000Z").thread;
    expect(t.agent!.state).toBe("working");
    const done = agentReply(t, claude, "Changed it.", "done", "2026-10-04T10:06:00.000Z", "1.c6.png");
    expect(done.comment).toMatchObject({ id: "c6", kind: "agent", attachments: ["1.c6.png"] });
    t = done.thread;
    expect(tabOf(t)).toBe("open");

    t = setResolved(t, true, "cobie", "2026-10-04T10:07:00.000Z");
    expect(tabOf(t)).toBe("resolved");
    // A reply on a resolved thread reopens it.
    t = addReply(t, { body: "One more thing", author: "ana", at: "2026-10-04T10:08:00.000Z", known, agents: [claude] }).thread;
    expect(t.resolved).toBeNull();
  });

  it("counts tabs", () => {
    const a = thread("plain");
    const b = thread("@claude go");
    const c = setResolved(thread("x"), true, "cobie", "t");
    expect(tabCounts([a, b, c])).toEqual({ open: 1, queued: 1, resolved: 1 });
  });

  it("keeps who added a tag", () => {
    let t = { ...thread("x"), tags: [{ name: "copy", by: "agent" }] };
    t = setTags(t, ["copy", "seo"], "ana");
    expect(t.tags).toEqual([
      { name: "copy", by: "agent" },
      { name: "seo", by: "ana" },
    ]);
  });

  it("searches by number, user and text, and sorts", () => {
    const a = thread("The heading is too long", "cobie", 1, "2026-10-04T10:00:00.000Z");
    const b = thread("Logo looks blurry", "ana", 2, "2026-10-04T11:00:00.000Z");
    expect(matchesSearch(a, "#1")).toBe(true);
    expect(matchesSearch(b, "1")).toBe(false);
    expect(matchesSearch(b, "@ana")).toBe(true);
    expect(matchesSearch(b, "ruiz", { ana: "Ana Ruiz" })).toBe(true);
    expect(matchesSearch(a, "heading")).toBe(true);
    expect(sortThreads([a, b], "newest").map((t) => t.number)).toEqual([2, 1]);
    expect(sortThreads([a, b], "oldest").map((t) => t.number)).toEqual([1, 2]);
    expect(sortThreads([a, b], "user").map((t) => t.number)).toEqual([2, 1]);
  });
});

describe("notifications", () => {
  it("derives mentions, questions, results and replies for me", () => {
    let mine = thread("@claude fix the price", "cobie", 1, "2026-10-04T10:00:00.000Z");
    mine = agentReply(mine, claude, "Which price?", "question", "2026-10-04T10:01:00.000Z").thread;
    mine = addReply(mine, { body: "Me too", author: "ana", at: "2026-10-04T10:02:00.000Z", known, agents: [claude] }).thread;
    mine = agentReply(mine, claude, "Fixed.", "done", "2026-10-04T10:03:00.000Z").thread;
    const theirs = thread("@cobie can you look?", "bo", 2, "2026-10-04T10:04:00.000Z");
    const unrelated = thread("Nothing for cobie", "bo", 3, "2026-10-04T10:05:00.000Z");

    const items = deriveNotifications([mine, theirs, unrelated], "cobie", ["claude"]);
    expect(items.map((i) => [i.kind, i.thread, i.by])).toEqual([
      ["mention", "main/2", "bo"],
      ["done", "main/1", "claude"],
      ["reply", "main/1", "ana"],
      ["question", "main/1", "claude"],
    ]);
    expect(deriveNotifications([mine, theirs], "cobie", ["claude"], { since: "2026-10-04T10:02:30.000Z" }).map((i) => i.kind)).toEqual(["mention", "done"]);
    // Ana is in thread 1: she hears from the agent, not from cobie's first comment.
    expect(deriveNotifications([mine], "ana", ["claude"]).map((i) => i.kind)).toEqual(["done", "question"]);
  });
});

describe("tagging", () => {
  it("tags by keyword from the configured list only", () => {
    expect(keywordTagger({ body: "Typo in the heading, and it overlaps on mobile", page: "/", tags: ["copy", "bug", "layout", "seo"] })).toEqual(["copy", "bug", "layout"]);
    expect(keywordTagger({ body: "lovely", page: "/", tags: ["copy"] })).toEqual([]);
    expect(keywordTagger({ body: "the pricing-table is off", page: "/", tags: ["pricing-table"] })).toEqual(["pricing-table"]);
  });

  it("reads a model's reply defensively", () => {
    expect(parseTagReply('["copy","nope","SEO"]', ["copy", "seo"])).toEqual(["copy", "seo"]);
    expect(parseTagReply("Sure! [\"bug\"]", ["bug"])).toEqual(["bug"]);
    expect(parseTagReply("no idea", ["bug"])).toEqual([]);
  });
});

describe("sameElement", () => {
  const on = (anchor: Record<string, unknown> | null, path = "/pricing") => ({ page: { path }, anchor: anchor ? { selector: "h2", offset: { x: 0, y: 0 }, ...anchor } : null }) as never;
  it("is the same field or block, a field inside the pinned block, or the same selector on a page with neither", () => {
    expect(sameElement(on({ field: { entry: "pages/pricing", path: "b.plans.title" } }), on({ field: { entry: "pages/pricing", path: "b.plans.title" } }))).toBe(true);
    expect(sameElement(on({ field: { entry: "pages/pricing", path: "b.plans.title" } }), on({ field: { entry: "pages/pricing", path: "b.plan-team.title" } }))).toBe(false);
    expect(sameElement(on({ block: { entry: "pages/pricing", id: "b.plans" } }), on({ field: { entry: "pages/pricing", path: "b.plans.title" } }))).toBe(true);
    expect(sameElement(on({ block: { entry: "pages/pricing", id: "b.plan" } }), on({ field: { entry: "pages/pricing", path: "b.plans.title" } }))).toBe(false);
    expect(sameElement(on({}), on({}))).toBe(true);
    expect(sameElement(on({}), on({}, "/about"))).toBe(false);
    expect(sameElement(on({ source: { file: "a.astro", line: 3 } }), on({ source: { file: "a.astro", line: 4 } }))).toBe(false);
    expect(sameElement(on(null), on(null))).toBe(false);
  });
});

describe("a thread file written by an earlier version", () => {
  it("reads with a field and an author Outboard no longer knows", async () => {
    const old = { ...thread("Do you ship to Canada?", "visitor"), question: { key: "do you ship to canada", count: 2, lastAt: "2026-10-04T10:00:00.000Z" } };
    const store = seededStore();
    await store.commit("main", [{ path: "outboard/threads/main/1.json", content: new TextEncoder().encode(JSON.stringify(old)) }], "Seed", { name: "Test", email: "test@example.com" });
    const { outboard } = testOutboard({ store });
    const cobie = await signIn(outboard, "cobie@example.com");
    const { body } = await cobie.json("GET", "/outboard/api/threads?scope=main");
    expect(body.threads).toHaveLength(1);
    expect(body.threads[0].comments[0]).toMatchObject({ author: "visitor", body: "Do you ship to Canada?" });
    const replied = await cobie.json("POST", "/outboard/api/threads/main/1/comments", { body: "We do." });
    expect(replied.status).toBe(200);
  });
});
