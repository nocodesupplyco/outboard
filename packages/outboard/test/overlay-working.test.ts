// The working line's words (its clock retired): alive to the eye, with no
// server, store or poll behind it; and the poll's faster pace while an agent has a request.

import { describe, expect, it } from "vitest";
import { workingWord } from "../src/overlay/format.js";
import { agentAwaited } from "../src/overlay/pace.js";
import type { Thread } from "../src/server/types.js";

describe("an agent's working line", () => {
  it("opens on “working”, then never says the same word twice running", () => {
    for (const seed of [1, 2, 7, 42]) {
      expect(workingWord(seed, 0)).toBe("working");
      const words = Array.from({ length: 30 }, (_, n) => workingWord(seed, n));
      for (let n = 1; n < words.length; n++) expect(words[n]).not.toBe(words[n - 1]);
      expect(new Set(words).size).toBeGreaterThan(6);
    }
    expect(workingWord(1, 3)).not.toBe(workingWord(2, 3));
  });
});

describe("how often the overlay asks after the threads while an agent has a request", () => {
  const now = Date.parse("2026-11-15T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const thread = (agent: Partial<Thread["agent"] & object> | null, last: { author: string; at: string; kind?: "agent" } = { author: "cobie", at: ago(600_000) }, resolved = false): Thread =>
    ({ id: "main/1", scope: "main", number: 1, page: { path: "/" }, anchor: null, meta: {}, tags: [], resolved: resolved ? { by: "cobie", at: ago(1) } : null, comments: [{ id: "c1", author: "cobie", body: "@claude hi", at: ago(600_000) }, { id: "c2", ...last, body: "x" }], agent: agent ? { id: "claude", state: "done", requestedBy: "cobie", requestedAt: ago(5_000), updatedAt: ago(5_000), ...agent } : null }) as unknown as Thread;

  it("every second while it waits or works, for a few minutes after its last word", () => {
    expect(agentAwaited([thread({ state: "queued" })], "cobie", now)).toBe(true);
    expect(agentAwaited([thread({ state: "working" })], "cobie", now)).toBe(true);
    // Left waiting (an agent working over MCP): back to the usual pace.
    expect(agentAwaited([thread({ state: "queued", updatedAt: ago(10 * 60_000) })], "cobie", now)).toBe(false);
    expect(agentAwaited([thread({ state: "working" }, undefined, true)], "cobie", now)).toBe(false);
  });

  it("for a minute after one's own reply in a thread an agent follows, while it reads", () => {
    expect(agentAwaited([thread({ state: "done" }, { author: "cobie", at: ago(2_000) })], "cobie", now)).toBe(true);
    expect(agentAwaited([thread({ state: "done" }, { author: "cobie", at: ago(90_000) })], "cobie", now)).toBe(false);
    expect(agentAwaited([thread({ state: "done" }, { author: "ana", at: ago(2_000) })], "cobie", now)).toBe(false);
    expect(agentAwaited([thread({ state: "done" }, { author: "claude", at: ago(2_000), kind: "agent" })], "cobie", now)).toBe(false);
    expect(agentAwaited([thread(null, { author: "cobie", at: ago(2_000) })], "cobie", now)).toBe(false);
  });
});
