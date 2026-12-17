// A release's summary: what the writer is given, and the route:
// asked for by someone who edits or publishes, written from the list of
// changes, nothing saved.

import { describe, expect, it } from "vitest";
import type { SummaryRequest } from "../src/server/summary.js";
import { signIn, testOutboard } from "./helpers.js";

const enc = (s: string) => new TextEncoder().encode(s);
const AUTHOR = { name: "Claude", email: "claude@example.com" };

async function withRelease(extra: Parameters<typeof testOutboard>[0] = {}) {
  const made = testOutboard(extra);
  const cobie = await signIn(made.outboard, "cobie@example.com");
  expect((await cobie.json("POST", "/outboard/api/releases", { name: "Home redesign" })).status).toBe(201);
  return { ...made, cobie };
}

describe("POST /outboard/api/releases/:slug/summary", () => {
  it("gives the summarizer the changes by name, never a file's path, and saves nothing", async () => {
    const asked: SummaryRequest[] = [];
    const { store, cobie } = await withRelease({ summarizer: async (req) => (asked.push(req), "Two new pages and their pictures.") });
    await store.commit(
      "outboard/home-redesign",
      [
        { path: "src/pages/redesign/calendar.astro", content: enc("<h1>Calendar</h1>\n") },
        { path: "src/content/archive/allred.md", content: enc("---\ntitle: Allred\n---\nSkis.\n") },
        { path: "public/images/63d295458867650cdcc66775_allred-desktop.webp", content: enc("x") },
        { path: "src/lib/lock.ts", content: enc("export {};\n") },
      ],
      "Home redesign: older work and Calendar (#2)",
      AUTHOR,
    );
    await store.commit("outboard/home-redesign", [{ path: "outboard/threads/home-redesign/2.json", content: enc("{}") }], "Reply on #2", AUTHOR);
    expect((await cobie.json("GET", "/outboard/api/session")).body.summaries).toBe(true);
    const before = await store.head("outboard/home-redesign");
    const res = await cobie.json("POST", "/outboard/api/releases/home-redesign/summary", {});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ summary: "Two new pages and their pictures." });
    expect(asked[0]!.name).toBe("Home redesign");
    const digest = asked[0]!.digest;
    expect(digest).toContain("Pages (1): Calendar at /redesign/calendar, new");
    expect(digest).toContain("Content (1): Allred (Archive), new");
    expect(digest).toContain("Pictures (1): allred-desktop.webp, new");
    expect(digest).toContain("- Home redesign: older work and Calendar (#2)");
    expect(digest).not.toMatch(/src\/|public\/|Reply on #2/);
    expect(await store.head("outboard/home-redesign")).toBe(before);
  });

  it("refuses a commenter, a site with no writer, and a release with nothing in it", async () => {
    const { outboard, cobie } = await withRelease({ summarizer: async () => "Words." });
    expect((await cobie.json("POST", "/outboard/api/releases/home-redesign/summary", {})).status).toBe(409);
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("GET", "/outboard/api/session")).body.summaries).toBeUndefined();
    expect((await bo.json("POST", "/outboard/api/releases/home-redesign/summary", {})).status).toBe(403);

    const off = await withRelease({ summarizer: null });
    expect((await off.cobie.json("GET", "/outboard/api/session")).body.summaries).toBeUndefined();
    const res = await off.cobie.json("POST", "/outboard/api/releases/home-redesign/summary", {});
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/ANTHROPIC_API_KEY/);
  });
});
