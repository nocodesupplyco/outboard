import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeModels, hasWriter, needs, writer } from "../src/index.js";

// The writer's role: set up from the provider's key and a role-named
// override, and nothing else in the repository reads those variables.

const VARS = ["ANTHROPIC_API_KEY", "OUTBOARD_WRITER"];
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

describe("the writer's role", () => {
  it("is unset without a key, with the provider and default model still named", () => {
    expect(hasWriter()).toBe(false);
    expect(writer()).toMatchObject({ role: "writer", provider: "anthropic", name: "Claude", model: "claude-sonnet-5-5", apiKey: null, keyVar: "ANTHROPIC_API_KEY" });
    expect(needs("writer")).toBe("set ANTHROPIC_API_KEY (the writer, Claude)");
    expect(describeModels().writer).toMatchObject({ ready: false, does: expect.stringContaining("writes") });
  });

  it("reads the key, and the override as model or provider:model", () => {
    process.env["ANTHROPIC_API_KEY"] = "a";
    process.env["OUTBOARD_WRITER"] = "claude-opus-5";
    expect(writer()).toMatchObject({ apiKey: "a", model: "claude-opus-5" });
    expect(hasWriter()).toBe(true);
    process.env["OUTBOARD_WRITER"] = "anthropic:claude-haiku-5-5";
    expect(writer()).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5" });
    // An unknown provider prefix is read as a model name, not dropped.
    process.env["OUTBOARD_WRITER"] = "other:thing";
    expect(writer().model).toBe("other:thing");
  });
});
