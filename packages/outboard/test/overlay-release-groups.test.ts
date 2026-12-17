import { describe, expect, it } from "vitest";
import { byCollection, fileSize, groupChanges, summarize, tileWord } from "../src/overlay/release-groups.js";
import type { CodeChange, ContentChange } from "../src/server/types.js";

const code = (file: string, group: CodeChange["group"], status: CodeChange["status"] = "added", more: Partial<CodeChange> = {}): CodeChange => ({ file, label: file, group, status, added: 1, removed: 0, subjects: [], threads: [], by: [], ...more });
const entry = (file: string, kind: ContentChange["kind"], status: ContentChange["status"] = "modified"): ContentChange => ({ file, entry: file, title: file, kind, status, items: [], threads: [], by: [] });

describe("the review by kind", () => {
  it("gathers changes into the groups a reviewer reads, code last, empty ones left out", () => {
    const groups = groupChanges(
      [entry("pages/pricing", "page"), entry("claims/claims", "claims")],
      [code("lock.ts", "code"), code("a.jpg", "media"), code("calendar.astro", "page"), code("allred.md", "content", "added", { collection: "archive" })],
    );
    expect(groups.map((g) => [g.key, g.content.length + g.code.length])).toEqual([["pages", 2], ["content", 2], ["media", 1], ["code", 1]]);
    expect(groups[0]!.label).toBe("Pages");
    expect(groups.at(-1)!.label).toBe("Behind the scenes");
  });

  it("says what the release is in one sentence, and whether anything existing changes", () => {
    const fresh = groupChanges([], [code("a", "page"), code("b", "page"), code("c", "content"), code("d", "media"), code("e", "media"), code("package.json", "code", "modified")]);
    expect(summarize(fresh)).toEqual({ text: "2 new pages, 1 new entry and 2 new media files.", fresh: true });
    const mixed = groupChanges([entry("pages/pricing", "page")], [code("a", "page"), code("site.css", "style", "modified"), code("Nav.astro", "component")]);
    expect(summarize(mixed)).toEqual({ text: "2 pages, 1 style change and 1 new component.", fresh: false });
    expect(summarize(groupChanges([], [code("lock.ts", "code")]))).toEqual({ text: "1 new change behind the scenes.", fresh: false });
    expect(summarize([])).toBeNull();
  });

  it("says what happened to a group in a word", () => {
    const word = (code_: CodeChange[], content: ContentChange[] = []) => tileWord(groupChanges(content, code_)[0]!);
    expect(word([code("a", "page"), code("b", "page")])).toBe("New");
    expect(word([code("a", "page", "modified")], [entry("pages/pricing", "page")])).toBe("Updated");
    expect(word([code("a", "page", "deleted")])).toBe("Removed");
    expect(word([code("a", "page"), code("b", "page", "modified"), code("c", "page", "deleted")])).toBe("Changes");
  });

  it("keeps a collection's entries together, and reads a size", () => {
    const by = byCollection([code("a", "content", "added", { collection: "archive" }), code("b", "content"), code("c", "content", "added", { collection: "archive" })]);
    expect(by.map(([c, items]) => [c, items.length])).toEqual([["archive", 2], ["", 1]]);
    expect([fileSize(900), fileSize(216126), fileSize(11_100_000)]).toEqual(["900 B", "211 KB", "10.6 MB"]);
  });
});
