// The release's chat: a message is a thread pinned to nothing on the
// active release; an @mention queues the agent, which is told what a chat
// message is, a new page included.

import { describe, expect, it } from "vitest";
import { isChat } from "../src/server/threads.js";
import type { Outboard } from "../src/server/index.js";
import { ORIGIN, signIn, testOutboard } from "./helpers.js";

async function rpc(outboard: Outboard, token: string, name: string, args: Record<string, unknown>) {
  const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })))!;
  const body = await res.json();
  return JSON.parse(body.result.content.find((c: { type: string }) => c.type === "text").text);
}

describe("isChat", () => {
  it("is a thread pinned to nothing that is not a page request", () => {
    expect(isChat({ anchor: null })).toBe(true);
    expect(isChat({ anchor: { selector: "h1", offset: { x: 0, y: 0 } } })).toBe(false);
    expect(isChat({ anchor: null, request: { kind: "page" } })).toBe(false);
  });
});

describe("chat messages", () => {
  it("post with no pin, stay unqueued without a mention, and queue the agent with one", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const plain = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "Who's looking at the pricing copy?" });
    expect(plain.status).toBe(201);
    expect(plain.body.anchor).toBeNull();
    expect(plain.body.agent).toBeNull();
    const asked = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude can you make me a careers page with our two open roles?" });
    expect(asked.status).toBe(201);
    expect(asked.body.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
  });

  it("tell the agent it's a chat message, and how to build a page it asks for", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude make me a careers page" });
    const token = await outboard.agentToken("claude", "main");
    const req = await rpc(outboard, token, "get_request", { thread: "main/1" });
    expect(req.guidance).toContain("a message in the release's chat");
    expect(req.guidance).toContain("If it asks for a new page, choose a path");
    expect(req.guidance).not.toContain("Find the element");
  });
});
