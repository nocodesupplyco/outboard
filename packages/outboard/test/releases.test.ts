// The release view and roles (contracts §7): what each role may do,
// a release's changes in plain language, and Publish — the content check,
// then one merge into the live site.

import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { changedParts, codeLabel, entryIdOf, lineCounts, releaseChanges, revertPart, threadRefs } from "../src/server/changes.js";
import { normalizeConfig, roleOf } from "../src/server/config.js";
import { memoryStore } from "../src/server/store.js";
import type { Release } from "../src/server/types.js";
import { CONFIG, seededStore, signIn, testOutboard, USERS } from "./helpers.js";

const PLAIN = fileURLToPath(new URL("../../../fixtures/corpus-plain", import.meta.url));
const enc = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : `${JSON.stringify(v, null, 2)}\n`);
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");
const AUTHOR = { name: "Claude", email: "claude@outboard.local" };

function setup(config: Record<string, unknown> = CONFIG) {
  const repo = mkdtempSync(join(tmpdir(), "outboard-releases-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  const files: Record<string, string> = {
    "outboard/users.json": JSON.stringify(USERS),
    "outboard/outboard.json": JSON.stringify(config),
  };
  for (const rel of ["pages/pricing/content.json", "claims/claims.json"]) files[`outboard/content/${rel}`] = readFileSync(join(repo, "outboard/content", rel), "utf8");
  files["src/pages/pricing.astro"] = "---\nconst a = 1;\n---\n<h1>Pricing</h1>\n";
  const store = memoryStore({ files });
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
  return { outboard, store, repo };
}

describe("roles", () => {
  it("fills unset permissions from the role of the same name, else a commenter's", () => {
    const config = normalizeConfig({ roles: { admin: { label: "Owner" }, editor: {}, writer: { edit: true }, viewer: { agent: "none" } } });
    expect(config.roles.admin).toEqual({ label: "Owner", edit: true, agent: "anything", publish: true, manage: true });
    expect(config.roles.editor).toMatchObject({ label: "Editor", edit: true, publish: true });
    expect(config.roles.writer).toEqual({ label: "writer", edit: true, agent: "content", publish: false, manage: false });
    expect(config.roles.viewer!.agent).toBe("none");
    expect(roleOf(config, { role: "nobody" })).toMatchObject({ edit: false, agent: "content" });
  });

  it("puts the role's permissions on the session, and enforces them", async () => {
    const { outboard } = setup();
    const bo = await signIn(outboard, "bo@example.com");
    const session = await bo.json("GET", "/outboard/api/session");
    expect(session.body.user.can).toEqual({ label: "Commenter", edit: false, agent: "content", publish: false, manage: false });
    expect((await bo.json("POST", "/outboard/api/releases", { name: "Mine" })).status).toBe(403);
    // A commenter's @Claude asks for content only.
    const t = await bo.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "@claude fix the typo" });
    expect(t.body.agent).toMatchObject({ id: "claude", state: "queued", allow: "content" });
    const ana = await signIn(outboard, "ana@example.com");
    const a = await ana.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "@claude redo the hero" });
    expect(a.body.agent.allow).toBeUndefined();
  });

  it("leaves a mention a mention for a role whose mentions trigger nothing", async () => {
    const { outboard } = setup({ ...CONFIG, roles: { admin: {}, editor: {}, commenter: { agent: "none" } } });
    const bo = await signIn(outboard, "bo@example.com");
    const t = await bo.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "@claude please look" });
    expect(t.status).toBe(201);
    expect(t.body.agent).toBeNull();
    expect(t.body.comments[0].mentions).toEqual(["claude"]);
    const page = await bo.json("POST", "/outboard/api/threads", { page: { path: "/careers" }, anchor: null, meta: {}, body: "A careers page", request: { kind: "page" } });
    expect(page.status).toBe(403);
  });
});

describe("plain-language changes", () => {
  it("names entries, files and threads the way a person would", () => {
    expect(entryIdOf("pages/pricing/content.json")).toBe("pages/pricing");
    expect(entryIdOf("posts/one-plan.md")).toBe("posts/one-plan");
    // A change is named as a person would say it, and sits in the group a reviewer reads it in.
    expect(codeLabel("apps/site/src/pages/careers.astro")).toEqual({ label: "Careers", path: "/careers", group: "page" });
    expect(codeLabel("src/pages/index.astro")).toEqual({ label: "Home", path: "/", group: "page" });
    expect(codeLabel("src/pages/redesign/first-loaf.astro")).toMatchObject({ label: "First loaf", path: "/redesign/first-loaf" });
    expect(codeLabel("src/pages/blog/[slug].astro")).toEqual({ label: "Blog pages", note: "One layout for /blog/[slug]", group: "page" });
    expect(codeLabel("src/components/SiteNav.astro")).toEqual({ label: "SiteNav", note: "Component", group: "component" });
    expect(codeLabel("src/styles/site.css")).toEqual({ label: "Site", note: "Styles", group: "style" });
    expect(codeLabel("src/content/archive/why-ux.md")).toEqual({ label: "Why ux", note: "Archive", group: "content", collection: "archive" });
    expect(codeLabel("public/images/63d295455931112ca24ec120_5f544cc1bd87eb40e59d10e3_screen1.jpeg")).toEqual({ label: "screen1.jpeg", group: "media", url: "/images/63d295455931112ca24ec120_5f544cc1bd87eb40e59d10e3_screen1.jpeg" });
    expect(codeLabel("src/assets/logo.svg")).toEqual({ label: "logo.svg", group: "media" });
    expect(codeLabel("package.json")).toEqual({ label: "Packages", note: "package.json", group: "code" });
    expect(codeLabel("docs/content.md")).toEqual({ label: "Content", note: "Notes", group: "code" });
    expect(codeLabel("astro.config.mjs")).toMatchObject({ note: "Setup", group: "code" });
    expect(codeLabel("src/lib/lock.ts")).toEqual({ label: "lock.ts", note: "Script", group: "code" });
    // A static site's pages folder says each page's path.
    expect(codeLabel("public/blog/first-loaf.html", "public")).toEqual({ label: "First loaf", path: "/blog/first-loaf", group: "page" });
    expect(codeLabel("public/blog/index.html", "public")).toEqual({ label: "Blog", path: "/blog", group: "page" });
    expect(codeLabel("index.html", "")).toEqual({ label: "Home", path: "/", group: "page" });
    expect(codeLabel("public/styles.css", "public")).toEqual({ label: "Styles", group: "style" });
    expect(codeLabel("www/img/loaf.jpg", "www")).toMatchObject({ group: "media", url: "/img/loaf.jpg" });
    expect(threadRefs("Claude: hero subtitle (#3, #12) #3")).toEqual([3, 12]);
    expect(lineCounts(enc("a\nb\nc"), enc("a\nB\nc\nd"))).toEqual({ added: 2, removed: 1 });
  });

  it("walks a page entry block by block, by id", async () => {
    const page = {
      id: "page.careers",
      meta: { title: "Careers", description: "Work with us", canonicalUrl: "/careers" },
      blocks: [
        { id: "b.hero", type: "section", role: "hero", title: "Join us", subtitle: "We build calm tools." },
        { id: "b.roles", type: "section", title: "Open roles", blocks: [{ id: "b.r1", type: "text", content: [{ t: "Designer" }] }] },
      ],
    };
    const store = memoryStore({ files: { "outboard/content/pages/careers/content.json": JSON.stringify(page) } });
    await store.createBranch("outboard/hiring", "main");
    const next = structuredClone(page);
    next.blocks[0]!.subtitle = "We build calm, careful tools.";
    next.meta.title = "Careers at Harbor";
    next.blocks[1]!.blocks!.push({ id: "b.r2", type: "text", content: [{ t: "Engineer" }] });
    next.blocks.reverse();
    await store.commit("outboard/hiring", [{ path: "outboard/content/pages/careers/content.json", content: enc(next) }], "Claude: careers copy (#2)", AUTHOR);
    await store.commit("outboard/hiring", [{ path: "src/pages/careers.astro", content: enc("<h1>Careers</h1>\n") }], "Claude: careers page (#2)", AUTHOR);
    await store.commit("outboard/hiring", [{ path: "outboard/threads/hiring/2.json", content: enc({}) }], "Reply on #2", { name: "Ana", email: "ana@example.com" });
    const release: Release = { $schema: "outboard-release/v0.1", slug: "hiring", name: "Hiring", branch: "outboard/hiring", createdBy: "ana", createdAt: "", pr: null };
    const changes = await releaseChanges({ store, release, base: "main", outboardRoot: "outboard", corpusPath: "outboard/content" });
    expect(changes.content).toHaveLength(1);
    const c = changes.content[0]!;
    expect(c).toMatchObject({ entry: "pages/careers", title: "Careers at Harbor", kind: "page", status: "modified", path: "/careers", threads: [2], by: ["Claude"] });
    expect(c.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Page title", change: "changed", before: "Careers", after: "Careers at Harbor" }),
        expect.objectContaining({ label: "Hero section · Subtitle", change: "changed", before: "We build calm tools.", after: "We build calm, careful tools." }),
        expect.objectContaining({ label: "Section “Open roles” · Text", change: "added", after: "Engineer" }),
        expect.objectContaining({ label: "Order", change: "changed", before: "Hero section, Section “Open roles”", after: "Section “Open roles”, Hero section" }),
      ]),
    );
    expect(changes.code).toEqual([expect.objectContaining({ file: "src/pages/careers.astro", label: "Careers", group: "page", path: "/careers", status: "added", added: 2, threads: [2] })]);
    // A thread's own changes: only the commits that name it.
    const none = await releaseChanges({ store, release, base: "main", outboardRoot: "outboard", corpusPath: "outboard/content", thread: 5 });
    expect(none.content.length + none.code.length).toBe(0);
  });
});

describe("the release view and Publish", () => {
  it("lists a release's changes, refuses a role that can't publish, and publishes into the live site", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    const created = await cobie.json("POST", "/outboard/api/releases", { name: "Spring pricing" });
    expect(created.status).toBe(201);
    const ana = await signIn(outboard, "ana@example.com");
    // An edit through the content editor lands on the release.
    const view = await ana.json("GET", "/outboard/api/entries?id=claim.price-team");
    const saved = await ana.json("PUT", "/outboard/api/entries?id=claim.price-team", { version: view.body.version, doc: { ...view.body.doc, value: "$14" } });
    expect(saved.status).toBe(200);
    await store.commit("outboard/spring-pricing", [{ path: "src/pages/pricing.astro", content: enc("---\nconst a = 2;\n---\n<h1>Pricing</h1>\n") }], "Claude: pricing layout", AUTHOR);

    const report = await ana.json("GET", "/outboard/api/releases/spring-pricing/changes");
    expect(report.status).toBe(200);
    expect(report.body.content[0]).toMatchObject({ kind: "claims", title: "Claims", by: ["Ana Ruiz"] });
    expect(report.body.content[0].items).toContainEqual(expect.objectContaining({ label: "Claim “The Team plan costs $12 per seat per month” · Value", change: "changed", before: "$12", after: "$14" }));
    expect(report.body.code[0]).toMatchObject({ label: "Pricing", group: "page", added: 1, removed: 1 });
    expect(report.body.conversation).toEqual({ total: 0, open: 0 });
    expect(report.body.check).toMatchObject({ errors: 0 });
    // The Pages panel's Draft tab: the pages it changed by path; the claim, which no one page shows, as site-wide.
    const pages = await ana.json("GET", "/outboard/api/releases/spring-pricing/changes?pages=1");
    expect(pages.body).toEqual({ pages: [{ path: "/pricing", status: "modified", kept: false, comments: 0 }], sitewide: 1 });

    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("POST", "/outboard/api/releases/spring-pricing/publish", {})).status).toBe(403);
    const pub = await cobie.json("POST", "/outboard/api/releases/spring-pricing/publish", {});
    expect(pub.status).toBe(200);
    expect(pub.body.active).toBe("main");
    expect(pub.body.release.published).toMatchObject({ by: "cobie" });
    expect(dec(await store.read("main", "src/pages/pricing.astro"))).toContain("const a = 2");
    expect(dec(await store.read("main", "outboard/releases/spring-pricing.json"))).toContain('"published"');
    expect(store.commits.at(-1)!.message).toBe("Publish “Spring pricing”");
    // Published is final: no second publish, and no switching back to it.
    expect((await cobie.json("POST", "/outboard/api/releases/spring-pricing/publish", {})).status).toBe(409);
    expect((await cobie.json("POST", "/outboard/api/releases/spring-pricing/activate", {})).status).toBe(409);
  });

  it("answers a reopened Review with 304 until the release, its base or its comments move", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Later" });
    await store.commit("outboard/later", [{ path: "src/pages/pricing.astro", content: enc("<h1>Release</h1>\n") }], "release edit", AUTHOR);
    const first = await cobie.call("GET", "/outboard/api/releases/later/changes");
    const etag = first.headers.get("etag");
    expect(first.status).toBe(200);
    expect(etag).toMatch(/^W\/"r1:/);
    const again = await cobie.call("GET", "/outboard/api/releases/later/changes", undefined, { "if-none-match": etag! });
    expect(again.status).toBe(304);
    // A request's changes and the Pages list are read as before, without one.
    expect((await cobie.call("GET", "/outboard/api/releases/later/changes?pages=1")).headers.get("etag")).toBeNull();
    // A commit on the release.
    await store.commit("outboard/later", [{ path: "src/pages/pricing.astro", content: enc("<h1>Release 2</h1>\n") }], "release edit", AUTHOR);
    const moved = await cobie.call("GET", "/outboard/api/releases/later/changes", undefined, { "if-none-match": etag! });
    expect(moved.status).toBe(200);
    const etag2 = moved.headers.get("etag")!;
    expect(etag2).not.toBe(etag);
    // The live site moving changes what Bring In Live Changes offers.
    await store.commit("main", [{ path: "src/pages/careers.astro", content: enc("<h1>Careers</h1>\n") }], "new page", AUTHOR);
    const live = await cobie.call("GET", "/outboard/api/releases/later/changes", undefined, { "if-none-match": etag2 });
    expect(live.status).toBe(200);
    const etag3 = live.headers.get("etag")!;
    // A comment changes the conversation.
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "Looks good", scope: "later" });
    const talked = await cobie.call("GET", "/outboard/api/releases/later/changes", undefined, { "if-none-match": etag3 });
    expect(talked.status).toBe(200);
    expect(((await talked.json()) as { conversation: { total: number } }).conversation.total).toBe(1);
  });

  it("brings the live site's changes into a release, and says what both changed when it can't", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Later" });
    await store.commit("outboard/later", [{ path: "src/pages/pricing.astro", content: enc("<h1>Release</h1>\n") }], "release edit", AUTHOR);
    await store.commit("main", [{ path: "src/pages/careers.astro", content: enc("<h1>Careers</h1>\n") }, { path: "outboard/threads/main/7.json", content: enc({}) }], "new page", AUTHOR);
    const before = await cobie.json("GET", "/outboard/api/releases/later/changes");
    expect(before.body.live).toEqual({ files: 1 });
    const brought = await cobie.json("POST", "/outboard/api/releases/later/update", {});
    expect(brought.status).toBe(200);
    expect(brought.body.files).toEqual(["src/pages/careers.astro"]);
    expect(dec(await store.read("outboard/later", "src/pages/careers.astro"))).toContain("Careers");
    expect(dec(await store.read("outboard/later", "src/pages/pricing.astro"))).toContain("Release");
    expect(store.commits.at(-1)!.message).toBe("Bring the live site’s changes into “Later”");
    expect((await cobie.json("GET", "/outboard/api/releases/later/changes")).body.live).toEqual({ files: 0 });
    // A commenter can't change the release.
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("POST", "/outboard/api/releases/later/update", {})).status).toBe(403);
    // Both change one file: nothing moves.
    await store.commit("main", [{ path: "src/pages/pricing.astro", content: enc("<h1>Hotfix</h1>\n") }], "hotfix", AUTHOR);
    const count = store.commits.length;
    const clash = await cobie.json("POST", "/outboard/api/releases/later/update", {});
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatch(/both changed src\/pages\/pricing\.astro, so it can’t bring them in yet/);
    expect(store.commits.length).toBe(count);
  });

  it("discards one change, or every change, putting the files back as the live site has them", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Tidy" });
    await store.commit("outboard/tidy", [{ path: "src/pages/pricing.astro", content: enc("<h1>Release</h1>\n") }, { path: "src/pages/new.astro", content: enc("<h1>New</h1>\n") }, { path: "src/styles.css", content: enc("h1{}\n") }], "release edits", AUTHOR);
    // A commenter can't.
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("POST", "/outboard/api/releases/tidy/discard", { files: ["src/pages/pricing.astro"] })).status).toBe(403);
    const one = await cobie.json("POST", "/outboard/api/releases/tidy/discard", { files: ["src/pages/pricing.astro"] });
    expect(one.status).toBe(200);
    expect(one.body.files).toEqual(["src/pages/pricing.astro"]);
    expect(dec(await store.read("outboard/tidy", "src/pages/pricing.astro"))).toContain("const a = 1");
    expect(store.commits.at(-1)!.message).toBe("Discard the change to src/pages/pricing.astro in “Tidy”");
    // Gone already: nothing moves.
    expect((await cobie.json("POST", "/outboard/api/releases/tidy/discard", { files: ["src/pages/pricing.astro"] })).status).toBe(409);
    const all = await cobie.json("POST", "/outboard/api/releases/tidy/discard", {});
    expect(all.body.files.sort()).toEqual(["src/pages/new.astro", "src/styles.css"]);
    expect(await store.read("outboard/tidy", "src/pages/new.astro")).toBeNull();
    expect(store.commits.at(-1)!.message).toBe("Discard every change in “Tidy”");
    const report = await cobie.json("GET", "/outboard/api/releases/tidy/changes");
    expect(report.body.content.length + report.body.code.length).toBe(0);
    // The release record and its threads stay.
    expect(await store.read("outboard/tidy", "outboard/releases/tidy.json")).not.toBeNull();
    expect((await cobie.json("POST", "/outboard/api/releases/tidy/discard", {})).status).toBe(409);
  });

  it("discards one change on a page, keeping its others", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Split" });
    const file = "outboard/content/pages/pricing/content.json";
    const live = JSON.parse(dec(await store.read("outboard/split", file)));
    const page = structuredClone(live);
    page.meta.title = "Prices";
    page.blocks[0].title = "Every plan";
    page.blocks[0].blocks[0].items[0].attrs.badge = "Most popular";
    await store.commit("outboard/split", [{ path: file, content: enc(page) }], "edits (#1)", AUTHOR);
    const report = await cobie.json("GET", "/outboard/api/releases/split/changes");
    const items = report.body.content[0].items as { label: string; part?: string }[];
    expect(items.map((i) => i.label)).toEqual(["Page title", "Section “Every plan” · Title", "Section “Every plan” · Group · Item “Team” · Attrs · Badge"]);
    expect(new Set(items.map((i) => i.part)).size).toBe(3);
    // The section's title goes; the page's title and the badge stay.
    const title = items[1]!.part!;
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("POST", "/outboard/api/releases/split/discard", { files: [file], part: title })).status).toBe(403);
    const one = await cobie.json("POST", "/outboard/api/releases/split/discard", { files: [file], part: title });
    expect(one.status).toBe(200);
    const now = JSON.parse(dec(await store.read("outboard/split", file)));
    expect(now.blocks[0].title).toBe("Plans");
    expect(now.meta.title).toBe("Prices");
    expect(now.blocks[0].blocks[0].items[0].attrs.badge).toBe("Most popular");
    expect(store.commits.at(-1)!.message).toBe(`Discard one change to ${file} in “Split”`);
    // Gone already: nothing moves.
    expect((await cobie.json("POST", "/outboard/api/releases/split/discard", { files: [file], part: title })).status).toBe(409);
    expect((await cobie.json("POST", "/outboard/api/releases/split/discard", { files: [file, "x"], part: title })).status).toBe(400);
    // The last two go one at a time, and the file is the live site's own again.
    for (const item of (await cobie.json("GET", "/outboard/api/releases/split/changes")).body.content[0].items as { part: string }[])
      expect((await cobie.json("POST", "/outboard/api/releases/split/discard", { files: [file], part: item.part })).status).toBe(200);
    expect(dec(await store.read("outboard/split", file))).toBe(dec(enc(live)));
    const after = await cobie.json("GET", "/outboard/api/releases/split/changes");
    expect(after.body.content.length).toBe(0);
  });

  it("puts back a reorder, a removed block and an added one on their own", () => {
    const base = { id: "p", blocks: [{ id: "a", title: "A" }, { id: "b", title: "B", badge: "Hot" }, { id: "c", title: "C" }, { id: "d", title: "D" }] };
    const head = { id: "p", blocks: [{ id: "c", title: "C" }, { id: "a", title: "A" }, { id: "n", title: "New" }, { id: "b", title: "B" }] };
    const text = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
    const parts = [...changedParts(text(base), text(head))].map((p) => JSON.parse(p) as string[]);
    expect(parts).toEqual(expect.arrayContaining([["k:blocks", "order"], ["k:blocks", "id:d"], ["k:blocks", "id:n"], ["k:blocks", "id:b", "k:badge"]]));
    const put = (steps: string[]) => JSON.parse(revertPart(text(base), text(head), JSON.stringify(steps))!) as typeof head;
    // The order: shared blocks back in the live order, the new one where it was.
    expect(put(["k:blocks", "order"]).blocks.map((b) => b.id)).toEqual(["a", "b", "n", "c"]);
    // A removed block comes back after the one it followed.
    expect(put(["k:blocks", "id:d"]).blocks.map((b) => b.id)).toEqual(["c", "d", "a", "n", "b"]);
    // An added block leaves; a removed field comes back.
    expect(put(["k:blocks", "id:n"]).blocks.map((b) => b.id)).toEqual(["c", "a", "b"]);
    expect(put(["k:blocks", "id:b", "k:badge"]).blocks[3]).toEqual({ id: "b", title: "B", badge: "Hot" });
    // A part that isn't a change: nothing.
    expect(revertPart(text(base), text(head), JSON.stringify(["k:id"]))).toBeNull();
    // Tabs stay tabs.
    expect(revertPart(JSON.stringify(base, null, "\t"), JSON.stringify(head, null, "\t"), JSON.stringify(["k:blocks", "id:n"]))).toMatch(/^\{\n\t"id"/);
  });

  it("moves a change into another release: committed there, put back here", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Now" });
    await cobie.json("POST", "/outboard/api/releases", { name: "Later" });
    await store.commit("outboard/now", [{ path: "src/pages/pricing.astro", content: enc("<h1>Spring</h1>\n") }, { path: "src/pages/new.astro", content: enc("<h1>New</h1>\n") }], "edits", AUTHOR);
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("POST", "/outboard/api/releases/now/move", { files: ["src/pages/new.astro"], to: "later" })).status).toBe(403);
    const moved = await cobie.json("POST", "/outboard/api/releases/now/move", { files: ["src/pages/new.astro"], to: "later" });
    expect(moved.status).toBe(200);
    expect(moved.body.to.slug).toBe("later");
    expect(dec(await store.read("outboard/later", "src/pages/new.astro"))).toContain("New");
    expect(await store.read("outboard/now", "src/pages/new.astro")).toBeNull();
    expect(store.commits.at(-2)!.message).toBe("Move the change to src/pages/new.astro from “Now” into “Later”");
    expect(store.commits.at(-1)!.message).toBe("Move the change to src/pages/new.astro into “Later”");
    expect((await cobie.json("GET", "/outboard/api/releases/later/changes")).body.code.map((c: { file: string }) => c.file)).toEqual(["src/pages/new.astro"]);
    // A file both releases changed stays put.
    await store.commit("outboard/later", [{ path: "src/pages/pricing.astro", content: enc("<h1>Later</h1>\n") }], "later edit", AUTHOR);
    const count = store.commits.length;
    const clash = await cobie.json("POST", "/outboard/api/releases/now/move", { files: ["src/pages/pricing.astro"], to: "later" });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatch(/“Later” changes src\/pages\/pricing\.astro too/);
    expect(store.commits.length).toBe(count);
    // Locally general updates are the live site: nothing waits there.
    expect((await cobie.json("POST", "/outboard/api/releases/now/move", { files: ["src/pages/pricing.astro"], to: "main" })).status).toBe(409);
    expect((await cobie.json("POST", "/outboard/api/releases/now/move", { files: ["src/pages/pricing.astro"], to: "now" })).status).toBe(400);
  });

  it("undoes the mark and says why when both sides changed the same lines", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Clash" });
    await store.commit("outboard/clash", [{ path: "src/pages/pricing.astro", content: enc("<h1>Release</h1>\n") }], "release edit", AUTHOR);
    await store.commit("main", [{ path: "src/pages/pricing.astro", content: enc("<h1>Hotfix</h1>\n") }], "hotfix", AUTHOR);
    const pub = await cobie.json("POST", "/outboard/api/releases/clash/publish", {});
    expect(pub.status).toBe(409);
    expect(pub.body.error).toMatch(/both changed src\/pages\/pricing\.astro, so it can’t publish yet/);
    expect(dec(await store.read("main", "src/pages/pricing.astro"))).toContain("Hotfix");
    expect(JSON.parse(dec(await store.read("outboard/clash", "outboard/releases/clash.json"))).published).toBeNull();
  });

  it("reports each step of a publish as it goes, then the answer", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Steps" });
    await store.commit("outboard/steps", [{ path: "src/pages/pricing.astro", content: enc("---\nconst a = 3;\n---\n<h1>Pricing</h1>\n") }], "Claude: pricing layout", AUTHOR);
    const res = await cobie.call("POST", "/outboard/api/releases/steps/publish", {}, { accept: "application/x-ndjson" });
    expect(res.headers.get("content-type")).toMatch(/application\/x-ndjson/);
    const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.filter((l) => l.step).map((l) => l.step)).toEqual(["check", "save", "merge", "switch"]);
    const done = lines.at(-1).done;
    expect(done.release.published).toMatchObject({ by: "cobie" });
    expect(done.active).toBe("main");
    expect(done.commit).toBe(await store.head!("main"));
    // A store with no host to build it: the publish is live as it merges.
    expect((await cobie.json("GET", `/outboard/api/published?commit=${encodeURIComponent(done.commit)}`)).body).toEqual({ state: "live" });
    expect((await cobie.json("GET", "/outboard/api/published")).status).toBe(400);
    // A refusal arrives as the last line, with its status.
    const again = await cobie.call("POST", "/outboard/api/releases/steps/publish", {}, { accept: "application/x-ndjson" });
    const last = (await again.text()).trim().split("\n").map((l) => JSON.parse(l)).at(-1);
    expect(last).toMatchObject({ status: 409, error: expect.any(String) });
  });

  it("holds a publish while the content check finds errors", async () => {
    const { outboard, repo } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Broken" });
    // The release is checked out, so the check reads the working corpus: break a claim citation there.
    const file = join(repo, "outboard/content", "pages", "pricing", "content.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, readFileSync(file, "utf8").replace(/claim\.price-team/g, "claim.nope"));
    const pub = await cobie.json("POST", "/outboard/api/releases/broken/publish", {});
    expect(pub.status).toBe(409);
    expect(pub.body.check.errors).toBeGreaterThan(0);
  });
});

void seededStore;

describe("a hosted store", () => {
  it("keeps each person's active release in their own cookie", async () => {
    const store = seededStore();
    // A hosted store can't check a branch out.
    const hosted = { ...store, switchTo: undefined, dirty: undefined } as typeof store;
    const { outboard } = testOutboard({ store: hosted });
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    const created = await cobie.json("POST", "/outboard/api/releases", { name: "Launch" });
    const cookie = created.res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^outboard_release=launch; Path=\//);
    cobie.cookie += `; ${cookie.split(";")[0]}`;
    expect((await cobie.json("GET", "/outboard/api/session")).body.scope).toBe("launch");
    expect((await ana.json("GET", "/outboard/api/session")).body.scope).toBe("main");
    // A comment lands in the asker's own release.
    const t = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "Hero copy" });
    expect(t.body.id).toBe("launch/1");
    const a = await ana.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "Footer" });
    expect(a.body.id).toBe("main/1");
  });
});

describe("Delete Release", () => {
  it("marks the release deleted on its branch, closes its proposed change, and lets only its starter or a publisher do it", async () => {
    const store = seededStore();
    const closed: number[] = [];
    // A hosted store, with a proposed change open for each release.
    const hosted = {
      ...store,
      switchTo: undefined,
      dirty: undefined,
      proposals: {
        find: async (head: string) => ({ number: head.length, url: `https://github.com/o/r/pull/${head.length}`, state: "open" as const, draft: true }),
        open: async () => ({ number: 1, url: "", state: "open" as const, draft: true }),
        merge: async () => undefined,
        close: async (n: number) => void closed.push(n),
      },
    } as typeof store;
    const { outboard } = testOutboard({ store: hosted });
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    const bo = await signIn(outboard, "bo@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    const mine = await ana.json("POST", "/outboard/api/releases", { name: "Ana’s" });
    ana.cookie += `; ${mine.res.headers.get("set-cookie")!.split(";")[0]}`;

    // A commenter can't; an editor, who can publish, deletes their own here.
    expect((await bo.json("DELETE", "/outboard/api/releases/spring")).status).toBe(403);
    const own = await ana.json("DELETE", `/outboard/api/releases/${mine.body.slug}`);
    expect(own.status).toBe(200);
    expect(own.body.active).toBe("main");
    expect(own.res.headers.get("set-cookie")).toMatch(/^outboard_release=main;/);
    expect((await ana.json("GET", "/outboard/api/session")).body.scope).toBe("main");

    // A publisher can delete anyone's. The mark is a commit on its branch, the branch stays.
    const del = await cobie.json("DELETE", "/outboard/api/releases/spring");
    expect(del.status).toBe(200);
    expect(del.body.release.deleted).toMatchObject({ by: "cobie" });
    expect(store.commits.at(-1)!.message).toBe("Delete “Spring”");
    expect(JSON.parse(dec(await store.read("outboard/spring", "outboard/releases/spring.json"))).deleted).toMatchObject({ by: "cobie" });
    expect(closed).toEqual([`outboard/${mine.body.slug}`.length, "outboard/spring".length]);

    // Gone from Outboard: no list, no review, no switching to it, no second delete.
    expect((await cobie.json("GET", "/outboard/api/releases")).body.releases).toEqual([]);
    expect((await cobie.json("GET", "/outboard/api/releases/spring/changes")).status).toBe(404);
    expect((await cobie.json("POST", "/outboard/api/releases/spring/activate", {})).status).toBe(404);
    expect((await cobie.json("DELETE", "/outboard/api/releases/spring")).status).toBe(404);
    // General updates are never deleted.
    expect((await cobie.json("DELETE", "/outboard/api/releases/main")).status).toBe(409);
  });
});

describe("a release's pages", () => {
  it("adds pages by hand, lists them after its changed and commented pages, and takes only hand-added ones out", async () => {
    const { outboard, store } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    await store.commit("outboard/spring", [{ path: "src/pages/pricing.astro", content: enc("<h1>Pricing!</h1>\n") }], "pricing", AUTHOR);
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/about" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: {}, body: "Shorter?" });
    // A chat message names its page for context only: it doesn't put the page in the release.
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/contact" }, anchor: null, meta: {}, body: "Who reviews this?" });

    const added = await cobie.json("POST", "/outboard/api/releases/spring/pages", { add: ["/careers/", "/pricing", "/outboard/x", "nope", "/careers"] });
    expect(added.status).toBe(200);
    expect(added.body).toEqual({ pages: ["/careers", "/pricing"], added: ["/careers", "/pricing"], removed: [] });
    expect(store.commits.at(-1)!.message).toBe("Add 2 pages to “Spring”");
    expect(JSON.parse(dec(await store.read("outboard/spring", "outboard/releases/spring.json"))).pages).toEqual(["/careers", "/pricing"]);
    // Nothing new: no commit.
    const n = store.commits.length;
    await cobie.json("POST", "/outboard/api/releases/spring/pages", { add: ["/careers"] });
    expect(store.commits.length).toBe(n);

    const list = await cobie.json("GET", "/outboard/api/releases/spring/changes?pages=1");
    expect(list.body.pages).toEqual([
      { path: "/about", status: null, kept: false, comments: 1 },
      { path: "/pricing", status: "modified", kept: true, comments: 0 },
      { path: "/careers", status: null, kept: true, comments: 0 },
    ]);
    // Taking /pricing out leaves it in the release: it changed there.
    const out = await cobie.json("POST", "/outboard/api/releases/spring/pages", { remove: ["/pricing", "/careers"] });
    expect(out.body).toEqual({ pages: [], added: [], removed: ["/careers", "/pricing"] });
    expect((await cobie.json("GET", "/outboard/api/releases/spring/changes?pages=1")).body.pages.map((p: { path: string }) => p.path)).toEqual(["/about", "/pricing"]);
    // A page only a resolved comment names is no longer the release's.
    const about = (await cobie.json("GET", "/outboard/api/threads")).body.threads.find((t: { page: { path: string } }) => t.page.path === "/about");
    expect((await cobie.json("PATCH", `/outboard/api/threads/spring/${about.number}`, { resolved: true })).status).toBe(200);
    expect((await cobie.json("GET", "/outboard/api/releases/spring/changes?pages=1")).body.pages.map((p: { path: string }) => p.path)).toEqual(["/pricing"]);
    // Publishing and deleting keep the list on the release's file.
    await cobie.json("POST", "/outboard/api/releases/spring/pages", { add: ["/team"] });
    expect((await cobie.json("POST", "/outboard/api/releases/spring/publish", {})).status).toBe(200);
    expect(JSON.parse(dec(await store.read("main", "outboard/releases/spring.json"))).pages).toEqual(["/team"]);
    expect((await cobie.json("POST", "/outboard/api/releases/spring/pages", { add: ["/x"] })).status).toBe(409);
  });

  it("refuses a role that can't change a release, and an empty ask", async () => {
    const { outboard } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("POST", "/outboard/api/releases/spring/pages", { add: ["/a"] })).status).toBe(403);
    expect((await cobie.json("POST", "/outboard/api/releases/spring/pages", { add: ["no"] })).status).toBe(400);
    // Locally, general updates are the live site: there's nothing to gather.
    expect((await cobie.json("POST", "/outboard/api/releases/main/pages", { add: ["/a"] })).status).toBe(404);
  });
});
