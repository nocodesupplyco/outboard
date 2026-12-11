// Review items: an agent's item for people to review, as a thread
// carrying `review` — posted over MCP, listed in the inbox of the people it
// is for, decided by one of its actions.

import { describe, expect, it } from "vitest";
import { signIn, testOutboard, ORIGIN } from "./helpers.js";
import type { Outboard } from "../src/server/index.js";
import { createReview, decideReview, deriveNotifications, labelOf, parseReview, ReviewError, reviewFor } from "../src/server/index.js";
import { isChat } from "../src/server/threads.js";
import { visibleThreads } from "../src/overlay/list.js";
import type { AgentConfig, Thread } from "../src/server/types.js";

const AGENTS: AgentConfig[] = [{ id: "claude", name: "Claude", context: "", skills: [] }];
const IDEA = {
  type: "seo.finding",
  title: "Answer “Do you offer refunds?” on /pricing",
  key: "refunds",
  to: ["admin"],
  blocks: [
    { kind: "quote", text: "Do you offer refunds?", cite: "Asked on /pricing" },
    { kind: "facts", items: [{ label: "Asked", value: "14 times" }] },
    { kind: "diff", label: "FAQ", before: "", after: "Yes, within 30 days." },
  ],
  actions: [
    { kind: "agent", label: "Write it", ask: "Add a refunds answer to the pricing FAQ." },
    { kind: "dismiss", label: "Not now" },
    { kind: "page", path: "/pricing" },
  ],
};

const at = "2026-10-20T12:00:00.000Z";

function review(): Thread {
  return createReview({ scope: "main", number: 4, review: parseReview(IDEA), summary: "Visitors keep asking this.", page: { path: "/pricing" }, author: "claude", at });
}

describe("a review item", () => {
  it("is checked and trimmed from an agent's JSON, and says what's wrong as a sentence", () => {
    const r = parseReview({ ...IDEA, title: "  Spaces  " });
    expect(r.title).toBe("Spaces");
    expect(r.actions.map(labelOf)).toEqual(["Write it", "Not now", "Go to page"]);
    expect(() => parseReview({ ...IDEA, type: "Not A Type" })).toThrow(ReviewError);
    expect(() => parseReview({ ...IDEA, blocks: [{ kind: "html", html: "<b>" }] })).toThrow(/blocks\[0\]\.kind/);
    expect(() => parseReview({ ...IDEA, actions: [{ kind: "link", href: "javascript:alert(1)", label: "Go" }] })).toThrow(/http/);
    expect(() => parseReview({ ...IDEA, actions: [{ kind: "page", path: "//evil.example" }] })).toThrow(/path on the site/);
    expect(() => parseReview({ ...IDEA, actions: [{ kind: "dismiss" }, { kind: "dismiss" }] })).toThrow(/same label/);
  });

  it("is a thread pinned to nothing, the agent's words first — not a chat message", () => {
    const t = review();
    expect(t).toMatchObject({ id: "main/4", anchor: null, page: { path: "/pricing" }, agent: null, review: { type: "seo.finding" } });
    expect(t.comments[0]).toMatchObject({ author: "claude", kind: "agent", body: "Visitors keep asking this." });
    expect(isChat(t)).toBe(false);
    expect(visibleThreads([t], { tab: "open", query: "", sort: "newest", tags: [] })).toEqual([]);
  });

  it("is in the inbox of the people and roles it's for", () => {
    const t = review();
    expect(reviewFor(t.review!, "cobie", "admin")).toBe(true);
    expect(reviewFor(t.review!, "bo", "commenter")).toBe(false);
    expect(deriveNotifications([t], "cobie", ["claude"], { role: "admin" })).toMatchObject([{ id: "main/4#c1", kind: "review", by: "claude" }]);
    expect(deriveNotifications([t], "bo", ["claude"], { role: "commenter" })).toEqual([]);
    const everyone = { ...t, review: { ...t.review!, to: undefined } } as Thread;
    expect(deriveNotifications([everyone], "bo", ["claude"], { role: "commenter" })).toHaveLength(1);
  });

  it("is decided by an action: asking the agent queues it on the item; dismissing resolves it; undo reopens", () => {
    const base = { by: "cobie", at, known: ["cobie", "claude"], agents: AGENTS };
    const asked = decideReview(review(), { ...base, label: "Write it" });
    expect(asked.review!.decided).toEqual({ by: "cobie", at, label: "Write it" });
    expect(asked.comments.at(-1)).toMatchObject({ author: "cobie", body: "@claude Add a refunds answer to the pricing FAQ.", mentions: ["claude"] });
    expect(asked.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
    expect(() => decideReview(asked, { ...base, label: "Not now" })).toThrow(/already chosen/);
    // Undone before the agent starts, the ask goes with it; once it's working, the work stands.
    const taken = decideReview(asked, { ...base, label: null });
    expect(taken.comments).toHaveLength(1);
    expect(taken.agent).toBeNull();
    const working = { ...asked, agent: { ...asked.agent!, state: "working" as const } };
    expect(decideReview(working, { ...base, label: null }).comments).toHaveLength(2);

    const dismissed = decideReview(review(), { ...base, label: "Not now" });
    expect(dismissed.resolved).toEqual({ by: "cobie", at });
    expect(dismissed.agent).toBeNull();
    const undone = decideReview(dismissed, { ...base, label: null });
    expect(undone.resolved).toBeNull();
    expect(undone.review!.decided).toBeNull();

    expect(() => decideReview(review(), { ...base, label: "Go to page" })).toThrow(/no action/);
    expect(() => decideReview(review(), { ...base, label: "Write it", allow: "none" })).toThrow(/role/);
  });
});

async function rpc(outboard: Outboard, token: string, name: string, args: Record<string, unknown>) {
  const res = (await outboard.handle(
    new Request(`${ORIGIN}/outboard/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  ))!;
  return (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
}

describe("posting and deciding over the wire", () => {
  it("an agent posts with post_review, posts again by key to update, and a person decides it", async () => {
    const { outboard } = testOutboard();
    const token = await outboard.agentToken("claude", "main");
    const posted = await rpc(outboard, token, "post_review", { ...IDEA, summary: "Visitors keep asking this.", page: "/pricing" });
    expect(posted.result.content[0]!.text).toContain("Posted main/1");
    const again = await rpc(outboard, token, "post_review", { ...IDEA, title: "Answer refunds on /pricing" });
    expect(again.result.content[0]!.text).toContain("Updated main/1");
    const bad = await rpc(outboard, token, "post_review", { ...IDEA, type: "BAD" });
    expect(bad.result.isError).toBe(true);

    const cobie = await signIn(outboard, "cobie@example.com");
    const inbox = await cobie.json("GET", "/outboard/api/notifications");
    expect(inbox.body.items).toMatchObject([{ kind: "review", thread: "main/1" }]);
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("GET", "/outboard/api/notifications")).body.items).toEqual([]);

    const decided = await cobie.json("POST", "/outboard/api/threads/main/1/review", { action: "Write it" });
    expect(decided.status).toBe(200);
    expect(decided.body).toMatchObject({ review: { title: "Answer refunds on /pricing", decided: { by: "cobie", label: "Write it" } }, agent: { id: "claude", state: "queued" } });
    expect((await cobie.json("POST", "/outboard/api/threads/main/1/review", { action: "Not now" })).status).toBe(409);
    // A decided item is left alone when the agent posts its key again.
    expect((await rpc(outboard, token, "post_review", IDEA)).result.content[0]!.text).toContain("Left main/1 alone");

    // The agent's work on it reads like any request, with the item in it.
    const req = await rpc(outboard, token, "get_request", { thread: "main/1" });
    expect(req.result.content[0]!.text).toContain("\"review\"");
    expect(req.result.content[0]!.text).toContain("review item");
  });
});
