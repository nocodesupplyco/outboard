import { describe, expect, it } from "vitest";
import { type NavDoc, NavDocSchema, navFor, navScope, navEntrySlug, scopeReach } from "../src/nav.js";

// A navigation is a record of its own, and a site has more than
// one: which one serves a page is the scope, longest match first.

const nav = (id: string, scope?: string[]): NavDoc => ({
  $schema: "corpus/nav/v0.1",
  id,
  title: id,
  ...(scope ? { scope } : {}),
  entries: ["home"],
});

describe("a navigation", () => {
  it("is a document with entries, a scope, and one action", () => {
    const parsed = NavDocSchema.safeParse({
      $schema: "corpus/nav/v0.1",
      id: "nav.docs",
      title: "Docs",
      scope: ["docs"],
      entries: ["home", { page: "docs", children: ["docs.cli"] }],
      cta: { label: "Get a key", target: "page.signup" },
    });
    expect(parsed.success).toBe(true);
    expect(NavDocSchema.safeParse({ $schema: "corpus/nav/v0.1", id: "docs", title: "Docs", entries: [] }).success).toBe(false);
    expect(NavDocSchema.safeParse({ $schema: "corpus/nav/v0.1", id: "nav.docs", title: "Docs", entries: [], scope: ["Docs!"] }).success).toBe(false);
    expect(navEntrySlug({ page: "docs", children: ["docs.cli"] })).toBe("docs");
    expect(navScope(nav("nav.main"))).toEqual(["*"]);
  });

  it("serves the pages its scope covers, the longest match winning", () => {
    const navs = [nav("nav.main"), nav("nav.docs", ["docs"]), nav("nav.api", ["docs.api"])];
    expect(navFor(navs, "pricing")?.id).toBe("nav.main");
    expect(navFor(navs, "docs")?.id).toBe("nav.docs");
    expect(navFor(navs, "docs.cli")?.id).toBe("nav.docs");
    expect(navFor(navs, "docs.api")?.id).toBe("nav.api");
    expect(navFor(navs, "docs.api.auth")?.id).toBe("nav.api");
    // A near-miss is not a match: `docs-old` is its own page, not under `docs`.
    expect(navFor(navs, "docs-old")?.id).toBe("nav.main");
    // No default and nothing covering it: the chrome falls back on its own.
    expect(navFor([nav("nav.docs", ["docs"])], "pricing")).toBeNull();
    expect(navFor([], "home")).toBeNull();
  });

  it("measures how closely a scope reaches a page", () => {
    expect(scopeReach("*", "anything")).toBe(0);
    expect(scopeReach("docs", "docs")).toBe(1);
    expect(scopeReach("docs.api", "docs.api.auth")).toBe(2);
    expect(scopeReach("docs", "pricing")).toBe(-1);
  });
});
