// Content's sections and folders: what the panel opens on, and the
// folders that follow a page's address or an asset's id.

import { describe, expect, it } from "vitest";
import type { ContentIndex, IndexItem } from "../src/server/types.js";
import { buildSections, folderOf, placeAt, type Row } from "../src/overlay/content-sections.js";

const page = (path: string, title: string): IndexItem => ({ kind: "page", id: path, title, path });
const asset = (id: string): IndexItem => ({ kind: "asset", id, title: id });

/** A row list as words: a page's path, a folder as `[name: …]`. */
const shape = (rows: Row[]): string[] => rows.map((r) => (r.kind === "item" ? r.item.id : `[${r.folder.name}: ${shape(r.folder.rows).join(", ")}]`));

const pagesOnly: ContentIndex = {
  pages: [page("/", "Home"), page("/about", "About"), page("/blog", "Our blog"), page("/blog/one", "One"), page("/blog/two", "Two"), page("/docs/guides/a", "A"), page("/docs/guides/b", "B"), page("/docs/faq", "FAQ"), page("/pricing", "Pricing")],
  corpus: null,
};

describe("Content's sections and folders", () => {
  it("sorts folders among the pages A to Z, a folder's own page and the home page first", () => {
    const [pages] = buildSections(pagesOnly);
    expect(shape(pages!.rows)).toEqual(["/", "/about", "[Docs: /docs/faq, [Guides: /docs/guides/a, /docs/guides/b]]", "[Our blog: /blog, /blog/one, /blog/two]", "/pricing"]);
    expect(pages!.count).toBe(9);
  });

  it("leaves a page alone when nothing shares its address", () => {
    const [pages] = buildSections({ pages: [page("/", "Home"), page("/blog", "Blog"), page("/blog/one", "One")], corpus: null });
    expect(shape(pages!.rows)).toEqual(["/", "[Blog: /blog, /blog/one]"]);
    const [flat] = buildSections({ pages: [page("/a", "A"), page("/b/c", "C")], corpus: null });
    expect(shape(flat!.rows)).toEqual(["/a", "/b/c"]);
    const [numbered] = buildSections({ pages: [page("/p10", "Part 10"), page("/p2", "part 2")], corpus: null });
    expect(shape(numbered!.rows)).toEqual(["/p2", "/p10"]);
  });

  it("opens a site with one section on it, and walks to a folder, dropping what's gone", () => {
    const sections = buildSections(pagesOnly);
    expect(placeAt(sections, [])?.section.id).toBe("pages");
    const deep = placeAt(sections, ["pages", "docs", "docs/guides"]);
    expect(deep?.title).toBe("Guides");
    expect(deep?.count).toBe(2);
    expect(placeAt(sections, ["pages", "docs", "gone"])?.title).toBe("Docs");
  });

  it("lists a corpus site's sections in today's order, and folders assets by their id", () => {
    const index: ContentIndex = {
      pages: [page("/", "Home"), page("/pricing", "Pricing")],
      corpus: {
        collections: [{ name: "pages", label: "Pages", count: 3 }],
        items: [
          { kind: "entry", id: "pages/home", title: "Home", path: "/" },
          { kind: "entry", id: "pages/category.news", title: "News" },
          { kind: "claim", id: "claim.price", title: "$19" },
          asset("asset.hero"),
          asset("asset.team.ana"),
          asset("asset.team.bo"),
        ],
      },
    };
    const sections = buildSections(index);
    expect(sections.map((s) => s.label)).toEqual(["Pages", "Pages without an address", "Claims", "Assets"]);
    expect(shape(sections[1]!.rows)).toEqual(["pages/category.news"]);
    expect(shape(sections[3]!.rows)).toEqual(["asset.hero", "[Team: asset.team.ana, asset.team.bo]"]);
    expect(placeAt(sections, [])).toBeNull();
    expect(folderOf(sections).get("asset-asset.team.bo")).toBe("Team");
    expect(folderOf(sections).has("asset-asset.hero")).toBe(false);
  });
});
