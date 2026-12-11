// Content's sections set by the site's developers: outboard.json's
// `ui.content`, read once and leniently, and the sections it makes.

import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/server/config.js";
import { parseUi } from "../src/server/ui.js";
import { buildIndex } from "../src/server/content.js";
import { buildSections, matcher, placeAt, type Row } from "../src/overlay/content-sections.js";
import { applyOps, emptyStructure } from "../src/server/structure.js";
import type { ContentIndex, IndexItem } from "../src/server/types.js";

const page = (path: string, title: string): IndexItem => ({ kind: "page", id: path, title, path });
const shape = (rows: Row[]): string[] => rows.map((r) => (r.kind === "item" ? r.item.id : `[${r.folder.name}: ${shape(r.folder.rows).join(", ")}]`));

const index: ContentIndex = {
  pages: [page("/", "Home"), page("/pricing", "Pricing"), page("/docs", "Docs"), page("/docs/start", "Start"), page("/docs/guides/a", "A"), page("/docs/guides/b", "B")],
  corpus: {
    collections: [{ name: "blog", label: "Blog", count: 2 }],
    items: [
      { kind: "entry", id: "blog/one", title: "One" },
      { kind: "entry", id: "blog/two", title: "Two" },
      { kind: "claim", id: "claim.price", title: "$19" },
      { kind: "claim", id: "claim.soc2", title: "SOC 2" },
      { kind: "global", id: "global.nav", title: "Navigation" },
      { kind: "asset", id: "asset.hero", title: "Hero" },
    ],
  },
};

describe("outboard.json › ui.content", () => {
  it("reads the sections, giving each kind's first catch-all its own id so earlier arranging stays", () => {
    const warnings: string[] = [];
    const ui = parseUi(
      {
        content: {
          sections: [
            { show: "pages", label: "Docs", match: "/docs/**" },
            { show: "pages" },
            { show: "collection:blog", label: "Posts", folders: "none" },
            { show: "claims", id: "facts" },
            { show: "pages", label: "Docs" },
            { show: "everything" },
            { show: "assets", folders: "sideways", label: "" },
          ],
        },
      },
      (m) => warnings.push(m),
    );
    expect(ui.content?.sections).toEqual([
      { id: "pages-docs", show: "pages", label: "Docs", match: "/docs/**" },
      { id: "pages", show: "pages" },
      { id: "c-blog", show: "collection:blog", label: "Posts", folders: "none" },
      { id: "facts", show: "claims" },
      { id: "pages-docs-2", show: "pages", label: "Docs" },
      { id: "assets", show: "assets" },
    ]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatch(/sections\[5\]\.show/);
  });

  it("sits in the config beside the rest, and an unusable `ui` is warned and left out", () => {
    expect(normalizeConfig({ ui: { content: { sections: [{ show: "claims" }] } } }).ui).toEqual({ content: { sections: [{ id: "claims", show: "claims" }] } });
    expect(normalizeConfig({ ui: "tabs please" }).ui).toBeUndefined();
    expect(parseUi({ content: { sections: "all" } })).toEqual({});
  });

  it("matches an address by parts, a trailing /** taking its folder's own page", () => {
    const docs = matcher("/docs/**");
    expect([docs("/docs"), docs("/docs/a/b"), docs("/docsy")]).toEqual([true, true, false]);
    const one = matcher("/blog/*");
    expect([one("/blog/a"), one("/blog/a/b"), one("/blog")]).toEqual([true, false, false]);
    expect(matcher("claim.price-*")("claim.price-team")).toBe(true);
  });
});

describe("the sections a config makes", () => {
  const config = parseUi({
    content: {
      sections: [
        { show: "pages" },
        { show: "pages", label: "Docs", match: "/docs/**" },
        { show: "collection:blog", label: "Posts", folders: "none" },
        { show: "claims" },
        { show: "collection:gone" },
      ],
    },
  }).content!;

  it("splits a kind by match, folds a matched section below its fixed part, and puts what nothing takes in Other", () => {
    const sections = buildSections(index, undefined, config);
    expect(sections.map((s) => [s.id, s.label, s.count])).toEqual([
      ["pages", "Pages", 2],
      ["pages-docs", "Docs", 4],
      ["c-blog", "Posts", 2],
      ["claims", "Claims", 2],
      ["other", "Other", 2],
    ]);
    expect(shape(sections[1]!.rows)).toEqual(["/docs", "[Guides: /docs/guides/a, /docs/guides/b]", "/docs/start"]);
    expect(sections[2]!.hand).toBe(false);
    expect(shape(sections[4]!.rows)).toEqual(["asset.hero", "global.nav"]);
    expect(sections[4]!.hand).toBe(true);
  });

  it("lets pages take folders made by hand, arranged under the section's id", () => {
    const hand = parseUi({ content: { sections: [{ show: "pages", folders: "hand" }] } }).content!;
    const structure = applyOps(emptyStructure(), [
      { op: "folder", section: "pages", id: "campaign", name: "Campaign" },
      { op: "move", section: "pages", keys: ["/pricing", "/docs/start"], to: "campaign" },
    ]);
    const [pages] = buildSections(index, structure, hand);
    expect(pages!.hand).toBe(true);
    expect(shape(pages!.rows)).toEqual(["/docs/guides/a", "/docs/guides/b", "[Campaign: /pricing, /docs/start]", "/docs", "/"]);
    expect(placeAt(buildSections(index, structure, hand), ["pages", "campaign"])?.count).toBe(2);
  });

  it("without a config, is today's sections", () => {
    expect(buildSections(index).map((s) => s.id)).toEqual(["pages", "c-blog", "globals", "claims", "assets"]);
  });

  it("lists the site's gated pages in their own section, after Pages, from `ui.content.gated`", () => {
    const warns: string[] = [];
    const ui = parseUi({ content: { gated: [{ path: "/analytics/", title: "Analytics" }, { path: "/team/reports" }, { path: "https://evil.example/x" }, { path: "/analytics" }] } }, (m) => warns.push(m));
    expect(ui.content).toEqual({ sections: [], gated: [{ path: "/analytics", title: "Analytics" }, { path: "/team/reports", title: "Reports" }] });
    expect(warns).toHaveLength(1);
    const crawled = [{ path: "/", title: "Home", text: "", entries: [] }, { path: "/analytics", title: "Sign in", text: "", entries: [] }];
    const idx = buildIndex(crawled, null, ui.content!.gated);
    expect(idx.pages.map((p) => [p.id, p.title, !!p.gated])).toEqual([["/", "Home", false], ["/analytics", "Analytics", true], ["/team/reports", "Reports", true]]);
    const sections = buildSections(idx, undefined, ui.content);
    expect(sections.map((s) => [s.id, s.label, s.count])).toEqual([["pages", "Pages", 1], ["gated", "Gated", 2]]);
    // Placed among a site's own sections by `"show": "gated"`, renamed like any other.
    const placed = buildSections(idx, undefined, parseUi({ content: { sections: [{ show: "gated", label: "Team only" }, { show: "pages" }] } }).content);
    expect(placed.map((s) => [s.id, s.label])).toEqual([["gated", "Team only"], ["pages", "Pages"]]);
  });
});
