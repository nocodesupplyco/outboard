import { describe, expect, it } from "vitest";
import { handleAliases, normalizeUsers, patchMe, patchUsers, normalizeConfig } from "../src/server/config.js";
import { renameInRelease, renameInThread, renameMentions } from "../src/server/handles.js";
import type { Release, Thread, UserEntry } from "../src/server/types.js";
import { CONFIG, signIn, testOutboard, USERS } from "./helpers.js";

const read = async (store: { read(b: string, p: string): Promise<Uint8Array | null> }, path: string) => JSON.parse(new TextDecoder().decode((await store.read("main", path))!));

describe("an edited handle", () => {
  it("reads old mentions as the new handle, by the rule a mention is read by", () => {
    const aliases = new Map([["bo", "bob"]]);
    expect(renameMentions("@bo can you look? cc (@bo-) bo@example.com @bobby", aliases)).toBe("@bob can you look? cc (@bob-) bo@example.com @bobby");
    expect(renameMentions("@BO here", aliases)).toBe("@bob here");
    expect(renameMentions("nothing", new Map())).toBe("nothing");
  });

  it("names who someone is now everywhere a thread or a release names them", () => {
    const aliases = new Map([["bo", "bob"]]);
    const thread = {
      comments: [{ id: "c1", author: "bo", body: "@claude fix it", mentions: ["claude"], at: "" }, { id: "c2", author: "ana", body: "thanks @bo", mentions: ["bo"], at: "" }],
      tags: [{ name: "copy", by: "bo" }],
      agent: { id: "claude", state: "done", requestedBy: "bo", requestedAt: "", updatedAt: "" },
      resolved: { by: "bo", at: "" },
      review: { type: "x", title: "x", to: ["bo", "editor"], blocks: [], actions: [], decided: { by: "bo", at: "", label: "Ok" } },
    } as unknown as Thread;
    const now = renameInThread(thread, aliases);
    expect(now.comments.map((c) => [c.author, c.body, c.mentions])).toEqual([["bob", "@claude fix it", ["claude"]], ["ana", "thanks @bob", ["bob"]]]);
    expect(now.tags[0]!.by).toBe("bob");
    expect(now.agent!.requestedBy).toBe("bob");
    expect(now.resolved!.by).toBe("bob");
    expect(now.review!.to).toEqual(["bob", "editor"]);
    expect(now.review!.decided!.by).toBe("bob");
    // Nothing to change: the same object, so the thread cache is untouched.
    expect(renameInThread(thread, new Map([["zed", "z"]]))).toBe(thread);
    const release = renameInRelease({ createdBy: "bo", published: { by: "bo", at: "" }, publishes: [{ by: "bo", at: "" }] } as unknown as Release, aliases);
    expect([release.createdBy, release.published!.by, release.publishes![0]!.by]).toEqual(["bob", "bob", "bob"]);
  });

  it("keeps the old handle as theirs: nobody else takes it, they can take it back", () => {
    const config = normalizeConfig(CONFIG);
    const list = USERS.users.map((u) => (u.handle === "bo" ? { ...u, handle: "bob", was: "bo" } : u));
    const r = patchUsers(USERS, list, config);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const bo = (r.raw.users as Record<string, unknown>[]).find((u) => u.email === "bo@example.com")!;
    expect(bo).toMatchObject({ handle: "bob", formerly: ["bo"] });
    expect(bo).not.toHaveProperty("was");
    expect(handleAliases(normalizeUsers(r.raw, config.agents))).toEqual(new Map([["bo", "bob"]]));
    // Someone else can't be @bo now: Bo's old comments say it.
    const taken = patchUsers(r.raw, [...(r.raw.users as UserEntry[]), { email: "x@example.com", name: "X", handle: "bo", role: "editor" }], config);
    expect(taken.ok).toBe(false);
    expect(patchMe(r.raw, "ana", { handle: "bo" }).ok).toBe(false);
    expect(patchMe(r.raw, "ana", { handle: "claude" }, ["claude"]).ok).toBe(false);
    expect(patchMe(r.raw, "ana", { handle: "cobie" }).ok).toBe(false);
    // Bo can.
    const back = patchMe(r.raw, "bob", { handle: "bo" });
    expect(back.ok && (back.raw.users as Record<string, unknown>[]).find((u) => u.email === "bo@example.com")).toMatchObject({ handle: "bo", formerly: ["bob"] });
  });

  it("renames me from Settings: one commit, my session follows, my old comments and mentions read as me", async () => {
    const { outboard, store } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    await bo.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "The hero is too long." });
    await ana.json("POST", "/outboard/api/threads/main/1/comments", { body: "@bo agreed, shorter?" });
    const before = await read(store, "outboard/threads/main/1.json");

    const saved = await bo.json<{ user: { handle: string } }>("PUT", "/outboard/api/me", { handle: "@Bob" });
    expect(saved.status).toBe(200);
    expect(saved.body.user.handle).toBe("bob");
    expect((await read(store, "outboard/users.json")).users[2]).toMatchObject({ handle: "bob", formerly: ["bo"] });
    // History isn't rewritten.
    expect(await read(store, "outboard/threads/main/1.json")).toEqual(before);

    const session = await bo.json<{ user: { handle: string }; users: { handle: string; formerly?: string[] }[] }>("GET", "/outboard/api/session");
    expect(session.body.user.handle).toBe("bob");
    expect(session.body.users.find((u) => u.handle === "bob")?.formerly).toEqual(["bo"]);
    const { body } = await ana.json<{ threads: Thread[] }>("GET", "/outboard/api/threads?scope=main");
    expect(body.threads[0]!.comments.map((c) => [c.author, c.body, c.mentions ?? []])).toEqual([
      ["bob", "The hero is too long.", []],
      ["ana", "@bob agreed, shorter?", ["bob"]],
    ]);
    // Still their comment to edit.
    expect((await bo.json("PATCH", "/outboard/api/threads/main/1/comments/c1", { body: "The hero is far too long." })).status).toBe(200);
    // Taken handles are refused.
    expect((await ana.json("PUT", "/outboard/api/me", { handle: "bo" })).status).toBe(400);
    expect((await ana.json("PUT", "/outboard/api/me", { handle: "claude" })).status).toBe(400);
    expect((await ana.json("PUT", "/outboard/api/me", { handle: "Not ok" })).status).toBe(400);
  });

  it("lets an admin fix someone's handle from People, keeping their passkeys and picture", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const { body } = await cobie.json<{ users: UserEntry[] }>("GET", "/outboard/api/users");
    const raw = await read(store, "outboard/users.json");
    raw.users[1].tokensFrom = "2026-01-01T00:00:00.000Z";
    await store.commit("main", [{ path: "outboard/users.json", content: new TextEncoder().encode(JSON.stringify(raw)) }], "seed", { name: "t", email: "t@example.com" });
    const next = body.users.map((u) => (u.handle === "ana" ? { ...u, handle: "anna", was: "ana" } : u));
    const saved = await cobie.json<{ users: UserEntry[] }>("PUT", "/outboard/api/users", { users: next });
    expect(saved.status).toBe(200);
    expect(saved.body.users.find((u) => u.email === "ana@example.com")).toMatchObject({ handle: "anna", formerly: ["ana"] });
    expect((await read(store, "outboard/users.json")).users[1]).toMatchObject({ handle: "anna", tokensFrom: "2026-01-01T00:00:00.000Z", formerly: ["ana"] });
    // An agent can't take a person's old handle either.
    const agent = await cobie.json("PUT", "/outboard/api/settings", { agents: [{ id: "claude", name: "Claude", context: "" }, { id: "ana", name: "Ana bot", context: "" }] });
    expect(agent.status).toBe(400);
  });

  it("renames an agent from Settings: old comments, its queue, its tasks and its keys follow it", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    const token = await outboard.agentToken("claude", "main");
    await ana.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "@claude make the hero shorter" });
    expect((await cobie.json("PUT", "/outboard/api/settings", { tasks: [{ id: "weekly", name: "Weekly check", prompt: "Proofread the home page.", agent: "claude" }] })).status).toBe(200);
    const before = await read(store, "outboard/threads/main/1.json");

    const saved = await cobie.json<{ agents: { id: string; formerly?: string[] }[]; tasks: { agent: string }[] }>("PUT", "/outboard/api/settings", { agents: [{ id: "writer", was: "claude", name: "Writer", context: "You edit the test site." }] });
    expect(saved.status).toBe(200);
    expect(saved.body.agents).toMatchObject([{ id: "writer", formerly: ["claude"], context: "You edit the test site." }]);
    const file = await read(store, "outboard/outboard.json");
    expect(file.agents[0]).toMatchObject({ id: "writer", formerly: ["claude"] });
    expect(file.agents[0]).not.toHaveProperty("was");
    // Its task names it as it is now, in the same commit.
    expect(file.tasks[0].agent).toBe("writer");
    // History isn't rewritten.
    expect(await read(store, "outboard/threads/main/1.json")).toEqual(before);

    const { body } = await ana.json<{ threads: Thread[] }>("GET", "/outboard/api/threads?scope=main");
    expect(body.threads[0]!.comments[0]).toMatchObject({ body: "@writer make the hero shorter", mentions: ["writer"] });
    expect(body.threads[0]!.agent).toMatchObject({ id: "writer", state: "queued" });

    // A key minted for @claude still works, as @writer, and finds the request.
    const mcp = await outboard.handle(
      new Request("http://localhost:4400/outboard/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "queue", arguments: {} } }),
      }),
    );
    expect(mcp.status).toBe(200);
    expect(JSON.stringify(await mcp.json())).toContain("main/1");

    // @claude stays the agent's: no person and no other agent takes it.
    expect((await ana.json("PUT", "/outboard/api/me", { handle: "claude" })).status).toBe(400);
    const other = await cobie.json("PUT", "/outboard/api/settings", { agents: [{ id: "writer", name: "Writer", context: "" }, { id: "claude", name: "New Claude", context: "" }] });
    expect(other.status).toBe(400);
    // Giving it up and handing it on in one save is refused too.
    expect((await cobie.json("PUT", "/outboard/api/settings", { agents: [{ id: "editor", was: "writer", name: "Writer", context: "" }, { id: "writer", name: "Other", context: "" }] })).status).toBe(400);
    // It can take it back.
    const back = await cobie.json<{ agents: { id: string; formerly?: string[] }[] }>("PUT", "/outboard/api/settings", { agents: [{ id: "claude", was: "writer", name: "Claude", context: "" }] });
    expect(back.body.agents).toMatchObject([{ id: "claude", formerly: ["writer"] }]);
  });

  it("reads an agent's old handle as the agent, unless someone holds it now", () => {
    const agents = normalizeConfig({ agents: [{ id: "writer", name: "Writer", formerly: ["claude", "writer", "Bad Handle"] }] }).agents;
    expect(agents[0]!.formerly).toEqual(["claude"]);
    expect(handleAliases([], agents)).toEqual(new Map([["claude", "writer"]]));
    const users = normalizeUsers({ users: [{ email: "c@example.com", handle: "claude", name: "C" }] }, agents);
    expect(handleAliases(users, agents)).toEqual(new Map());
  });
});
