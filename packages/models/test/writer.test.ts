import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WriterDeclined, writerClient } from "../src/writer.js";

// The writer's one client: what it sends the provider, and how it
// reads the reply. Sonnet 5.5 answers a non-default temperature with a 400,
// so the requests carry none; effort is the one dial. A policy decline
// reruns on the server-side fallback where the model has one.

const VARS = ["ANTHROPIC_API_KEY", "OUTBOARD_WRITER", "ANTHROPIC_BASE_URL"];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const v of VARS) {
    saved[v] = process.env[v];
    delete process.env[v];
  }
});
afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});

/** A Messages endpoint that records each request body and beta header and answers with the given replies in turn. */
function endpoint(...replies: Record<string, unknown>[]) {
  const bodies: Record<string, unknown>[] = [];
  const betas: (string | null)[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    betas.push(new Headers(init?.headers).get("anthropic-beta"));
    const reply = replies[Math.min(bodies.length - 1, replies.length - 1)]!;
    const message = { id: `msg_${bodies.length}`, type: "message", role: "assistant", model: bodies.at(-1)!.model, stop_sequence: null, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 }, ...reply };
    return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json", "request-id": "req_1" } });
  }) as typeof globalThis.fetch;
  return { fetch, bodies, betas };
}

describe("writerClient", () => {
  it("is null until the writer's key is set", () => {
    expect(writerClient()).toBeNull();
  });

  it("completes on Sonnet 5.5 with an effort, no sampling parameters and the server-side fallback, joining the text blocks", async () => {
    process.env["ANTHROPIC_API_KEY"] = "test";
    const { fetch, bodies, betas } = endpoint({ content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: '["copy"', citations: null }, { type: "text", text: "]", citations: null }], stop_reason: "end_turn" });
    const client = writerClient({ fetch })!;
    expect(client.model).toBe("claude-sonnet-5-5");
    const text = await client.complete({ system: "Tag it.", user: "The headline is wrong", maxTokens: 4000, effort: "low" });
    expect(text).toBe('["copy"]');
    expect(bodies[0]).toEqual({ model: "claude-sonnet-5-5", max_tokens: 4000, output_config: { effort: "low" }, system: "Tag it.", messages: [{ role: "user", content: "The headline is wrong" }], fallbacks: "default" });
    expect(betas[0]).toBe("server-side-fallback-2026-07-01");
  });

  it("asks for the fallback only on a model that has one", async () => {
    process.env["ANTHROPIC_API_KEY"] = "test";
    const { fetch, bodies, betas } = endpoint({ content: [{ type: "text", text: "ok", citations: null }], stop_reason: "end_turn" });
    const client = writerClient({ fetch })!;
    for (const model of ["claude-opus-5-5", "claude-fable-5-1", "claude-haiku-5-5", "claude-sonnet-4-6"]) await client.complete({ system: "s", user: "u", maxTokens: 100, effort: "low", model });
    expect(bodies.map((b) => b.fallbacks ?? null)).toEqual(["default", "default", null, null]);
    expect(betas).toEqual(["server-side-fallback-2026-07-01", "server-side-fallback-2026-07-01", null, null]);
  });

  it("returns the fallback model's answer to a decline it covers, without the marker block", async () => {
    process.env["ANTHROPIC_API_KEY"] = "test";
    const marker = { type: "fallback", from: { model: "claude-sonnet-5-5" }, to: { model: "claude-sonnet-5" }, trigger: { type: "refusal", category: "cyber" } };
    const use = { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "src/auth.ts" }, caller: { type: "direct" } };
    const { fetch } = endpoint({ content: [marker, { type: "text", text: "Fixed.", citations: null }], stop_reason: "end_turn", model: "claude-sonnet-5" }, { content: [marker, use], stop_reason: "tool_use", model: "claude-sonnet-5" });
    const client = writerClient({ fetch })!;
    expect(await client.complete({ system: "s", user: "Harden the login form", maxTokens: 100, effort: "low" })).toBe("Fixed.");
    const res = await client.turn({ system: [{ type: "text", text: "s" }], messages: [{ role: "user", content: "Harden the login form" }], tools: [], effort: "medium" });
    // The conversation goes back as the rest of Outboard holds it: no marker blocks.
    expect(res.content).toEqual([use]);
    expect(res.model).toBe("claude-sonnet-5");
  });

  it("takes OUTBOARD_WRITER's model, and a call's own model over it", async () => {
    process.env["ANTHROPIC_API_KEY"] = "test";
    process.env["OUTBOARD_WRITER"] = "claude-opus-5-5";
    const { fetch, bodies } = endpoint({ content: [{ type: "text", text: "ok", citations: null }], stop_reason: "end_turn" });
    const client = writerClient({ fetch })!;
    await client.complete({ system: "s", user: "u", maxTokens: 100, effort: "high" });
    await client.complete({ system: "s", user: "u", maxTokens: 100, effort: "high", model: "claude-haiku-5-5" });
    expect(bodies.map((b) => b.model)).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);
  });

  it("turns a refusal into WriterDeclined with its category", async () => {
    process.env["ANTHROPIC_API_KEY"] = "test";
    const { fetch } = endpoint({ content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: "general_harms", explanation: null } });
    const err = await writerClient({ fetch })!
      .complete({ system: "s", user: "u", maxTokens: 100, effort: "low" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriterDeclined);
    expect((err as WriterDeclined).category).toBe("general_harms");
  });

  it("sends a tool turn with the tools, an effort and one automatic cache breakpoint, and returns the message whole", async () => {
    process.env["ANTHROPIC_API_KEY"] = "test";
    const content = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "toolu_1", name: "read_page", input: { path: "/" }, caller: { type: "direct" } },
    ];
    const { fetch, bodies, betas } = endpoint({ content, stop_reason: "tool_use" });
    const system = [{ type: "text" as const, text: "You are the agent.", cache_control: { type: "ephemeral" as const } }];
    const tools = [{ name: "read_page", description: "A page.", input_schema: { type: "object" as const, properties: { path: { type: "string" } }, required: ["path"] } }];
    const res = await writerClient({ fetch })!.turn({ system, messages: [{ role: "user", content: "Request 1" }], tools, effort: "medium", model: "claude-sonnet-5-5" });
    expect(res.stop_reason).toBe("tool_use");
    expect(res.content).toEqual(content);
    const body = bodies[0]!;
    expect(body).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 16_000, output_config: { effort: "medium" }, cache_control: { type: "ephemeral" }, system, tools });
    expect(Object.keys(body).sort()).toEqual(["cache_control", "context_management", "fallbacks", "max_tokens", "messages", "model", "output_config", "system", "tools"]);
    // A long run's old tool results are cleared on the server, late and in bulk.
    expect(body.context_management).toEqual({ edits: [{ type: "clear_tool_uses_20250919", trigger: { type: "input_tokens", value: 100_000 }, keep: { type: "tool_uses", value: 6 }, clear_at_least: { type: "input_tokens", value: 30_000 } }] });
    expect(betas[0]).toBe("context-management-2025-06-27,server-side-fallback-2026-07-01");
  });
});
