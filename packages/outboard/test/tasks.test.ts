// Tasks: saved words an agent is sent. A task lives in outboard.json;
// Run now posts its words to the active release's chat as the person who
// pressed it, mentioning its agent, so a run is a chat thread like any other.

import { describe, expect, it } from "vitest";
import { normalizeConfig, patchConfig } from "../src/server/config.js";
import type { Outboard } from "../src/server/index.js";
import type { EditableSettings, Thread } from "../src/server/types.js";
import { ORIGIN, signIn, testOutboard } from "./helpers.js";

const AUDIT = { id: "weekly-audit", name: "Weekly audit", prompt: "Check every price against the claims.", agent: "claude" };

async function rpc(outboard: Outboard, token: string, name: string, args: Record<string, unknown>) {
  const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })))!;
  const body = await res.json();
  return JSON.parse(body.result.content.find((c: { type: string }) => c.type === "text").text);
}

describe("tasks in outboard.json", () => {
  it("keeps well-formed tasks once each and drops the rest", () => {
    const c = normalizeConfig({ tasks: [AUDIT, { ...AUDIT, name: "Again" }, { id: "Bad Id", name: "x", prompt: "y", agent: "claude" }, { id: "empty", name: "Empty", prompt: " ", agent: "claude" }] });
    expect(c.tasks).toEqual([AUDIT]);
    expect(normalizeConfig({}).tasks).toBeUndefined();
  });

  it("saves the list whole, keeping fields Settings doesn't show, and checks each task", () => {
    const base = { agents: [{ id: "claude", name: "Claude" }], tasks: [{ ...AUDIT, when: { every: "week" } }] };
    const r = patchConfig(base, { tasks: [{ ...AUDIT, name: "Monday audit" }] }, []);
    expect(r.ok && r.raw.tasks).toEqual([{ ...AUDIT, name: "Monday audit", when: { every: "week" } }]);
    const none = patchConfig(base, { tasks: [] }, []);
    expect(none.ok && "tasks" in none.raw).toBe(false);
    expect(patchConfig(base, { tasks: [{ ...AUDIT, agent: "nobody" }] }, []).ok).toBe(false);
    expect(patchConfig(base, { tasks: [{ ...AUDIT, prompt: "" }] }, []).ok).toBe(false);
    expect(patchConfig(base, { tasks: [{ ...AUDIT, name: "" }] }, []).ok).toBe(false);
    expect(patchConfig(base, { tasks: [AUDIT, AUDIT] }, []).ok).toBe(false);
    // A task whose agent was removed since may still be saved as it was.
    const gone = { agents: [{ id: "claude", name: "Claude" }], tasks: [{ ...AUDIT, agent: "copy" }] };
    expect(patchConfig(gone, { tasks: [{ ...AUDIT, agent: "copy", name: "Renamed" }] }, []).ok).toBe(true);
  });
});

describe("running a task", () => {
  it("is saved from Settings by an admin and refused to anyone else", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const saved = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { tasks: [AUDIT] });
    expect(saved.status).toBe(200);
    // Whoever makes a task owns it.
    expect(saved.body.tasks).toEqual([{ ...AUDIT, owner: "cobie" }]);
    expect((await cobie.json<EditableSettings>("GET", "/outboard/api/settings")).body.tasks).toEqual([{ ...AUDIT, owner: "cobie" }]);
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("PUT", "/outboard/api/settings", { tasks: [] })).status).toBe(403);
  });

  it("posts its words to the chat as whoever ran it, mentioning its agent, which is told it's a task", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("PUT", "/outboard/api/settings", { tasks: [AUDIT] });
    const ana = await signIn(outboard, "ana@example.com");
    const run = await ana.json<Thread>("POST", "/outboard/api/tasks/weekly-audit/run", { page: { path: "/pricing" }, meta: {} });
    expect(run.status).toBe(201);
    expect(run.body.anchor).toBeNull();
    expect(run.body.task).toEqual({ id: "weekly-audit", name: "Weekly audit" });
    expect(run.body.comments[0]).toMatchObject({ author: "ana", body: "@claude Check every price against the claims." });
    expect(run.body.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "ana" });
    const token = await outboard.agentToken("claude", "main");
    const req = await rpc(outboard, token, "get_request", { thread: run.body.id });
    expect(req.guidance).toContain("saved task “Weekly audit”");
    expect(req.guidance).toContain("a message in the release's chat");
  });

  it("runs with the runner's role, and refuses a task that's gone or whose agent is", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("PUT", "/outboard/api/settings", { tasks: [AUDIT] });
    const bo = await signIn(outboard, "bo@example.com");
    const asBo = await bo.json<Thread>("POST", "/outboard/api/tasks/weekly-audit/run", { page: { path: "/" }, meta: {} });
    expect(asBo.status).toBe(201);
    expect(asBo.body.agent).toMatchObject({ allow: "content" });
    expect((await cobie.json("POST", "/outboard/api/tasks/nope/run", {})).status).toBe(404);
    await cobie.json("PUT", "/outboard/api/settings", { agents: [{ id: "copy", name: "Copy", context: "" }] });
    expect((await cobie.json("POST", "/outboard/api/tasks/weekly-audit/run", {})).status).toBe(409);
  });
});
