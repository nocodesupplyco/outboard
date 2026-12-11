// Claude Code as a person: a person token, and tools that act
// through Outboard's own routes as them.

import { describe, expect, it } from "vitest";
import { ORIGIN, PNG_1PX, seededStore, signIn, testOutboard, USERS, type Client } from "./helpers.js";
import { PERSON_TOOLS, Signer, type Outboard } from "../src/server/index.js";

let ids = 0;
async function rpc(outboard: Outboard, token: string, method: string, params: Record<string, unknown> = {}) {
  const res = (await outboard.handle(
    new Request(`${ORIGIN}/outboard/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++ids, method, params }),
    }),
  ))!;
  return { status: res.status, body: await res.json() };
}
async function tool(outboard: Outboard, token: string, name: string, args: Record<string, unknown> = {}) {
  const { body } = await rpc(outboard, token, "tools/call", { name, arguments: args });
  const result = body.result as { content: { type: string; text?: string; data?: string }[]; isError?: boolean };
  const text = result.content.find((c) => c.type === "text")?.text ?? "";
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* plain words */
  }
  return { ...result, text, json };
}
async function tokenFor(person: Client): Promise<string> {
  const res = await person.json("POST", "/outboard/api/connect", {});
  expect(res.status).toBe(200);
  return res.body.token;
}

async function seeded(store = seededStore()) {
  const { outboard } = testOutboard({ store });
  const cobie = await signIn(outboard, "cobie@example.com");
  const ana = await signIn(outboard, "ana@example.com");
  const bo = await signIn(outboard, "bo@example.com");
  await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing", title: "Pricing" }, anchor: { selector: "h2", offset: { x: 0.5, y: 0.5 } }, meta: {}, body: "The plans heading is too long", screenshot: `data:image/png;base64,${PNG_1PX}` });
  await ana.json("POST", "/outboard/api/threads", { page: { path: "/blog/launch" }, anchor: null, meta: {}, body: "Typo in the second paragraph, @cobie" });
  await bo.json("POST", "/outboard/api/threads", { page: { path: "/blog/hello" }, anchor: null, meta: {}, body: "Love this post" });
  return { outboard, store, cobie, ana, bo };
}

describe("Claude Code as a person", () => {
  it("mints a token for the signed-in person, and introduces them on initialize", async () => {
    const { outboard, ana } = await seeded();
    const res = await ana.json("POST", "/outboard/api/connect", {});
    expect(res.body.url).toBe(`${ORIGIN}/outboard/mcp`);
    expect(res.body.command).toBe(`claude mcp add --transport http outboard ${ORIGIN}/outboard/mcp --header "Authorization: Bearer ${res.body.token}"`);
    // Signed out, nothing.
    const anon = await outboard.handle(new Request(`${ORIGIN}/outboard/api/connect`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(anon!.status).toBe(401);

    const init = await rpc(outboard, res.body.token, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.body.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(init.body.result.instructions).toContain("You act for Ana Ruiz (@ana), as them");
    expect(init.body.result.instructions).toContain("Their role, Editor, lets them comment, edit and start releases, publish.");
    const tools = await rpc(outboard, res.body.token, "tools/list");
    expect(tools.body.result.tools.map((t: { name: string }) => t.name)).toEqual(PERSON_TOOLS.map((t) => t.name));
    expect((await rpc(outboard, res.body.token, "prompts/list")).body.result.prompts).toEqual([]);
    // A person's token is not an agent's, and the queue tools aren't theirs.
    expect((await rpc(outboard, res.body.token, "tools/call", { name: "queue", arguments: {} })).body.error.code).toBe(-32602);
  });

  it("lists threads across scopes and narrows them", async () => {
    const { outboard, cobie } = await seeded();
    const token = await tokenFor(cobie);
    const all = await tool(outboard, token, "list_threads");
    expect(all.json.total).toBe(3);
    expect(all.json.threads.map((t: { id: string }) => t.id)).toEqual(["main/3", "main/2", "main/1"]);
    expect(all.json.threads[2]).toMatchObject({ id: "main/1", page: "/pricing", title: "Pricing", open: true, by: "cobie", excerpt: "The plans heading is too long", replies: 0 });
    expect((await tool(outboard, token, "list_threads", { page: "/blog/*" })).json.threads.map((t: { id: string }) => t.id)).toEqual(["main/3", "main/2"]);
    expect((await tool(outboard, token, "list_threads", { page: "/pricing" })).json.total).toBe(1);
    expect((await tool(outboard, token, "list_threads", { query: "TYPO" })).json.threads[0].id).toBe("main/2");
    // Mine: started by me, or mentioning me.
    expect((await tool(outboard, token, "list_threads", { mine: true })).json.threads.map((t: { id: string }) => t.id)).toEqual(["main/2", "main/1"]);
    expect((await tool(outboard, token, "list_threads", { limit: 1, offset: 1 })).json).toMatchObject({ total: 3, offset: 1, shown: 1, threads: [{ id: "main/2" }] });
    expect((await tool(outboard, token, "list_threads", { status: "resolved" })).json.total).toBe(0);
    expect((await tool(outboard, token, "list_threads", { scope: "nope" })).isError).toBe(true);
  });

  it("gets a thread with its branch and screenshot", async () => {
    const { outboard, cobie } = await seeded();
    const token = await tokenFor(cobie);
    const got = await tool(outboard, token, "get_thread", { thread: "main/1" });
    expect(got.json).toMatchObject({ id: "main/1", branch: "main", pageUrl: `${ORIGIN}/pricing`, anchor: { selector: "h2" } });
    expect(got.json.$schema).toBeUndefined();
    expect(got.content.find((c) => c.type === "image")?.data).toBe(PNG_1PX);
    expect((await tool(outboard, token, "get_thread", { thread: "main/9" })).isError).toBe(true);
  });

  it("comments, replies, resolves, reopens and tags as the person, one commit each", async () => {
    const { outboard, store, ana } = await seeded();
    const token = await tokenFor(ana);
    const before = store.commits.length;

    const started = await tool(outboard, token, "comment", { page: "/about", body: "@claude add our address" });
    expect(started.text).toBe("Started main/4 on /about. claude has the request.");
    expect(store.commits.at(-1)).toMatchObject({ author: { name: "Ana Ruiz", email: "ana@example.com" } });

    expect((await tool(outboard, token, "reply", { thread: "main/3", body: "Thanks, Bo" })).text).toBe("Replied on main/3.");
    const resolved = await tool(outboard, token, "resolve", { threads: ["main/2", "main/3", "main/9", "nope"] });
    expect(resolved.text.split("\n")).toEqual(["main/2: resolved.", "main/3: resolved.", "main/9: there is no such thread.", "“nope” isn’t a thread id like main/3."]);
    expect(resolved.isError).toBeUndefined();
    expect((await tool(outboard, token, "resolve", { threads: ["main/2"] })).text).toBe("main/2: already resolved.");
    expect((await tool(outboard, token, "reopen", { threads: ["main/2"] })).text).toBe("main/2: reopened.");
    expect((await tool(outboard, token, "resolve", { threads: ["main/9"] })).isError).toBe(true);

    // The keyword tagger already said "copy" on both, and "content" on the typo.
    const tagged = await tool(outboard, token, "tag", { threads: ["main/1", "main/2"], add: ["design", "seo"], remove: ["seo", "copy"] });
    expect(tagged.text).toBe("main/1: design.\nmain/2: content, design.");
    expect((await tool(outboard, token, "tag", { threads: ["main/1"], add: ["design"] })).text).toBe("main/1: unchanged.");

    // comment, reply, 2 resolves, reopen, 2 tags: seven commits, all Ana's.
    const mine = store.commits.slice(before);
    expect(mine).toHaveLength(7);
    expect(new Set(mine.map((c) => c.author.email))).toEqual(new Set(["ana@example.com"]));
  });

  it("does what the person's role allows, and says why not in the route's words", async () => {
    const { outboard, cobie, bo } = await seeded();
    const boToken = await tokenFor(bo);
    const refused = await tool(outboard, boToken, "create_release", { name: "Spring launch" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe("Your role can comment, but not start releases.");

    const token = await tokenFor(cobie);
    expect((await tool(outboard, token, "create_release", { name: "Spring launch" })).text).toBe("Started “Spring launch” (spring-launch) on outboard/spring-launch. Its branch is checked out now.");
    await tool(outboard, token, "comment", { page: "/pricing", body: "In the release", scope: "spring-launch" });
    const releases = await tool(outboard, token, "list_releases");
    expect(releases.json).toMatchObject({ active: "spring-launch", releases: [{ slug: "spring-launch", name: "Spring launch", status: "draft", branch: "outboard/spring-launch", startedBy: "cobie", openThreads: 1 }] });
    // Without a scope, the release's threads are listed too.
    expect((await tool(outboard, token, "list_threads")).json.threads[0].id).toBe("spring-launch/1");

    const changes = await tool(outboard, token, "release_changes", { release: "spring-launch" });
    expect(changes.json.conversation).toEqual({ total: 1, open: 1 });
    expect((await tool(outboard, boToken, "publish", { release: "spring-launch" })).text).toBe("Your role can’t publish. Ask someone who can to review the release and publish it.");
    expect((await tool(outboard, token, "publish", { release: "spring-launch" })).text).toBe("Published “Spring launch”.");
    expect((await tool(outboard, token, "list_releases")).json.releases[0]).toMatchObject({ status: "published", publishedBy: "cobie" });
  });

  it("checks a page with QA, and locally only the checked-out scope", async () => {
    const siteFetch = (async () => new Response(`<html><head><title>About</title></head><body><main><h1>About</h1><img src="/a.png"></main></body></html>`, { headers: { "content-type": "text/html" } })) as typeof fetch;
    const { outboard } = testOutboard({ siteFetch, spell: null, qaExternal: false });
    const cobie = await signIn(outboard, "cobie@example.com");
    const token = await tokenFor(cobie);
    const qa = await tool(outboard, token, "qa_page", { path: "/about" });
    expect(qa.json.checked[0]).toMatchObject({ path: "/about", title: "About" });
    expect(qa.json.filed).toBeGreaterThan(0);
    await tool(outboard, token, "create_release", { name: "Later" });
    const elsewhere = await tool(outboard, token, "qa_page", { path: "/about", scope: "main" });
    expect(elsewhere.isError).toBe(true);
    expect(elsewhere.text).toContain("Here QA reads the pages the dev server renders, which are the draft “later”’s.");
    expect((await tool(outboard, token, "qa_page", {})).isError).toBe(true);
  });

  it("refuses a token once its person leaves, when it was issued before their tokensFrom, or once it expires", async () => {
    const { outboard, store, ana } = await seeded();
    const token = await tokenFor(ana);
    expect((await rpc(outboard, token, "ping")).status).toBe(200);

    const users = (extra: Record<string, unknown>) => JSON.stringify({ ...USERS, users: USERS.users.map((u) => (u.handle === "ana" ? { ...u, ...extra } : u)) });
    store.put("main", "outboard/users.json", users({ tokensFrom: new Date(Date.now() + 60_000).toISOString() }));
    const revoked = await rpc(outboard, token, "ping");
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.message).toContain("this token was revoked, or its person has left Outboard");
    store.put("main", "outboard/users.json", users({ tokensFrom: "2020-01-01T00:00:00Z" }));
    expect((await rpc(outboard, token, "ping")).status).toBe(200);

    store.put("main", "outboard/users.json", JSON.stringify({ ...USERS, users: USERS.users.filter((u) => u.handle !== "ana") }));
    expect((await rpc(outboard, token, "ping")).status).toBe(401);

    const expired = await new Signer("test-secret-0123456789abcdef0123456789").sign({ typ: "person", email: "cobie@example.com", iat: 0, exp: Date.now() - 1 });
    expect((await rpc(outboard, expired, "ping")).status).toBe(401);
  });
});
