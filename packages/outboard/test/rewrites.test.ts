// Suggested rewrites: the reply read back to three new strings, the
// prompt's shape, and the route — editors only, nothing written.

import { describe, expect, it } from "vitest";
import { parseRewrites, rewriteSystem, rewriteUser, type RewriteRequest } from "../src/server/rewrites.js";
import { signIn, testOutboard } from "./helpers.js";

describe("parseRewrites", () => {
  it("keeps three strings, none the original or a repeat", () => {
    const reply = 'Here: ["Plans for every team", "plans for  every team", "Start free today", "Simple pricing", "Pick a plan", 4]';
    expect(parseRewrites(reply, "Pricing for every team", "plain")).toEqual(["Plans for every team", "Start free today", "Simple pricing"]);
    expect(parseRewrites('["Pricing for every team", "Fair prices"]', "pricing for every  team", "plain")).toEqual(["Fair prices"]);
  });

  it("reads a label as one line without a full stop, and inline Markdown as one paragraph", () => {
    expect(parseRewrites('["Start free.", "Try it\\nnow"]', "Get started", "label")).toEqual(["Start free", "Try it now"]);
    expect(parseRewrites('["Read **the** [docs](/docs)\\nfirst"]', "See the docs", "inline")).toEqual(["Read **the** [docs](/docs) first"]);
    expect(parseRewrites('["One\\ntwo"]', "x", "plain")).toEqual(["One\ntwo"]);
  });

  it("is empty for a reply that isn't a JSON array", () => {
    expect(parseRewrites("Sorry, no.", "x", "plain")).toEqual([]);
    expect(parseRewrites("[not json", "x", "plain")).toEqual([]);
  });
});

describe("the prompt", () => {
  it("puts the site's words first and the format last, and says what was already offered", () => {
    const sys = rewriteSystem({ kind: "inline", instructions: "Write like a friendly neighbour.", voice: "We say 'you', never 'users'." });
    expect(sys.startsWith("Write like a friendly neighbour.")).toBe(true);
    expect(sys).toContain("never 'users'");
    expect(sys).toMatch(/Keep every link/);
    expect(sys.trim().endsWith("nothing else.")).toBe(true);
    const user = rewriteUser({ text: "Hello", kind: "plain", ask: "shorter", page: "Home (/)", context: "Welcome", shown: ["Hi"] });
    expect(rewriteUser({ text: "in a few minutes", kind: "plain", ask: "shorter", within: "Set up in a few minutes." })).toMatch(/part of this passage.*Set up in a few minutes\.\nAsked for: shorter\nWords: in a few minutes$/s);
    expect(user).toBe('Page: Home (/)\nNear: Welcome\nAlready offered (write different ones): ["Hi"]\nAsked for: shorter\nWords: Hello');
  });
});

describe("POST /outboard/api/rewrites", () => {
  it("answers an editor with the rewriter's options and writes nothing", async () => {
    const asked: RewriteRequest[] = [];
    const { outboard, store } = testOutboard({ rewriter: async (req) => (asked.push(req), ["One", "Two", "Three"]) });
    const ana = await signIn(outboard, "ana@example.com");
    const session = await ana.json("GET", "/outboard/api/session");
    expect(session.body.rewrites).toBe(true);
    const before = await store.head("main");
    const res = await ana.json("POST", "/outboard/api/rewrites", { text: "Pricing for every team", kind: "plain", ask: " shorter ", page: "Pricing (/pricing)", shown: ["x"], within: "Pricing for every team, big or small." });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ options: ["One", "Two", "Three"] });
    expect(asked[0]).toMatchObject({ text: "Pricing for every team", kind: "plain", ask: "shorter", page: "Pricing (/pricing)", shown: ["x"], within: "Pricing for every team, big or small.", voice: "You edit the test site." });
    expect(await store.head("main")).toBe(before);
  });

  it("refuses a commenter, a site with no writer, and empty words", async () => {
    const { outboard } = testOutboard({ rewriter: async () => ["One"] });
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("GET", "/outboard/api/session")).body.rewrites).toBeUndefined();
    expect((await bo.json("POST", "/outboard/api/rewrites", { text: "Hi" })).status).toBe(403);
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("POST", "/outboard/api/rewrites", { text: "  " })).status).toBe(400);

    const off = testOutboard({ rewriter: null }).outboard;
    const ana2 = await signIn(off, "ana@example.com");
    expect((await ana2.json("GET", "/outboard/api/session")).body.rewrites).toBeUndefined();
    const res = await ana2.json("POST", "/outboard/api/rewrites", { text: "Hi" });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/ANTHROPIC_API_KEY/);
  });

  it("says so when the writer fails or has nothing", async () => {
    const { outboard } = testOutboard({ rewriter: async () => [] });
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("POST", "/outboard/api/rewrites", { text: "Hi" })).status).toBe(502);
  });
});

describe("a question's options", () => {
  it("keeps two to four different short answers, on a question only", async () => {
    const { agentReply, replyOptions } = await import("../src/server/threads.js");
    expect(replyOptions(["  Keep it ", "Keep it", "Shorten  it", 3, ""])).toEqual(["Keep it", "Shorten it"]);
    expect(replyOptions(["Only one"])).toBeUndefined();
    expect(replyOptions("no")).toBeUndefined();
    expect(replyOptions(["a", "b", "c", "d", "e"])).toEqual(["a", "b", "c", "d"]);
    const thread = { id: "main/1", scope: "main", number: 1, comments: [], agent: null, resolved: null } as never;
    const agent = { id: "claude", name: "Claude" } as never;
    expect(agentReply(thread, agent, "Which?", "question", "2026-11-25T00:00:00Z", undefined, false, ["A", "B"]).comment.options).toEqual(["A", "B"]);
    expect(agentReply(thread, agent, "Done.", "done", "2026-11-25T00:00:00Z", undefined, false, ["A", "B"]).comment.options).toBeUndefined();
  });
});

describe("the default agent", () => {
  it("is the one marked, else the first; one mark at most, none for a lone agent", async () => {
    const { defaultAgent } = await import("../src/server/threads.js");
    const { normalizeConfig, patchConfig } = await import("../src/server/config.js");
    const two = [
      { id: "claude", name: "Claude", context: "", skills: [] },
      { id: "voice", name: "Voice", context: "", skills: [] },
    ];
    expect(defaultAgent(normalizeConfig({ agents: two }).agents)?.id).toBe("claude");
    const both = normalizeConfig({ agents: two.map((a) => ({ ...a, default: true })) }).agents;
    expect(both.map((a) => a.default)).toEqual([true, undefined]);
    expect(defaultAgent(normalizeConfig({ agents: [two[0], { ...two[1], default: true }] }).agents)?.id).toBe("voice");

    const saved = patchConfig({ agents: two }, { agents: [{ ...two[0], default: false }, { ...two[1], default: true }] } as never, []);
    expect(saved.ok && (saved.raw.agents as { id: string; default?: boolean }[]).map((a) => [a.id, a.default])).toEqual([["claude", undefined], ["voice", true]]);
    // Left out keeps the mark; the marked agent removed, nothing is marked and the first is the default again.
    const kept = patchConfig(saved.ok ? saved.raw : {}, { agents: two } as never, []);
    expect(kept.ok && (kept.raw.agents as { default?: boolean }[]).map((a) => a.default)).toEqual([undefined, true]);
    const alone = patchConfig(saved.ok ? saved.raw : {}, { agents: [{ ...two[1], default: true }] } as never, []);
    expect(alone.ok && (alone.raw.agents as { default?: boolean }[]).map((a) => a.default)).toEqual([undefined]);
  });
});
