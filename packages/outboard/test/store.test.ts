import { readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirtyTreeError, gitStore, JOIN_MS, joinOrStart, memoryStore, serialised, StoreChangedError, StoreConflictError } from "../src/server/store.js";
import { git, tempRepo } from "./helpers.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const author = { name: "Ana Ruiz", email: "ana@example.com" };
const repos: string[] = [];
const repo = (files?: Record<string, string>) => {
  const dir = tempRepo(files);
  repos.push(dir);
  return dir;
};
afterEach(() => {
  for (const r of repos.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("gitStore", () => {
  it("commits on the checked-out branch through the working tree, only the given paths", async () => {
    const dir = repo({ "src/page.html": "<h1>hi</h1>\n" });
    // Someone's unrelated work in progress: staged and unstaged.
    writeFileSync(join(dir, "src/page.html"), "<h1>edited</h1>\n");
    writeFileSync(join(dir, "notes.txt"), "draft\n");
    git(dir, "add", "notes.txt");
    const store = gitStore({ repoRoot: dir });
    await store.commit("main", [{ path: "outboard/threads/main/1.json", content: enc.encode('{"n":1}\n') }], "Comment #1 on /", author);

    expect(git(dir, "log", "-1", "--format=%s|%an|%ae")).toBe("Comment #1 on /|Ana Ruiz|ana@example.com\n");
    expect(git(dir, "show", "--name-only", "--format=", "HEAD").trim()).toBe("outboard/threads/main/1.json");
    // The work in progress is untouched: still modified, still staged.
    const status = git(dir, "status", "--porcelain");
    expect(status).toContain(" M src/page.html");
    expect(status).toContain("A  notes.txt");
    expect(readFileSync(join(dir, "outboard/threads/main/1.json"), "utf8")).toBe('{"n":1}\n');
  });

  it("deletes through the working tree too", async () => {
    const dir = repo({ "outboard/threads/main/1.json": "{}\n", "outboard/threads/main/1.webp": "x" });
    const store = gitStore({ repoRoot: dir });
    await store.commit("main", [{ path: "outboard/threads/main/1.json", content: null }, { path: "outboard/threads/main/1.webp", content: null }], "Delete #1", author);
    expect(existsSync(join(dir, "outboard/threads/main/1.json"))).toBe(false);
    expect(git(dir, "ls-files", "outboard/content").trim()).toBe("");
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
  });

  it("commits to a branch that is not checked out with a temporary index, leaving the tree alone", async () => {
    const dir = repo();
    git(dir, "branch", "outboard/q1");
    const store = gitStore({ repoRoot: dir });
    await store.commit("outboard/q1", [{ path: "outboard/threads/q1/1.json", content: enc.encode("{}\n") }, { path: "outboard/threads/q1/1.png", content: new Uint8Array([0, 1, 2, 255]) }], "Comment #1 on /pricing", author);
    expect(git(dir, "log", "-1", "--format=%s|%an", "outboard/q1")).toBe("Comment #1 on /pricing|Ana Ruiz\n");
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(existsSync(join(dir, "outboard/content"))).toBe(false);
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
    // Binary content survives.
    expect([...(await store.read("outboard/q1", "outboard/threads/q1/1.png"))!]).toEqual([0, 1, 2, 255]);
    expect(await store.list("outboard/q1", "outboard/threads/q1")).toEqual(["1.json", "1.png"]);
    // Deleting by index as well.
    await store.commit("outboard/q1", [{ path: "outboard/threads/q1/1.png", content: null }], "Delete", author);
    expect(await store.list("outboard/q1", "outboard/threads/q1")).toEqual(["1.json"]);
  });

  it("refuses to move a branch that moved underneath it (compare-and-swap)", async () => {
    const dir = repo();
    git(dir, "branch", "outboard/q1");
    const store = gitStore({
      repoRoot: dir,
      beforeUpdateRef: () => {
        // Someone else commits to the branch in between.
        const tree = git(dir, "rev-parse", "outboard/q1^{tree}").trim();
        const parent = git(dir, "rev-parse", "outboard/q1").trim();
        const other = git(dir, "commit-tree", tree, "-p", parent, "-m", "someone else").trim();
        git(dir, "update-ref", "refs/heads/outboard/q1", other);
      },
    });
    await expect(store.commit("outboard/q1", [{ path: "a.txt", content: enc.encode("a") }], "mine", author)).rejects.toBeInstanceOf(StoreConflictError);
    expect(git(dir, "log", "-1", "--format=%s", "outboard/q1")).toBe("someone else\n");
  });

  it("writes over a file only while it holds what the writer read, on both paths", async () => {
    const dir = repo({ "page.json": "one\n" });
    git(dir, "branch", "outboard/q1");
    const store = gitStore({ repoRoot: dir });
    for (const branch of ["main", "outboard/q1"]) {
      const read = (await store.read(branch, "page.json"))!;
      await store.commit(branch, [{ path: "page.json", content: enc.encode("theirs\n") }], "theirs", author);
      await expect(store.commit(branch, [{ path: "page.json", content: enc.encode("mine\n"), was: read }], "mine", author)).rejects.toBeInstanceOf(StoreChangedError);
      expect(dec.decode((await store.read(branch, "page.json"))!)).toBe("theirs\n");
      await store.commit(branch, [{ path: "page.json", content: enc.encode("mine\n"), was: enc.encode("theirs\n") }], "mine", author);
      expect(dec.decode((await store.read(branch, "page.json"))!)).toBe("mine\n");
    }
    const mem = memoryStore({ files: { "page.json": "one" } });
    await expect(mem.commit("main", [{ path: "page.json", content: enc.encode("x"), was: enc.encode("two") }], "x", author)).rejects.toBeInstanceOf(StoreChangedError);
    await mem.commit("main", [{ path: "page.json", content: enc.encode("x"), was: enc.encode("one") }], "x", author);
    expect(dec.decode((await mem.read("main", "page.json"))!)).toBe("x");
  });

  it("serialises concurrent writes so none is lost", async () => {
    const dir = repo();
    git(dir, "branch", "outboard/q1");
    const store = gitStore({ repoRoot: dir });
    await Promise.all(Array.from({ length: 6 }, (_, i) => store.commit(i % 2 ? "main" : "outboard/q1", [{ path: `f/${i}.txt`, content: enc.encode(String(i)) }], `write ${i}`, author)));
    expect((await store.list("main", "f")).length).toBe(3);
    expect((await store.list("outboard/q1", "f")).length).toBe(3);
  });

  it("reads the working tree on the checked-out branch and the ref elsewhere", async () => {
    const dir = repo({ "outboard/users.json": '{"v":1}' });
    git(dir, "branch", "outboard/q1");
    writeFileSync(join(dir, "outboard/users.json"), '{"v":2}');
    const store = gitStore({ repoRoot: dir });
    expect(dec.decode((await store.read("main", "outboard/users.json"))!)).toBe('{"v":2}');
    expect(dec.decode((await store.read("outboard/q1", "outboard/users.json"))!)).toBe('{"v":1}');
    expect(await store.read("main", "nope.json")).toBeNull();
    expect(await store.read("outboard/q1", "nope.json")).toBeNull();
    await expect(store.read("main", "../etc/passwd")).rejects.toThrow(/unsafe/);
  });

  it("versions change when a directory does, on both paths", async () => {
    const dir = repo();
    git(dir, "branch", "outboard/q1");
    const store = gitStore({ repoRoot: dir });
    expect(await store.version("main", "t")).toBeNull();
    await store.commit("main", [{ path: "t/1.json", content: enc.encode("1") }], "1", author);
    const v1 = await store.version("main", "t");
    await store.commit("main", [{ path: "t/2.json", content: enc.encode("22") }], "2", author);
    expect(await store.version("main", "t")).not.toBe(v1);
    await store.commit("outboard/q1", [{ path: "t/1.json", content: enc.encode("1") }], "1", author);
    const r1 = await store.version("outboard/q1", "t");
    await store.commit("outboard/q1", [{ path: "t/1.json", content: enc.encode("2") }], "2", author);
    expect(await store.version("outboard/q1", "t")).not.toBe(r1);
  });

  it("creates, lists and switches branches, refusing a dirty tree", async () => {
    const dir = repo({ "site/index.html": "a\n", "outboard/outboard.json": "{}\n" });
    const store = gitStore({ repoRoot: dir });
    expect(await store.defaultBranch()).toBe("main");
    await store.createBranch("outboard/q1-launch", "main");
    expect(await store.branches("outboard/")).toEqual(["outboard/q1-launch"]);

    writeFileSync(join(dir, "site/index.html"), "dirty\n");
    expect(await store.dirty()).toEqual(["site/index.html"]);
    expect(await store.dirty(["site"])).toEqual([]);
    await expect(store.switchTo!("outboard/q1-launch")).rejects.toBeInstanceOf(DirtyTreeError);
    expect(await store.currentBranch()).toBe("main");

    git(dir, "checkout", "--", "site/index.html");
    writeFileSync(join(dir, "untracked.txt"), "fine\n");
    await store.switchTo!("outboard/q1-launch");
    expect(await store.currentBranch()).toBe("outboard/q1-launch");
    // Home stays main once known, even with a release checked out.
    expect(await store.defaultBranch()).toBe("main");
  });

  it("finds home from main when started on a release branch", async () => {
    const dir = repo();
    git(dir, "checkout", "--quiet", "-b", "outboard/q1");
    expect(await gitStore({ repoRoot: dir }).defaultBranch()).toBe("main");
    expect(await gitStore({ repoRoot: dir, defaultBranch: "trunk" }).defaultBranch()).toBe("trunk");
  });
});

describe("memoryStore", () => {
  it("keeps the contract: branches, reads, lists, a commit log", async () => {
    const store = memoryStore({ files: { "a/1.json": "1" } });
    await store.createBranch("outboard/x", "main");
    await store.commit("outboard/x", [{ path: "a/2.json", content: enc.encode("2") }], "two", author);
    expect(await store.list("main", "a")).toEqual(["1.json"]);
    expect(await store.list("outboard/x", "a")).toEqual(["1.json", "2.json"]);
    expect(store.commits.map((c) => c.message)).toEqual(["two"]);
    await store.switchTo!("outboard/x");
    expect(await store.currentBranch()).toBe("outboard/x");
    expect(await store.defaultBranch()).toBe("main");
  });
});

describe("gitStore default branch, restarted mid-release", () => {
  it("is the branch the checked-out release grew from, not origin's HEAD when that is older", async () => {
    const dir = tempRepo();
    git(dir, "branch", "old-default");
    writeFileSync(join(dir, "a.txt"), "on main\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "main moves on");
    git(dir, "update-ref", "refs/remotes/origin/old-default", "old-default");
    git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/old-default");
    git(dir, "switch", "--quiet", "-c", "outboard/launch");
    expect(await gitStore({ repoRoot: dir }).defaultBranch()).toBe("main");
  });
});

describe("work shared between requests", () => {
  afterEach(() => vi.useRealTimers());

  it("joins work in flight, and starts it afresh when it never finishes", async () => {
    vi.useFakeTimers();
    let started = 0;
    const start = () => (started++, Promise.resolve("fresh"));
    expect(await joinOrStart(Promise.resolve("shared"), start)).toBe("shared");
    expect(started).toBe(0);
    // A cancelled request's work on a Worker: it never settles.
    const joined = joinOrStart(new Promise<string>(() => {}), start);
    await vi.advanceTimersByTimeAsync(JOIN_MS);
    expect(await joined).toBe("fresh");
    expect(started).toBe(1);
    // A joined read that failed — its request cancelled by a reload — is
    // started afresh; a failure of its own passes through.
    expect(await joinOrStart(Promise.reject(new Error("cancelled")), start)).toBe("fresh");
    expect(started).toBe(2);
    await expect(joinOrStart(undefined, () => Promise.reject(new Error("nope")))).rejects.toThrow("nope");
  });

  it("lets a write go once the one before it has held the lock too long", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    void serialised("test-lock", () => new Promise<void>(() => order.push("stuck")));
    const next = serialised("test-lock", async () => void order.push("next"));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(order).toEqual(["stuck"]);
    await vi.advanceTimersByTimeAsync(1_000);
    await next;
    expect(order).toEqual(["stuck", "next"]);
  });
});

