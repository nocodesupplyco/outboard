// Triggers: a task's words go out on their own after something
// happens in Outboard. No store records a run: a reply carries the task and
// the event it answered, so what's still owed is read from the threads.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Outboard } from "../src/server/index.js";
import { patchConfig } from "../src/server/config.js";
import { deriveNotifications } from "../src/server/notifications.js";
import { describeTrigger, dueInThread, finishedRequest, followUpGuidance, handoffTo, parseTrigger } from "../src/server/triggers.js";
import type { Comment, EditableSettings, TaskConfig, Thread } from "../src/server/types.js";
import { CONFIG, ORIGIN, client, signIn, testOutboard } from "./helpers.js";

const AGENTS = { agents: [{ id: "claude", name: "Claude" }, { id: "design", name: "Design" }, { id: "voice", name: "Voice" }] };
const DESIGN = { id: "design-check", name: "Design system check", prompt: "Check the change against the design system.", agent: "design" };
const VOICE = { id: "voice-check", name: "Brand voice check", prompt: "Check the words against the brand voice.", agent: "voice" };
const SINCE = "2026-11-12T00:00:00.000Z";
const own = (t: Omit<TaskConfig, "owner" | "since">): TaskConfig => ({ ...t, owner: "cobie", since: SINCE });

const person = (id: string, body: string, at = "2026-11-12T10:00:00.000Z", extra: Partial<Comment> = {}): Comment => ({ id, author: "cobie", body, at, ...extra });
const agent = (id: string, who: string, body = "Done.", at = "2026-11-12T10:05:00.000Z"): Comment => ({ id, author: who, kind: "agent", body, at });
const thread = (comments: Comment[], state: "queued" | "working" | "done" | null = "done", extra: Partial<Thread> = {}): Thread => ({
  $schema: "outboard-thread/v0.1",
  id: "main/1",
  scope: "main",
  number: 1,
  page: { path: "/" },
  anchor: { selector: "h1", offset: { x: 0, y: 0 } },
  meta: {},
  screenshot: null,
  tags: [],
  comments,
  agent: state ? { id: "claude", state, requestedBy: "cobie", requestedAt: comments[0]!.at, updatedAt: comments[0]!.at } : null,
  resolved: null,
  ...extra,
});

describe("a trigger", () => {
  it("parses what outboard.json may hold and reads as a line", () => {
    expect(parseTrigger({ event: "agent-done", agent: " Claude " })).toEqual({ ok: true, trigger: { event: "agent-done", agent: "claude" } });
    // Which agent is always said: there is no "any agent".
    expect(parseTrigger({ event: "agent-done" }).ok).toBe(false);
    // An agent only narrows "an agent finishes".
    expect(parseTrigger({ event: "comment", agent: "claude" })).toEqual({ ok: true, trigger: { event: "comment" } });
    expect(parseTrigger({ event: "page-added" }).ok).toBe(false);
    expect(parseTrigger({ event: "question" }).ok).toBe(false);
    expect(parseTrigger({ event: "agent-done", agent: "not a handle" }).ok).toBe(false);
    expect(parseTrigger("agent-done").ok).toBe(false);
    expect(describeTrigger({ event: "agent-done", agent: "claude" })).toBe("When @claude finishes a request");
    expect(describeTrigger({ event: "draft-published" })).toBe("When a draft is published");
    expect(describeTrigger({ event: "comment" })).toBe("When someone leaves a comment");
  });

  it("is saved like a schedule: the task's maker owns it, it counts from when it was set, and a task has one or the other", () => {
    const set = patchConfig(AGENTS, { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "claude" } }] }, [], { by: "cobie", now: SINCE });
    expect(set.ok && set.raw.tasks).toEqual([{ ...DESIGN, on: { event: "agent-done", agent: "claude" }, owner: "cobie", since: SINCE }]);
    const raw = set.ok ? set.raw : {};
    // Renamed by someone else, sending what they read: still Cobie's.
    const renamed = patchConfig(raw, { tasks: [{ ...DESIGN, name: "Design", on: { event: "agent-done", agent: "claude" } }] }, [], { by: "ana" });
    expect(renamed.ok && renamed.raw.tasks).toMatchObject([{ name: "Design", owner: "cobie", since: SINCE }]);
    // Changed by Ana, it counts from then and is still Cobie's.
    const other = patchConfig(raw, { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "voice" } }] }, [], { by: "ana", now: "2026-11-13T00:00:00.000Z" });
    expect(other.ok && other.raw.tasks).toEqual([{ ...DESIGN, on: { event: "agent-done", agent: "voice" }, owner: "cobie", since: "2026-11-13T00:00:00.000Z" }]);
    // Null takes it away; the task stays Cobie's.
    const off = patchConfig(raw, { tasks: [{ ...DESIGN, on: null }] }, [], { by: "ana" });
    expect(off.ok && off.raw.tasks).toEqual([{ ...DESIGN, owner: "cobie" }]);
    // Paused, it keeps its trigger; back on, it counts from then.
    const paused = patchConfig(raw, { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "claude" }, paused: true }] }, [], { by: "ana", now: "2026-11-13T00:00:00.000Z" });
    expect(paused.ok && paused.raw.tasks).toEqual([{ ...DESIGN, on: { event: "agent-done", agent: "claude" }, owner: "cobie", since: SINCE, paused: true }]);
    const back = patchConfig(paused.ok ? paused.raw : {}, { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "claude" }, paused: false }] }, [], { by: "ana", now: "2026-11-14T00:00:00.000Z" });
    expect(back.ok && back.raw.tasks).toEqual([{ ...DESIGN, on: { event: "agent-done", agent: "claude" }, owner: "cobie", since: "2026-11-14T00:00:00.000Z" }]);
    // A schedule in its place, sent with the trigger taken away.
    const swapped = patchConfig(raw, { tasks: [{ ...DESIGN, on: null, schedule: { every: "day", at: "09:00", tz: "UTC" } }] }, [], { by: "ana", now: "2026-11-13T00:00:00.000Z" });
    expect(swapped.ok && swapped.raw.tasks).toMatchObject([{ schedule: { every: "day" }, owner: "cobie" }]);
    expect(swapped.ok && (swapped.raw.tasks as TaskConfig[])[0]!.on).toBeUndefined();
    expect(patchConfig(raw, { tasks: [{ ...DESIGN, schedule: { every: "day", at: "09:00", tz: "UTC" } }] }, [], { by: "ana" })).toMatchObject({ ok: false, error: expect.stringContaining("not both") });
    expect(patchConfig(AGENTS, { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "nobody" } }] }, [], { by: "cobie" }).ok).toBe(false);
    expect(patchConfig(AGENTS, { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "claude" } }] }, []).ok).toBe(false);
    expect(patchConfig(AGENTS, { tasks: [{ ...DESIGN, on: { event: "agent-done" } }] }, [], { by: "cobie" }).ok).toBe(false);
  });
});

describe("what a thread owes", () => {
  const tasks = [own({ ...DESIGN, on: { event: "agent-done", agent: "claude" } }), own({ ...VOICE, on: { event: "agent-done", agent: "claude" } })];

  it("follows a finished request with each task in turn, the first listed first", () => {
    const asked = thread([person("c1", "@claude tighten the hero"), agent("c2", "claude")]);
    expect(finishedRequest(asked)).toMatchObject({ from: 0, agent: "claude" });
    expect(dueInThread(asked, tasks).map((d) => d.task.id)).toEqual(["design-check", "voice-check"]);
    // While an agent works, nothing: a thread has one agent at a time.
    const checking = thread([...asked.comments, person("c3", "@design check", "2026-11-12T10:06:00.000Z", { task: { id: "design-check", name: "Design system check", event: "agent-done" } })], "queued");
    expect(dueInThread(checking, tasks)).toEqual([]);
    // The design check answered: the voice check is next, for Claude's work, not the design agent's.
    const checked = thread([...checking.comments, agent("c4", "design", "Looks right.", "2026-11-12T10:08:00.000Z")]);
    expect(finishedRequest(checked)).toMatchObject({ agent: "claude" });
    expect(dueInThread(checked, tasks).map((d) => d.task.id)).toEqual(["voice-check"]);
    // Both answered: nothing more until a person asks again.
    const both = thread([...checked.comments, person("c5", "@voice check", "2026-11-12T10:09:00.000Z", { task: { id: "voice-check", name: "Brand voice check", event: "agent-done" } }), agent("c6", "voice", "On voice.", "2026-11-12T10:10:00.000Z")]);
    expect(dueInThread(both, tasks)).toEqual([]);
    const again = thread([...both.comments, person("c7", "@claude now the subtitle", "2026-11-12T11:00:00.000Z"), agent("c8", "claude", "Done.", "2026-11-12T11:05:00.000Z")]);
    expect(dueInThread(again, tasks).map((d) => d.task.id)).toEqual(["design-check", "voice-check"]);
  });

  it("answers only the agent it names, only events after it was set, and never its own run", () => {
    const byDesign = thread([person("c1", "@design fix the spacing"), agent("c2", "design")]);
    expect(dueInThread(byDesign, tasks)).toEqual([]);
    expect(dueInThread(byDesign, [own({ ...VOICE, on: { event: "agent-done", agent: "design" } })]).map((d) => d.task.id)).toEqual(["voice-check"]);
    const before = thread([person("c1", "@claude tighten", "2026-11-11T10:00:00.000Z"), agent("c2", "claude", "Done.", "2026-11-11T10:05:00.000Z")]);
    expect(dueInThread(before, tasks)).toEqual([]);
    // A task's own run, finished: it doesn't follow up itself.
    const run = thread([person("c1", "@design weekly sweep"), agent("c2", "design")], "done", { anchor: null, task: { id: "design-check", name: "Design system check" } });
    expect(dueInThread(run, [own({ ...DESIGN, on: { event: "agent-done", agent: "design" } })])).toEqual([]);
    // Still asking a person something: not finished.
    const asking = thread([person("c1", "@claude tighten"), agent("c2", "claude", "Which hero?")], "done", {});
    expect(dueInThread({ ...asking, agent: { ...asking.agent!, state: "question" } }, tasks)).toEqual([]);
  });

  it("answers a person's new comment once, not an agent's finding", () => {
    const triage = own({ id: "triage", name: "Triage", prompt: "Tag it.", agent: "claude", on: { event: "comment" } });
    const comment = thread([person("c1", "The price looks wrong")], null);
    expect(dueInThread(comment, [triage]).map((d) => [d.task.id, d.event])).toEqual([["triage", "comment"]]);
    const replied = thread([...comment.comments, person("c2", "@claude Tag it.", "2026-11-12T10:01:00.000Z", { task: { id: "triage", name: "Triage", event: "comment" } }), agent("c3", "claude")]);
    expect(dueInThread(replied, [triage])).toEqual([]);
    const finding = thread([agent("c1", "claude", "A typo here.")], null, { qa: { check: "spelling", key: "k" } });
    expect(dueInThread(finding, [triage])).toEqual([]);
  });

  it("tells the agent the newest word is a task's, posted on its own", () => {
    const t = thread([person("c1", "@claude tighten"), agent("c2", "claude"), person("c3", "@design check", "2026-11-12T10:06:00.000Z", { task: { id: "design-check", name: "Design system check", event: "agent-done" } })], "queued");
    expect(followUpGuidance(t)).toContain("the saved task “Design system check”");
    expect(followUpGuidance(t)).toContain("an agent finishes a request");
    expect(followUpGuidance(thread([person("c1", "@claude tighten")], "queued"))).toBe("");
  });
});

describe("handing off", () => {
  const ids = ["claude", "design", "voice"];

  it("goes to the first other agent a finished reply mentions, a few times for each word a person says", () => {
    const asked = [person("c1", "@claude tighten the hero")];
    expect(handoffTo(thread([...asked, agent("c2", "claude", "Done. @voice, check the words?")]), ids)).toBe("voice");
    // Itself, a person, or no one: no handoff.
    expect(handoffTo(thread([...asked, agent("c2", "claude", "Done, as @claude does. Thanks @cobie")]), ids)).toBeNull();
    // Still working, or asking a question: not yet.
    expect(handoffTo(thread([...asked, agent("c2", "claude", "@voice next")], "working"), ids)).toBeNull();
    // Three handoffs, then it stops, until a person (or a task) speaks again.
    const chain = [...asked, agent("c2", "claude", "@voice"), agent("c3", "voice", "@design"), agent("c4", "design", "@claude"), agent("c5", "claude", "@voice")];
    expect(handoffTo(thread(chain.slice(0, 4)), ids)).toBe("claude");
    expect(handoffTo(thread(chain), ids)).toBeNull();
    expect(handoffTo(thread([...chain, person("c6", "Once more", "2026-11-12T11:00:00.000Z"), agent("c7", "claude", "Done. @voice?")]), ids)).toBe("voice");
  });

  it("tells the agent it was handed the thread, and by whom", () => {
    const t = thread([person("c1", "@claude tighten the hero"), agent("c2", "claude", "Done. @voice, check the words?")], "queued");
    const handed = { ...t, agent: { ...t.agent!, id: "voice" } };
    expect(followUpGuidance(handed)).toContain("@claude handed this thread to you");
    expect(followUpGuidance(handed)).toContain("asked by @cobie");
  });
});

async function rpc(outboard: Outboard, token: string, name: string, args: Record<string, unknown>) {
  const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })))!;
  const body = await res.json();
  return body.result.content.find((c: { type: string }) => c.type === "text").text as string;
}

/** Outboard with three agents, worked over MCP. */
async function withAgents() {
  const { outboard, store } = testOutboard();
  const config = { ...CONFIG, agents: [CONFIG.agents[0], { id: "design", name: "Design", context: "", skills: [] }, { id: "voice", name: "Voice", context: "", skills: [] }] };
  await store.commit("main", [{ path: "outboard/outboard.json", content: new TextEncoder().encode(JSON.stringify(config)) }], "agents", { name: "t", email: "t@example.com" });
  const cobie = await signIn(outboard, "cobie@example.com");
  return { outboard, store, cobie };
}

describe("a trigger, running", () => {
  afterEach(() => vi.restoreAllMocks());

  it("follows @claude's finished request with each checker in that thread, one at a time", async () => {
    const { outboard, cobie } = await withAgents();
    const saved = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "claude" } }, { ...VOICE, on: { event: "agent-done", agent: "claude" } }] });
    expect(saved.status).toBe(200);
    expect(saved.body.tasks[0]).toMatchObject({ on: { event: "agent-done", agent: "claude" }, owner: "cobie" });
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: { selector: "h1", offset: { x: 0, y: 0 } }, meta: {}, body: "@claude tighten the hero" });
    const read = async () => (await cobie.json<{ threads: Thread[] }>("GET", "/outboard/api/threads?scope=main")).body.threads.find((t) => t.id === "main/1")!;

    await rpc(outboard, await outboard.agentToken("claude", "main"), "reply", { thread: "main/1", body: "Tightened it.", state: "done", resolve: true });
    await outboard.idle();
    let t = await read();
    expect(t.comments.at(-1)).toMatchObject({ author: "cobie", body: "@design Check the change against the design system.", task: { id: "design-check", name: "Design system check", event: "agent-done" } });
    expect(t.agent).toMatchObject({ id: "design", state: "queued", requestedBy: "cobie" });
    // The follow-up doesn't reopen what Claude resolved.
    expect(t.resolved).not.toBeNull();
    const guidance = JSON.parse(await rpc(outboard, await outboard.agentToken("design", "main"), "get_request", { thread: "main/1" })).guidance as string;
    expect(guidance).toContain("the saved task “Design system check”");

    await rpc(outboard, await outboard.agentToken("design", "main"), "reply", { thread: "main/1", body: "It matches.", state: "done" });
    await outboard.idle();
    t = await read();
    expect(t.comments.at(-1)).toMatchObject({ body: "@voice Check the words against the brand voice.", task: { id: "voice-check" } });
    expect(t.agent).toMatchObject({ id: "voice", state: "queued" });

    await rpc(outboard, await outboard.agentToken("voice", "main"), "reply", { thread: "main/1", body: "On voice.", state: "done" });
    await outboard.idle();
    t = await read();
    // Each answered once: nothing more, and neither woke the other.
    expect(t.comments.map((c) => c.author)).toEqual(["cobie", "claude", "cobie", "design", "cobie", "voice"]);
    expect(t.agent?.state).toBe("done");
  });

  it("hands a thread to the agent a finished reply mentions, for the same person, then lets tasks follow", async () => {
    const { outboard, cobie } = await withAgents();
    await cobie.json("PUT", "/outboard/api/settings", { tasks: [{ ...DESIGN, on: { event: "agent-done", agent: "claude" } }] });
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: { selector: "h1", offset: { x: 0, y: 0 } }, meta: {}, body: "@claude tighten the hero" });
    const read = async () => (await cobie.json<{ threads: Thread[] }>("GET", "/outboard/api/threads?scope=main")).body.threads.find((t) => t.id === "main/1")!;
    await rpc(outboard, await outboard.agentToken("claude", "main"), "reply", { thread: "main/1", body: "Tightened it. @voice, can you check the words read like us?", state: "done" });
    await outboard.idle();
    let t = await read();
    expect(t.agent).toMatchObject({ id: "voice", state: "queued", requestedBy: "cobie" });
    const guidance = JSON.parse(await rpc(outboard, await outboard.agentToken("voice", "main"), "get_request", { thread: "main/1" })).guidance as string;
    expect(guidance).toContain("@claude handed this thread to you");
    await rpc(outboard, await outboard.agentToken("voice", "main"), "reply", { thread: "main/1", body: "Reads like us.", state: "done" });
    await outboard.idle();
    t = await read();
    // The chain done, the design check follows @claude's request.
    expect(t.comments.at(-1)).toMatchObject({ task: { id: "design-check" } });
    expect(t.agent).toMatchObject({ id: "design", state: "queued" });
  });

  it("posts in a draft's chat when it starts", async () => {
    const { outboard, cobie } = await withAgents();
    await cobie.json("PUT", "/outboard/api/settings", {
      tasks: [
        { id: "brief", name: "Draft brief", prompt: "Write what this draft is for.", agent: "claude", on: { event: "draft-created" } },
        { id: "seo", name: "SEO check", prompt: "Check the published pages' descriptions.", agent: "claude", on: { event: "draft-published" } },
      ],
    });
    const release = await cobie.json<{ slug: string; name: string }>("POST", "/outboard/api/releases", { name: "Spring launch" });
    expect(release.status).toBe(201);
    await outboard.idle();
    const chat = (await cobie.json<{ threads: Thread[] }>("GET", `/outboard/api/threads?scope=${release.body.slug}`)).body.threads;
    expect(chat.map((t) => t.task)).toEqual([{ id: "brief", name: "Draft brief", event: "draft-created", draft: { slug: release.body.slug, name: "Spring launch" } }]);
    expect(chat[0]!.comments[0]).toMatchObject({ author: "cobie", body: "@claude Write what this draft is for." });
  });
});

describe("names in saved words", () => {
  it("reach a person when an agent's reply mentions them", () => {
    const t = thread([person("c1", "@claude update the prices"), agent("c2", "claude", "Updated them. @ana, these need a pricing review.")]);
    expect(deriveNotifications([t], "ana", ["claude"]).map((n) => n.kind)).toEqual(["mention"]);
    expect(deriveNotifications([t], "bo", ["claude"])).toEqual([]);
  });

  it("follow a rename: an agent's role and a task's prompt read with today's handles", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const config = { ...CONFIG, agents: [{ ...CONFIG.agents[0], context: "When you change copy, mention @voice and tell @ana." }, { id: "voice", name: "Voice", context: "", skills: [] }], tasks: [{ id: "t", name: "T", prompt: "@voice check", agent: "voice", on: { event: "agent-done", agent: "claude" }, owner: "cobie", since: SINCE }] };
    await store.commit("main", [{ path: "outboard/outboard.json", content: new TextEncoder().encode(JSON.stringify(config)) }], "agents", { name: "t", email: "t@example.com" });
    const renamed = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { agents: [{ ...config.agents[0] }, { id: "brand", was: "voice", name: "Brand", context: "", skills: [] }] });
    expect(renamed.status).toBe(200);
    expect(renamed.body.agents[0]!.context).toBe("When you change copy, mention @brand and tell @ana.");
    expect(renamed.body.tasks[0]).toMatchObject({ prompt: "@brand check", agent: "brand" });
  });
});

