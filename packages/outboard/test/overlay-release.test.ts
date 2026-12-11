// @vitest-environment jsdom
// The dock's release row: what its label says, when Publish shows,
// and each release's colour.

import { describe, expect, it } from "vitest";
import { draftMessage, releaseState } from "../src/overlay/actions.js";
import { resolveMessage } from "../src/overlay/release.js";
import { store } from "../src/overlay/store.js";
import { parseMentions } from "../src/server/threads.js";
import type { Session } from "../src/overlay/api.js";
import { releaseHue } from "../src/overlay/format.js";
import { RELEASE_HUES } from "../src/server/hues.js";

const RELEASE = { $schema: "outboard-release/v0.1" as const, slug: "spring", name: "Spring", branch: "outboard/spring", createdBy: "cobie", createdAt: "2026-10-01T00:00:00Z", pr: null };
const session = (patch: Partial<Session>): Session => ({ scope: "spring", release: RELEASE, releases: [RELEASE], hosted: true, preview: null, changed: 2, ...patch }) as Session;

describe("the release's state", () => {
  it("is Live on the live site, and on a release that has changed nothing yet", () => {
    expect(releaseState(session({ scope: "main", release: null, changed: null }))).toBe("live");
    expect(releaseState(session({ changed: 0, preview: { url: null, current: false, state: "none" } }))).toBe("live");
    expect(releaseState(session({ release: { ...RELEASE, published: { by: "cobie", at: "2026-10-02T00:00:00Z" } } }))).toBe("live");
    expect(releaseState(null)).toBe("live");
  });

  it("is Building while its newest change builds, or before its first build", () => {
    expect(releaseState(session({ preview: { url: "https://spring.example", current: false, state: "building" } }))).toBe("building");
    expect(releaseState(session({ preview: { url: "https://spring.example", current: false, state: "none" } }))).toBe("building");
    expect(releaseState(session({ preview: { url: null, current: false, state: "building" } }))).toBe("building");
  });

  it("is Draft once it has changes and they are built, or where nothing builds", () => {
    expect(releaseState(session({ preview: { url: "https://spring.example", current: true, state: "ready" } }))).toBe("draft");
    // A failed build says so: never forever building, and Publish waits for one that works.
    expect(releaseState(session({ preview: { url: "https://spring.example", current: false, state: "failed" } }))).toBe("failed");
    // Locally the dev server renders the checked-out branch: no builds to wait for.
    expect(releaseState(session({ hosted: false, preview: null }))).toBe("draft");
    expect(releaseState(session({ changed: null }))).toBe("draft");
  });
});

describe("a release's colour", () => {
  it("is green for the live site and, with none recorded, the same of the ten for a release every time", () => {
    expect(releaseHue("main")).toBe("green");
    expect(RELEASE_HUES).toContain(releaseHue("spring-pricing"));
    expect(releaseHue("spring-pricing")).toBe(releaseHue("spring-pricing"));
  });
});

describe("Resolve with the agent", () => {
  const stale = [
    { severity: "warning" as const, rule: "claims/stale-figure", file: "pages/about/content.json", message: "\"More than 12,000 teams\" cites claim.teams-12k but doesn't say its figure (10,000+)" },
    { severity: "warning" as const, rule: "claims/stale-figure", file: "pages/pricing/content.json", path: "blocks[2].text", message: "\"12,000+ teams\" cites claim.teams-12k but doesn't say its figure (10,000+)" },
  ];

  it("drafts a message that mentions the agent and lists every instance with its file", () => {
    const text = resolveMessage("claude", "some words cite a claim but don’t say its figure", stale);
    expect(parseMentions(text, ["claude"])).toEqual(["claude"]);
    expect(text).toContain("- pages/about/content.json: \"More than 12,000 teams\"");
    expect(text).toContain("- pages/pricing/content.json (blocks[2].text): ");
    expect(text).toMatch(/fix these/);
    expect(text).toMatch(/ask me here before changing anything/);
  });

  it("puts the draft in the chat, unsent, and opens the chat on it", () => {
    store.set({ view: { kind: "release", slug: "spring" }, chatDraft: null, query: "x", tagFilter: ["copy"] });
    draftMessage("@claude hello");
    const first = store.get().chatDraft!;
    expect(first.text).toBe("@claude hello");
    expect(store.get().view).toEqual({ kind: "list" });
    expect(store.get().query).toBe("");
    expect(store.get().tagFilter).toEqual([]);
    // The same words again still land: the nonce repeats the request.
    draftMessage("@claude hello");
    expect(store.get().chatDraft!.nonce).not.toBe(first.nonce);
  });
});
