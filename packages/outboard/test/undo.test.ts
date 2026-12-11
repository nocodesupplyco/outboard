// Undoing a publish: an undo is a release whose draft takes a
// published release back off the site — on its own, or rolling the site
// back to before it — reviewed and published like any other.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOutboard, type Outboard } from "../src/server/index.js";
import { FakeGitHub } from "./fake-github.js";
import { outboardRepo, CONFIG, git, signIn, USERS, type Client } from "./helpers.js";

const repos: string[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) rmSync(r, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("undo a publish, on git", () => {
  function setup() {
    const dir = outboardRepo();
    repos.push(dir);
    writeFileSync(join(dir, "index.html"), "<h1>Home</h1>\n");
    writeFileSync(join(dir, "pricing.html"), "<h1>Pricing</h1>\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "site");
    const outboard = createOutboard({ repoRoot: dir, dev: true, mailer: null, tagger: null, secret: "git-test-secret-0123456789abcdefghij" });
    return { dir, outboard };
  }

  /** Start a release, change files on it, publish it; back on main after. */
  async function ship(dir: string, me: Client, name: string, files: Record<string, string>): Promise<string> {
    const created = await me.json("POST", "/outboard/api/releases", { name });
    expect(created.status).toBe(201);
    for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
    git(dir, "commit", "--quiet", "-am", `${name} changes`);
    const published = await me.json("POST", `/outboard/api/releases/${created.body.slug}/publish`, {});
    expect(published.status).toBe(200);
    expect(git(dir, "branch", "--show-current").trim()).toBe("main");
    return created.body.slug;
  }

  it("undoes one release and keeps what published after it", async () => {
    const { dir, outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    const polish = await ship(dir, me, "Home polish", { "index.html": "<h1>Welcome home</h1>\n" });
    await ship(dir, me, "Pricing copy", { "pricing.html": "<h1>Fair prices</h1>\n" });
    const comment = await me.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: { url: "http://localhost:4400/" }, body: "Looks good" });
    expect(comment.status).toBe(201);

    const undo = await me.json("POST", `/outboard/api/releases/${polish}/undo`, {});
    expect(undo.status).toBe(201);
    expect(undo.body).toMatchObject({ name: "Undo “Home polish”", slug: "undo-home-polish", base: "main", undoes: { slugs: ["home-polish"], before: false } });
    // The undo is the active release, checked out: its draft holds the site before the publish.
    expect(git(dir, "branch", "--show-current").trim()).toBe("outboard/undo-home-polish");
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("<h1>Home</h1>\n");
    expect(readFileSync(join(dir, "pricing.html"), "utf8")).toBe("<h1>Fair prices</h1>\n");
    // Outboard's own files stay: the published release's record and the comment.
    expect(JSON.parse(readFileSync(join(dir, "outboard/releases/home-polish.json"), "utf8")).published).toBeTruthy();
    expect(readFileSync(join(dir, "outboard/threads/main/1.json"), "utf8")).toContain("Looks good");
    expect(git(dir, "log", "-1", "--format=%s|%an", "outboard/undo-home-polish")).toBe("Undo “Home polish”|Cobie Moss\n");
    // Nothing is live yet: main still has the release.
    expect(git(dir, "show", "main:index.html")).toBe("<h1>Welcome home</h1>\n");

    const review = await me.json("GET", "/outboard/api/releases/undo-home-polish/changes");
    // In words, as any release reads: the heading goes back.
    expect(review.body.content.map((c: { file: string; items: { before: string; after: string }[] }) => [c.file, c.items[0]?.before, c.items[0]?.after])).toEqual([["index.html", "Welcome home", "Home"]]);
    const published = await me.json("POST", "/outboard/api/releases/undo-home-polish/publish", {});
    expect(published.status).toBe(200);
    expect(git(dir, "show", "main:index.html")).toBe("<h1>Home</h1>\n");
    expect(git(dir, "show", "main:pricing.html")).toBe("<h1>Fair prices</h1>\n");

    // Undone already: a second undo has nothing to take back, and leaves no release behind.
    const again = await me.json("POST", `/outboard/api/releases/${polish}/undo`, {});
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already off the site/);
    const list = await me.json("GET", "/outboard/api/releases");
    expect(list.body.releases.map((r: { slug: string }) => r.slug)).not.toContain("undo-home-polish-2");
    expect(git(dir, "branch", "--show-current").trim()).toBe("main");
  });

  it("rolls the site back to before a release, taking later ones too", async () => {
    const { dir, outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    const polish = await ship(dir, me, "Home polish", { "index.html": "<h1>Welcome home</h1>\n" });
    const pricing = await ship(dir, me, "Pricing copy", { "pricing.html": "<h1>Fair prices</h1>\n" });

    const back = await me.json("POST", `/outboard/api/releases/${polish}/undo`, { before: true });
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ name: "Roll back to before “Home polish”", undoes: { slugs: [pricing, polish], before: true } });
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("<h1>Home</h1>\n");
    expect(readFileSync(join(dir, "pricing.html"), "utf8")).toBe("<h1>Pricing</h1>\n");
    expect(readFileSync(join(dir, "outboard/releases/pricing-copy.json"), "utf8")).toContain("published");
  });

  it("refuses an undo a later release's same lines stand in the way of, and says what will work", async () => {
    const { dir, outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    const polish = await ship(dir, me, "Home polish", { "index.html": "<h1>Welcome home</h1>\n" });
    await ship(dir, me, "Home again", { "index.html": "<h1>Welcome back home</h1>\n" });
    const undo = await me.json("POST", `/outboard/api/releases/${polish}/undo`, {});
    expect(undo.status).toBe(409);
    expect(undo.body.error).toMatch(/edited the same lines.*Roll back to before it instead/);
    expect(git(dir, "branch", "--show-current").trim()).toBe("main");
    const list = await me.json("GET", "/outboard/api/releases");
    expect(list.body.releases.map((r: { slug: string }) => r.slug).sort()).toEqual(["home-again", "home-polish"]);
    // Rolling back works where undoing alone can't.
    const back = await me.json("POST", `/outboard/api/releases/${polish}/undo`, { before: true });
    expect(back.status).toBe(201);
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("<h1>Home</h1>\n");
  });

  it("has nothing to undo on a release that never published", async () => {
    const { outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    const created = await me.json("POST", "/outboard/api/releases", { name: "Draft" });
    const undo = await me.json("POST", `/outboard/api/releases/${created.body.slug}/undo`, {});
    expect(undo.status).toBe(409);
    expect(undo.body.error).toMatch(/hasn’t been published/);
  });
});

describe("undo a publish, on GitHub", () => {
  function setup() {
    const gh = new FakeGitHub();
    gh.seed("main", { "index.html": "<h1>Home</h1>\n", "pricing.html": "<h1>Pricing</h1>\n", "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify(CONFIG) });
    vi.stubGlobal("fetch", gh.fetch);
    vi.stubEnv("OUTBOARD_GITHUB_REPO", "acme/site");
    vi.stubEnv("OUTBOARD_GITHUB_TOKEN", "test-token");
    vi.stubEnv("OUTBOARD_SECRET", "test-secret-0123456789abcdef0123456789");
    const outboard = createOutboard({ dev: true, mailer: null, tagger: null, agentModel: null, siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
    return { gh, outboard };
  }

  async function post(outboard: Outboard, me: Client, path: string, body: unknown, release?: string): Promise<{ status: number; body: any }> {
    const kept: Promise<unknown>[] = [];
    const cookie = release ? `${me.cookie}; outboard_release=${release}` : me.cookie;
    const res = await outboard.handle(new Request(`http://localhost:4400${path}`, { method: "POST", headers: { "content-type": "application/json", cookie, origin: "http://localhost:4400" }, body: JSON.stringify(body) }), { waitUntil: (p) => kept.push(p) });
    await Promise.all(kept);
    return { status: res!.status, body: await res!.json() };
  }

  async function ship(gh: FakeGitHub, outboard: Outboard, me: Client, name: string, files: Record<string, string>): Promise<string> {
    const created = await post(outboard, me, "/outboard/api/releases", { name });
    expect(created.status).toBe(201);
    gh.externalCommit(`outboard/${created.body.slug}`, files, `${name} changes`);
    const published = await post(outboard, me, `/outboard/api/releases/${created.body.slug}/publish`, {}, created.body.slug);
    expect(published.status).toBe(200);
    return created.body.slug;
  }

  it("undoes one release through its proposed change, keeping later ones and Outboard's files", async () => {
    const { gh, outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    const polish = await ship(gh, outboard, me, "Home polish", { "index.html": "<h1>Welcome home</h1>\n" });
    await ship(gh, outboard, me, "Pricing copy", { "pricing.html": "<h1>Fair prices</h1>\n" });
    expect(gh.pulls.every((p) => p.merged_at)).toBe(true);

    const undo = await post(outboard, me, `/outboard/api/releases/${polish}/undo`, {});
    expect(undo.status).toBe(201);
    expect(gh.fileAt("outboard/undo-home-polish", "index.html")).toBe("<h1>Home</h1>\n");
    expect(gh.fileAt("outboard/undo-home-polish", "pricing.html")).toBe("<h1>Fair prices</h1>\n");
    expect(gh.fileAt("outboard/undo-home-polish", "outboard/releases/home-polish.json")).toContain("published");
    expect(gh.fileAt("main", "index.html")).toBe("<h1>Welcome home</h1>\n");
    expect(gh.pulls.at(-1)).toMatchObject({ head: "outboard/undo-home-polish", base: "main", state: "open" });

    const back = await post(outboard, me, `/outboard/api/releases/${polish}/undo`, { before: true });
    expect(back.status).toBe(201);
    expect(back.body.slug).toBe("roll-back-to-before-home-polish");
    expect(gh.fileAt("outboard/roll-back-to-before-home-polish", "index.html")).toBe("<h1>Home</h1>\n");
    expect(gh.fileAt("outboard/roll-back-to-before-home-polish", "pricing.html")).toBe("<h1>Pricing</h1>\n");
    expect(gh.fileAt("outboard/roll-back-to-before-home-polish", "outboard/releases/undo-home-polish.json")).toBeNull();
    expect(gh.fileAt("outboard/roll-back-to-before-home-polish", "outboard/releases/pricing-copy.json")).toContain("published");

    const published = await post(outboard, me, "/outboard/api/releases/undo-home-polish/publish", {}, "undo-home-polish");
    expect(published.status).toBe(200);
    expect(gh.fileAt("main", "index.html")).toBe("<h1>Home</h1>\n");
    expect(gh.fileAt("main", "pricing.html")).toBe("<h1>Fair prices</h1>\n");
  });
});
