// Outboard over a real temp repository: the routes commit as the person, a
// release is a branch that gets checked out, and a dirty tree refuses it.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOutboard } from "../src/server/index.js";
import { outboardRepo, git, ORIGIN, PNG_1PX, signIn } from "./helpers.js";

const repos: string[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) rmSync(r, { recursive: true, force: true });
});

function setup(withSecret = true) {
  const dir = outboardRepo();
  repos.push(dir);
  writeFileSync(join(dir, "index.html"), "<h1>Home</h1>\n");
  git(dir, "add", "index.html");
  git(dir, "commit", "--quiet", "-m", "site");
  const outboard = createOutboard({ repoRoot: dir, dev: true, mailer: null, tagger: null, ...(withSecret ? { secret: "git-test-secret-0123456789abcdefghij" } : {}) });
  return { dir, outboard };
}

const thread = (body: string, extra: Record<string, unknown> = {}) => ({ page: { path: "/" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: { url: `${ORIGIN}/` }, body, ...extra });

describe("Outboard on git", () => {
  it("commits a comment on the checked-out branch as the person", async () => {
    const { dir, outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    const res = await me.json("POST", "/outboard/api/threads", thread("Make it warmer", { screenshot: `data:image/png;base64,${PNG_1PX}` }));
    expect(res.status).toBe(201);
    expect(git(dir, "log", "-1", "--format=%s|%an <%ae>")).toBe("Comment #1 on /|Cobie Moss <cobie@example.com>\n");
    expect(git(dir, "show", "--name-only", "--format=", "HEAD").trim().split("\n").sort()).toEqual(["outboard/threads/main/1.json", "outboard/threads/main/1.png"]);
    expect(JSON.parse(readFileSync(join(dir, "outboard/threads/main/1.json"), "utf8")).id).toBe("main/1");
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
  });

  it("creates a release as a branch, checks it out, and keeps general feedback on main", async () => {
    const { dir, outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    const rel = await me.json("POST", "/outboard/api/releases", { name: "Spring menu" });
    expect(rel.status).toBe(201);
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("outboard/spring-menu");
    expect(git(dir, "log", "-1", "--format=%s|%an", "outboard/spring-menu")).toBe("New release “Spring menu”|Cobie Moss\n");
    expect(existsSync(join(dir, "outboard/releases/spring-menu.json"))).toBe(true);

    const onRelease = await me.json("POST", "/outboard/api/threads", thread("For the release"));
    expect(onRelease.body.id).toBe("spring-menu/1");
    expect(git(dir, "log", "-1", "--format=%s", "outboard/spring-menu")).toBe("Comment #1 on /\n");

    // main is not checked out: the comment lands there through a temporary index.
    const general = await me.json("POST", "/outboard/api/threads", thread("General", { scope: "main" }));
    expect(general.body.id).toBe("main/1");
    expect(git(dir, "log", "-1", "--format=%s|%an", "main")).toBe("Comment #1 on /|Cobie Moss\n");
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
    expect(existsSync(join(dir, "outboard/threads/main/1.json"))).toBe(false);
    expect((await me.json("GET", "/outboard/api/threads?scope=main")).body.threads[0].comments[0].body).toBe("General");

    expect((await me.json("POST", "/outboard/api/releases/main/activate", {})).body).toEqual({ active: "main", go: null });
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect((await me.json("GET", "/outboard/api/session")).body.scope).toBe("main");
  });

  it("refuses a release with a clear 409 while the tree is dirty outside the Outboard root", async () => {
    const { dir, outboard } = setup();
    const me = await signIn(outboard, "cobie@example.com");
    writeFileSync(join(dir, "index.html"), "<h1>Work in progress</h1>\n");
    const res = await me.json("POST", "/outboard/api/releases", { name: "Spring menu" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/uncommitted changes: index\.html/);
    expect(git(dir, "branch", "--list", "outboard/*").trim()).toBe("");
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("<h1>Work in progress</h1>\n");
  });

  it("generates its secret into .outboard/ when none is given", async () => {
    const prev = process.env.OUTBOARD_SECRET;
    delete process.env.OUTBOARD_SECRET;
    try {
      const { dir, outboard } = setup(false);
      await signIn(outboard, "cobie@example.com");
      expect(existsSync(join(dir, ".outboard/secret"))).toBe(true);
      expect(git(dir, "status", "--porcelain").trim()).toBe("");
    } finally {
      if (prev !== undefined) process.env.OUTBOARD_SECRET = prev;
    }
  });
});
