// MCP as raw JSON-RPC over handle(): the wire format, auth, and every tool.

import { describe, expect, it } from "vitest";
import { ORIGIN, PNG_1PX, signIn, testOutboard } from "./helpers.js";
import type { Outboard } from "../src/server/index.js";
import { areaWords } from "../src/server/mcp.js";

async function rpc(outboard: Outboard, token: string | null, message: unknown, headers: Record<string, string> = {}) {
  const res = (await outboard.handle(
    new Request(`${ORIGIN}/outboard/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: typeof message === "string" ? message : JSON.stringify(message),
    }),
  ))!;
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, res };
}

let ids = 0;
const call = (outboard: Outboard, token: string, name: string, args: Record<string, unknown>) => rpc(outboard, token, { jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name, arguments: args } });
const textOf = (r: { body: { result: { content: { type: string; text?: string }[] } } }) => r.body.result.content.find((c) => c.type === "text")!.text!;

async function seeded() {
  const { outboard, store } = testOutboard();
  const cobie = await signIn(outboard, "cobie@example.com");
  await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: { selector: "h2", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path: "b.plans.title" } }, meta: {}, body: "@claude say “Plans that grow with you”", screenshot: `data:image/png;base64,${PNG_1PX}` });
  await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "No agent here" });
  const token = await outboard.agentToken("claude", "main");
  return { outboard, store, cobie, token };
}

describe("MCP wire", () => {
  it("answers GET with 405 and refuses a missing or bad token", async () => {
    const { outboard } = testOutboard();
    const get = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`)))!;
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    expect((await rpc(outboard, null, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect((await rpc(outboard, "nope.nope", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    // A session token is not an agent token.
    const cobie = await signIn(outboard, "cobie@example.com");
    const session = cobie.cookie.match(/outboard_session=([^;]+)/)![1]!;
    expect((await rpc(outboard, session, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });

  it("negotiates the protocol version on initialize", async () => {
    const { outboard } = testOutboard();
    const token = await outboard.agentToken("claude");
    const init = await rpc(outboard, token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(init.body.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {}, prompts: {} }, serverInfo: { name: "outboard" } });
    expect(init.body.result.instructions).toContain("You edit the test site.");
    const old = await rpc(outboard, token, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    expect(old.body.result.protocolVersion).toBe("2025-03-26");
    const future = await rpc(outboard, token, { jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2099-01-01" } });
    expect(future.body.result.protocolVersion).toBe("2025-06-18");
  });

  it("accepts notifications with 202, pings, and reports errors the JSON-RPC way", async () => {
    const { outboard } = testOutboard();
    const token = await outboard.agentToken("claude");
    const note = await rpc(outboard, token, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(note.status).toBe(202);
    expect(note.body).toBeNull();
    expect((await rpc(outboard, token, { jsonrpc: "2.0", id: 7, method: "ping" })).body).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
    expect((await rpc(outboard, token, { jsonrpc: "2.0", id: 8, method: "nope" })).body.error.code).toBe(-32601);
    expect((await rpc(outboard, token, "{bad json")).body.error.code).toBe(-32700);
    expect((await rpc(outboard, token, [{ jsonrpc: "2.0", id: 1, method: "ping" }])).body.error.code).toBe(-32600);
    expect((await rpc(outboard, token, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "nope" } })).body.error.code).toBe(-32602);
    expect((await rpc(outboard, token, { jsonrpc: "2.0", id: 10, method: "ping" }, { "mcp-protocol-version": "1999-01-01" })).status).toBe(400);
    expect((await rpc(outboard, token, { jsonrpc: "2.0", id: 11, method: "ping" }, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("lists the tools and the work_queue prompt", async () => {
    const { outboard } = testOutboard();
    const token = await outboard.agentToken("claude");
    const tools = await rpc(outboard, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(tools.body.result.tools.map((t: { name: string }) => t.name)).toEqual(["queue", "get_request", "start", "reply", "release_pages", "check_formatting", "run_qa", "post_review", "capture"]);
    for (const t of tools.body.result.tools) expect(t.inputSchema.type).toBe("object");
    const prompts = await rpc(outboard, token, { jsonrpc: "2.0", id: 2, method: "prompts/list" });
    expect(prompts.body.result.prompts[0].name).toBe("work_queue");
    const prompt = await rpc(outboard, token, { jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "work_queue" } });
    expect(prompt.body.result.messages[0].content.text).toContain("change that corpus entry first");
  });
});

describe("release_pages", () => {
  it("lists a release's pages and adds and takes out pages, as the agent, within its token's scope", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: {}, body: "Tighter" });
    const token = await outboard.agentToken("claude", "spring");
    const added = await call(outboard, token, "release_pages", { add: ["/about"] });
    expect(added.body.result.content[0].text).toBe("Added /about.");
    expect(JSON.parse(added.body.result.content[1].text)).toEqual([
      { path: "/pricing", status: null, kept: false, comments: 1 },
      { path: "/about", status: null, kept: true, comments: 0 },
    ]);
    expect(store.commits.at(-1)).toMatchObject({ message: "Add /about to “Spring”", author: { name: "Claude" } });
    const out = await call(outboard, token, "release_pages", { remove: ["/about"] });
    expect(JSON.parse(out.body.result.content[1].text).map((p: { path: string }) => p.path)).toEqual(["/pricing"]);
    const other = await call(outboard, token, "release_pages", { scope: "main" });
    expect(other.body.result.isError).toBe(true);
  });
});

describe("run_qa", () => {
  it("runs QA mode's own check as the agent, in its token's scope", async () => {
    const page = `<html lang="en"><head><title>Pricing</title></head><body><main><h1>Plans</h1><p>Pick the the plan.</p></main></body></html>`;
    const siteFetch = (async (input: RequestInfo | URL) => (new URL(String(input)).pathname === "/pricing" ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 }))) as typeof fetch;
    const { outboard, store } = testOutboard({ siteFetch, spell: null, qaExternal: false, localUrl: "http://site.test" });
    const token = await outboard.agentToken("claude", "main");
    const out = await call(outboard, token, "run_qa", { path: "/pricing" });
    expect(textOf(out)).toMatch(/^I checked \/pricing and found 2 problems\./);
    expect(store.commits.at(-1)).toMatchObject({ message: "QA: 2 findings on /pricing", author: { name: "Claude" } });
    expect((await call(outboard, token, "run_qa", { release: true })).body.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^No release is active/) }] });
    expect((await call(outboard, token, "run_qa", {})).body.result.isError).toBe(true);
    expect((await call(outboard, token, "run_qa", { path: "/pricing", scope: "spring" })).body.result.isError).toBe(true);
  });
});

describe("an area in words", () => {
  it("names the part of the element a comment marked", () => {
    expect(areaWords({ x: 0.1, y: 0, w: 0.5, h: 0.4 })).toBe("from 10% to 60% of its width and 0% to 40% of its height");
  });
});

describe("MCP tools", () => {
  it("get_request lists the files people attached, pictures and text as content", async () => {
    const { outboard, cobie, token } = await seeded();
    await cobie.json("POST", "/outboard/api/threads/main/1/comments", { body: "@claude this logo, and the prices", files: [{ name: "logo.png", data: PNG_1PX }, { name: "prices.csv", data: Buffer.from("plan,price").toString("base64") }, { name: "brief.pdf", data: Buffer.from("%PDF-1.4").toString("base64") }] });
    const req = await call(outboard, token, "get_request", { thread: "main/1" });
    const request = JSON.parse(textOf(req));
    expect(request.files).toEqual([
      { file: "1.c2.logo.png", name: "logo.png", type: "image/png", by: "cobie", path: "outboard/threads/main/1.c2.logo.png", branch: "main" },
      { file: "1.c2.prices.csv", name: "prices.csv", type: "text/csv", by: "cobie", path: "outboard/threads/main/1.c2.prices.csv", branch: "main" },
      { file: "1.c2.brief.pdf", name: "brief.pdf", type: "application/pdf", by: "cobie", path: "outboard/threads/main/1.c2.brief.pdf", branch: "main" },
    ]);
    const content = req.body.result.content as { type: string; text?: string }[];
    expect(content.filter((c) => c.type === "image")).toHaveLength(2);
    expect(content.some((c) => c.type === "text" && c.text!.includes("plan,price"))).toBe(true);
  });

  it("queue → get_request → start → reply with a screenshot", async () => {
    const { outboard, store, cobie, token } = await seeded();
    const queue = JSON.parse(textOf(await call(outboard, token, "queue", {})));
    expect(queue).toEqual([expect.objectContaining({ thread: "main/1", page: "/pricing", url: `${ORIGIN}/pricing`, requestedBy: "cobie" })]);

    const req = await call(outboard, token, "get_request", { thread: "main/1" });
    const request = JSON.parse(textOf(req));
    expect(request).toMatchObject({ thread: "main/1", branch: "main", pageUrl: `${ORIGIN}/pricing`, anchor: { field: { entry: "pages/pricing" } } });
    expect(request.guidance).toContain("pages/pricing");
    const image = req.body.result.content.find((c: { type: string }) => c.type === "image");
    expect(image).toEqual({ type: "image", mimeType: "image/png", data: PNG_1PX });

    await call(outboard, token, "start", { thread: "main/1" });
    expect(store.commits.at(-1)).toMatchObject({ message: "Claude started on #1", author: { name: "Claude", email: "claude@outboard.local" } });
    let t = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.agent.state).toBe("working");
    expect(t.comments.some((c: { kind?: string }) => c.kind === "system")).toBe(false);
    expect(JSON.parse(textOf(await call(outboard, token, "queue", {})))).toEqual([]);

    const reply = await call(outboard, token, "reply", { thread: "main/1", body: "Changed the heading to “Plans that grow with you”.", state: "done", screenshot: { url: "/pricing", selector: "h2" } });
    expect(reply.body.result.isError).toBeUndefined();
    t = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.agent.state).toBe("done");
    expect(t.comments.at(-1)).toMatchObject({ id: "c2", kind: "agent", author: "claude", attachments: ["1.c2.png"] });
    expect(store.commits.at(-1)).toMatchObject({ message: "Reply on #1", paths: ["outboard/threads/main/1.json", "outboard/threads/main/1.c2.png"] });
    expect((await cobie.call("GET", "/outboard/api/files/main/1.c2.png")).status).toBe(200);

    // The person hears about it.
    const kinds = (await cobie.json("GET", "/outboard/api/notifications")).body.items.map((i: { kind: string }) => i.kind);
    expect(kinds).toContain("done");
  });

  it("asks a question with inline data, and errors as tool results", async () => {
    const { outboard, cobie, token } = await seeded();
    const q = await call(outboard, token, "reply", { thread: "main/1", body: "Which plan?", state: "question", screenshot: { data: PNG_1PX } });
    expect(q.body.result.isError).toBeUndefined();
    const t = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.agent.state).toBe("question");
    expect(t.comments.at(-1)).toMatchObject({ kind: "question", attachments: ["1.c2.png"] });

    for (const [name, args, pattern] of [
      ["get_request", { thread: "main/99" }, /no comment #99/],
      ["get_request", { thread: "../1" }, /thread id/],
      ["reply", { thread: "main/1", body: "", state: "done" }, /empty/],
      ["reply", { thread: "main/1", body: "x", state: "finished" }, /state/],
      ["reply", { thread: "main/1", body: "x", state: "done", screenshot: { data: "bm90IGFuIGltYWdl" } }, /not a WebP or PNG/],
      ["get_request", { thread: "q1/1" }, /serves general feedback/],
      ["queue", { scope: "q1" }, /serves general feedback/],
    ] as const) {
      const r = await call(outboard, token, name, args);
      expect(r.body.result.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
      expect(textOf(r)).toMatch(pattern);
    }
  });

  it("serves every scope with a * token, and refuses an agent outboard.json does not name", async () => {
    const { outboard, cobie } = await seeded();
    await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "@claude on the release" });
    const all = await outboard.agentToken("claude", "*");
    expect(JSON.parse(textOf(await call(outboard, all, "queue", {}))).map((q: { thread: string }) => q.thread)).toEqual(["main/1", "q1/1"]);
    // An agent outboard.json doesn't name has no key that works.
    const ghost = await outboard.agentToken("ghost", "*");
    const r = await call(outboard, ghost, "queue", {});
    expect(r.status).toBe(401);
  });

  it("captures through the capturer, and says so when there is none", async () => {
    const { outboard, token } = await seeded();
    const shot = await call(outboard, token, "capture", { url: "/pricing", selector: "h2" });
    expect(shot.body.result.content[0]).toMatchObject({ type: "image", mimeType: "image/png" });

    const { outboard: bare } = testOutboard({ capturer: { capture: async () => Promise.reject(new (await import("../src/server/capture.js")).CaptureUnavailable("Screenshots need playwright-core")) } });
    const t = await bare.agentToken("claude");
    const r = await call(bare, t, "capture", { url: "/" });
    expect(r.body.result.isError).toBe(true);
    expect(textOf(r)).toContain("playwright-core");
  });

  it("aims a local agent's captures at the server it talks to, a remote one's at the site", async () => {
    const seen: string[] = [];
    const { outboard } = testOutboard({ siteUrl: "https://staging.example", capturer: { capture: async (o: { url: string }) => (seen.push(o.url), new Uint8Array(Buffer.from(PNG_1PX, "base64"))) } as never });
    const token = await outboard.agentToken("claude", "*");
    await call(outboard, token, "capture", { url: "/pricing" });
    expect(seen[0]).toBe(`${ORIGIN}/pricing`);
    await outboard.handle(
      new Request("https://staging.example/outboard/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}`, origin: "https://staging.example" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/call", params: { name: "capture", arguments: { url: "/pricing" } } }),
      }),
    );
    expect(seen[1]).toBe("https://staging.example/pricing");
  });
});

