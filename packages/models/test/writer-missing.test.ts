import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WRITER_SDK_MISSING, WriterUnavailable, writerClient, writerMissing } from "../src/writer.js";

// The SDK is an optional peer: on a server where the writer's key is set and
// the SDK was never installed, a call fails with one sentence, not with the
// module loader's stack. The import fails here as it does without the package.
vi.mock("@anthropic-ai/sdk", () => {
  throw Object.assign(new Error("Cannot find package '@anthropic-ai/sdk' imported from writer.js"), { code: "ERR_MODULE_NOT_FOUND" });
});

let saved: string | undefined;
beforeEach(() => {
  saved = process.env["ANTHROPIC_API_KEY"];
  delete process.env["ANTHROPIC_API_KEY"];
});
afterEach(() => {
  if (saved === undefined) delete process.env["ANTHROPIC_API_KEY"];
  else process.env["ANTHROPIC_API_KEY"] = saved;
});

describe("the writer without its SDK", () => {
  it("needs nothing while no key is set", async () => {
    expect(writerClient()).toBeNull();
    expect(await writerMissing()).toBeNull();
  });

  it("says what to install, in one sentence, from every call", async () => {
    process.env["ANTHROPIC_API_KEY"] = "test";
    expect(await writerMissing()).toBe("The built-in agent needs Anthropic's SDK: run npm i @anthropic-ai/sdk.");
    const client = writerClient()!;
    const completed = await client.complete({ system: "s", user: "u", maxTokens: 100, effort: "low" }).catch((e: unknown) => e);
    expect(completed).toBeInstanceOf(WriterUnavailable);
    expect((completed as Error).message).toBe(WRITER_SDK_MISSING);
    const turned = await client.turn({ system: [], messages: [{ role: "user", content: "u" }], tools: [], effort: "medium" }).catch((e: unknown) => e);
    expect(turned).toBeInstanceOf(WriterUnavailable);
    expect((turned as Error).message).not.toContain("\n");
  });
});
