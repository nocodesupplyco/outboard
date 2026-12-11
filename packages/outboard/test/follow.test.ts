// Editing a comment or a reply, and the agent following a thread it was
// asked into.

import { describe, expect, it } from "vitest";
import type { Thread } from "../src/server/types.js";
import type { Outboard } from "../src/server/index.js";
import { keywordFollower, type FollowRequest } from "../src/server/follow.js";
import { ORIGIN, signIn, testOutboard } from "./helpers.js";

async function agentReply(outboard: Outboard, body: string, state: "done" | "question" = "done") {
  const token = await outboard.agentToken("claude", "main");
  const call = (name: string, args: Record<string, unknown>) =>
    outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }));
  await call("start", { thread: "main/1" });
  await call("reply", { thread: "main/1", body, state });
}

const asked = { page: { path: "/pricing" }, anchor: { selector: "h2", offset: { x: 0.5, y: 0.5 } }, meta: {}, body: "@claude more space under the section heading" };

describe("editing comments", () => {
  it("lets the author change a reply's words and the first comment's, one commit each, marked edited", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { ...asked, body: "Heading looks off" });
    await cobie.json("POST", "/outboard/api/threads/main/1/comments", { body: "Ok loo" });
    const edited = await cobie.json<Thread>("PATCH", "/outboard/api/threads/main/1/comments/c2", { body: "Ok, looks good" });
    expect(edited.status).toBe(200);
    expect(edited.body.comments[1]).toMatchObject({ id: "c2", body: "Ok, looks good", edited: expect.any(String) });
    expect(store.commits.at(-1)!.message).toBe("Edit a comment on #1");
    const first = await cobie.json<Thread>("PATCH", "/outboard/api/threads/main/1/comments/c1", { body: "The heading looks off" });
    expect(first.body.comments[0]!.body).toBe("The heading looks off");
    // The same words again change nothing.
    const before = store.commits.length;
    await cobie.json("PATCH", "/outboard/api/threads/main/1/comments/c1", { body: "The heading looks off" });
    expect(store.commits.length).toBe(before);
  });

  it("keeps words their author's: an admin can't rewrite them, an empty edit is refused", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    await ana.json("POST", "/outboard/api/threads", { ...asked, body: "Ana's comment" });
    expect((await cobie.json("PATCH", "/outboard/api/threads/main/1/comments/c1", { body: "Cobie's words" })).status).toBe(403);
    expect((await ana.json("PATCH", "/outboard/api/threads/main/1/comments/c1", { body: "  " })).status).toBe(400);
    expect((await ana.json("PATCH", "/outboard/api/threads/main/1/comments/c9", { body: "x" })).status).toBe(404);
  });

  it("queues the agent when an edit adds its mention", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { ...asked, body: "Heading looks off" });
    const edited = await cobie.json<Thread>("PATCH", "/outboard/api/threads/main/1/comments/c1", { body: "@claude heading looks off, tighten it" });
    expect(edited.body.comments[0]!.mentions).toEqual(["claude"]);
    expect(edited.body.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
  });
});

describe("the agent follows a thread it was asked into", () => {
  it("picks up a later reply that asks for more, with no mention", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", asked);
    await agentReply(outboard, "Added 2rem under the heading.");
    const reply = await cobie.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "Can you make that the same on every section with a heading above content?" });
    expect(reply.body.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
  });

  it("stays out of a reply that only thanks it, or talks to someone else", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", asked);
    await agentReply(outboard, "Added 2rem under the heading.");
    expect((await cobie.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "Thanks!" })).body.agent).toMatchObject({ state: "done" });
    expect((await cobie.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "@ana can you check this on your phone?" })).body.agent).toMatchObject({ state: "done", passed: "c4" });
  });

  it("marks the reply it found nothing to do in, so the thread can say it saw it", async () => {
    const { outboard, store } = testOutboard({ follower: async (req) => /again/.test(req.comments.at(-1)!.body) });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", asked);
    await agentReply(outboard, "Added 2rem under the heading.");
    const quiet = await cobie.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "Lovely, thank you" });
    expect(quiet.body.agent).not.toHaveProperty("passed"); // the writer hasn't read it yet
    await outboard.idle();
    const t = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.agent).toMatchObject({ state: "done", passed: quiet.body.comments.at(-1)!.id });
    expect(store.commits.at(-1)!.message).toBe("Claude reads a reply on #1: nothing to do");
  });

  it("never follows a thread no agent was asked into", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { ...asked, body: "Heading looks off" });
    expect((await cobie.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "Please make it tighter" })).body.agent).toBeNull();
  });

  it("asks the writer when one is set up, while the reply is saved", async () => {
    const seen: FollowRequest[] = [];
    // What was committed when it was asked: the reply's own commit is still on its way.
    const saved: string[] = [];
    const { outboard, store } = testOutboard({ follower: async (req) => (seen.push(req), saved.push(store.commits.at(-1)!.message), /again/.test(req.comments.at(-1)!.body)) });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", asked);
    await agentReply(outboard, "Is 2rem enough?", "question");
    const quiet = await cobie.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "Hmm, let me think" });
    expect(quiet.body.agent).toMatchObject({ state: "question" });
    await outboard.idle();
    expect(seen.at(-1)).toMatchObject({ agent: "Claude", state: "question", mentions: [] });
    expect((await cobie.json("GET", "/outboard/api/threads")).body.threads[0].agent.state).toBe("question");

    const reply = await cobie.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "Try it again with 3rem" });
    expect(reply.body.agent).toMatchObject({ state: "question" }); // the answer doesn't wait on the writer
    await outboard.idle();
    const t = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.agent).toMatchObject({ state: "queued", requestedBy: "cobie" });
    expect(store.commits.at(-1)!.message).toBe("Claude picks up a reply on #1");
    expect(seen.at(-1)!.comments.at(-1)!.body).toBe("Try it again with 3rem");
    // Asked before the reply's commit: the newest then was the last reading's.
    expect(saved.at(-1)).toBe("Claude reads a reply on #1: nothing to do");
  });

  it("lists the reply it follows as the request in the agent's queue", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", asked);
    await agentReply(outboard, "Added 2rem under the heading.");
    await cobie.json("POST", "/outboard/api/threads/main/1/comments", { body: "Now make it tighter on mobile" });
    const token = await outboard.agentToken("claude", "main");
    const res = await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "queue", arguments: {} } }) }));
    const queue = JSON.parse((await res!.json()).result.content[0].text);
    expect(queue[0]).toMatchObject({ thread: "main/1", excerpt: "Now make it tighter on mobile" });
  });
});

describe("keywordFollower", () => {
  const req = (body: string, extra: Partial<FollowRequest> = {}): FollowRequest => ({ agent: "Claude", comments: [{ author: "cobie", agent: false, body }], state: "done", mentions: [], ...extra });
  it("reads requests as requests and thanks as thanks", () => {
    expect(keywordFollower(req("a bit tighter please"))).toBe(true);
    expect(keywordFollower(req("what about the footer?"))).toBe(true);
    expect(keywordFollower(req("Thanks!"))).toBe(false);
    expect(keywordFollower(req("looks good"))).toBe(false);
    expect(keywordFollower(req("2rem", { state: "question" }))).toBe(true);
    expect(keywordFollower(req("can you look", { mentions: ["ana"] }))).toBe(false);
  });
});
