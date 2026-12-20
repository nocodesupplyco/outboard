// The hosted store against an in-memory GitHub, and the store contract's
// branch/merge semantics run alike over memory, git and GitHub.

import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appJwt, githubStore, GithubApiError, GithubRateLimitError, importRsaKey, joinMessages, rateLimitWait, pkcs1ToPkcs8, type GithubStoreOptions } from "../src/server/github.js";
import { DirtyTreeError, gitStore, memoryStore, StoreChangedError, StoreConflictError, type RepoStore } from "../src/server/store.js";
import { githubStoreFromEnv } from "../src/server/hosted.js";
import { previewAddress, previewAlias } from "../src/server/preview.js";
import { createOutboard } from "../src/server/index.js";
import { FakeGitHub } from "./fake-github.js";
import { CONFIG, git, signIn, tempRepo, USERS } from "./helpers.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const author = { name: "Ana Ruiz", email: "ana@example.com" };
const bot = { name: "Claude", email: "claude@outboard.local" };
const text = (b: Uint8Array | null) => (b === null ? null : dec.decode(b));

function fakeStore(files: Record<string, string>, extra: Partial<GithubStoreOptions> = {}) {
  const gh = new FakeGitHub();
  gh.seed("main", files);
  const store = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch, ...extra });
  return { gh, store };
}

// ---------------------------------------------------------------------------
// The contract, alike over every backend.
// ---------------------------------------------------------------------------

const SEED = {
  "README.md": "# test\n",
  "site/index.html": "a\n",
  "outboard/users.json": "{}\n",
  "outboard/threads/main/1.json": '{"n":1}\n',
};

const repos: string[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) rmSync(r, { recursive: true, force: true });
});

const backends: [string, () => RepoStore][] = [
  ["memory", () => memoryStore({ files: SEED })],
  [
    "git",
    () => {
      const dir = tempRepo(SEED);
      repos.push(dir);
      return gitStore({ repoRoot: dir });
    },
  ],
  ["github", () => fakeStore(SEED).store],
];

describe.each(backends)("store contract: %s", (name, make) => {
  it("reads and lists a branch", async () => {
    const store = make();
    expect(await store.defaultBranch()).toBe("main");
    expect(text(await store.read("main", "site/index.html"))).toBe("a\n");
    expect(await store.read("main", "site/nope.html")).toBeNull();
    expect(await store.read("nope-branch", "site/index.html")).toBeNull();
    expect(await store.list("main", "outboard")).toEqual(["users.json"]); // files only, not the threads dir
    expect(await store.list("main", "outboard/threads/main")).toEqual(["1.json"]);
    expect(await store.list("main", "missing")).toEqual([]);
    if (name !== "memory") await expect(store.read("main", "../etc/passwd")).rejects.toThrow(/unsafe/);
  });

  it("names each file's content by id, alike across branches", async () => {
    const store = make();
    await store.createBranch("outboard/ids", "main");
    await store.commit("outboard/ids", [{ path: "outboard/users.json", content: enc.encode('{"users":[]}\n') }], "Change users", author);
    const draft = await store.ids!("outboard/ids", "outboard");
    expect(draft).not.toBeNull();
    expect([...draft!.keys()].sort()).toEqual(["outboard/threads/main/1.json", "outboard/users.json"]);
    // Checked out locally, the working tree can't say; elsewhere the same bytes share an id.
    const live = await store.ids!("main", "outboard");
    if (name === "git") expect(live).toBeNull();
    else {
      expect(live!.get("outboard/threads/main/1.json")).toBe(draft!.get("outboard/threads/main/1.json"));
      expect(live!.get("outboard/users.json")).not.toBe(draft!.get("outboard/users.json"));
    }
  });

  it("commits, deletes, and versions a dir only when it changes", async () => {
    const store = make();
    await store.createBranch("outboard/q1", "main");
    expect(await store.branches("outboard/")).toEqual(["outboard/q1"]);
    const v0 = await store.version!("outboard/q1", "outboard/threads");
    expect(v0).not.toBeNull();
    expect(await store.version!("outboard/q1", "outboard/nothing")).toBeNull();
    await store.commit(
      "outboard/q1",
      [
        { path: "outboard/threads/q1/1.json", content: enc.encode("{}\n") },
        { path: "outboard/threads/main/1.json", content: null },
      ],
      "Comment #1 on /pricing",
      author,
    );
    expect(text(await store.read("outboard/q1", "outboard/threads/q1/1.json"))).toBe("{}\n");
    expect(await store.read("outboard/q1", "outboard/threads/main/1.json")).toBeNull();
    expect(text(await store.read("main", "outboard/threads/main/1.json"))).toBe('{"n":1}\n');
    const v1 = await store.version!("outboard/q1", "outboard/threads");
    expect(v1).not.toBe(v0);
    await store.commit("outboard/q1", [{ path: "site/other.html", content: enc.encode("x") }], "Elsewhere", bot);
    expect(await store.version!("outboard/q1", "outboard/threads")).toBe(v1);
    await store.commit("outboard/q1", [], "nothing", author);
    const log = await store.log("main", "outboard/q1");
    expect(log.map((e) => [e.subject, e.author])).toEqual([
      ["Comment #1 on /pricing", author],
      ["Elsewhere", bot],
    ]);
    expect(log[0]!.paths).toEqual(["outboard/threads/main/1.json", "outboard/threads/q1/1.json"]);
    expect(log[0]!.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(Number.isNaN(Date.parse(log[0]!.at))).toBe(false);
  });

  it("knows where a branch left its base, and what it changed since", async () => {
    const store = make();
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }, { path: "new.txt", content: enc.encode("new") }], "Q1 copy", author);
    await store.commit("outboard/q1", [{ path: "README.md", content: null }], "Drop the readme", author);
    await store.commit("main", [{ path: "main-only.txt", content: enc.encode("m") }], "On main", bot);
    const base = await store.mergeBase("main", "outboard/q1");
    expect(text(await store.read(base, "site/index.html"))).toBe("a\n");
    expect(await store.read(base, "new.txt")).toBeNull();
    expect(await store.read(base, "main-only.txt")).toBeNull();
    expect(await store.list(base, "site")).toEqual(["index.html"]);
    expect(await store.changes("main", "outboard/q1")).toEqual([
      { path: "README.md", status: "deleted" },
      { path: "new.txt", status: "added" },
      { path: "site/index.html", status: "modified" },
    ]);
    expect((await store.log("main", "outboard/q1")).map((e) => e.subject)).toEqual(["Q1 copy", "Drop the readme"]);
  });

  it("publishes a release into main, leaving nothing to publish", async () => {
    const store = make();
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1 copy", author);
    await store.commit("main", [{ path: "main-only.txt", content: enc.encode("m") }], "On main", bot);
    await store.merge("outboard/q1", "main", "Publish Q1", author);
    expect(text(await store.read("main", "site/index.html"))).toBe("b\n");
    expect(text(await store.read("main", "main-only.txt"))).toBe("m");
    expect(await store.changes("main", "outboard/q1")).toEqual([]);
    expect(await store.log("main", "outboard/q1")).toEqual([]);
    // Publishing again is a no-op.
    await store.merge("outboard/q1", "main", "Publish Q1 again", author);
    expect(text(await store.read("main", "site/index.html"))).toBe("b\n");
  });

  it("refuses a merge where both sides changed the same file, writing nothing", async () => {
    const store = make();
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }, { path: "q1.txt", content: enc.encode("q") }], "Q1", author);
    await store.commit("main", [{ path: "site/index.html", content: enc.encode("c\n") }], "Main", bot);
    await expect(store.merge("outboard/q1", "main", "Publish", author)).rejects.toBeInstanceOf(StoreConflictError);
    expect(text(await store.read("main", "site/index.html"))).toBe("c\n");
    expect(await store.read("main", "q1.txt")).toBeNull();
  });

  it("brings main into a release, after which only the release's own work differs", async () => {
    const store = make();
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "q1.txt", content: enc.encode("q") }], "Q1", author);
    await store.commit("main", [{ path: "site/index.html", content: enc.encode("c\n") }], "Main", bot);
    await store.merge("main", "outboard/q1", "Bring main into Q1", author);
    expect(text(await store.read("outboard/q1", "site/index.html"))).toBe("c\n");
    expect(text(await store.read("outboard/q1", "q1.txt"))).toBe("q");
    expect(await store.changes("main", "outboard/q1")).toEqual([{ path: "q1.txt", status: "added" }]);
    expect(text(await store.read("main", "site/index.html"))).toBe("c\n");
    expect(await store.read("main", "q1.txt")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// GitHub specifics.
// ---------------------------------------------------------------------------

describe("githubStore", () => {
  it("validates its options", () => {
    expect(() => githubStore({ owner: "a", repo: "b" })).toThrow(/exactly one/);
    expect(() => githubStore({ owner: "a", repo: "b", token: "t", app: { appId: 1, privateKey: "x", installationId: 2 } })).toThrow(/exactly one/);
  });

  it("finds the default branch once, and honours the deployment's branch", async () => {
    const { gh, store } = fakeStore(SEED);
    gh.defaultBranch = "trunk";
    expect(await store.currentBranch()).toBe("trunk");
    expect(await store.defaultBranch()).toBe("trunk");
    expect(gh.count("GET", /^\/repos\/acme\/site$/)).toBe(1);
    const pinned = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch, branch: "outboard/q1", defaultBranch: "main" });
    expect(await pinned.currentBranch()).toBe("outboard/q1");
    expect(await pinned.defaultBranch()).toBe("main");
    expect("switchTo" in store || "dirty" in store).toBe(false);
  });

  it("sends GitHub's headers and the token", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.read("main", "README.md");
    expect(gh.requests.every((r) => r.auth === "test-token")).toBe(true);
  });

  it("reads by commit sha, fetching each tree once and each blob once", async () => {
    const { gh, store } = fakeStore(SEED);
    const sha = gh.refs.get("main")!;
    expect(text(await store.read(sha, "site/index.html"))).toBe("a\n");
    expect(await store.list(sha, "outboard")).toEqual(["users.json"]);
    for (let i = 0; i < 3; i++) {
      expect(text(await store.read("main", "site/index.html"))).toBe("a\n");
      expect(await store.list("main", "outboard/threads/main")).toEqual(["1.json"]);
    }
    expect(gh.count("GET", /\/git\/trees\//)).toBe(1);
    expect(gh.count("GET", /\/git\/commits\//)).toBe(1);
    expect(gh.count("GET", /\/git\/blobs\//)).toBe(1);
    // Branch heads come from one listing, kept a moment.
    expect(gh.count("GET", /\/git\/matching-refs\/heads\?/)).toBe(1);
    expect(gh.count("GET", /\/git\/ref\/heads\//)).toBe(0);
    // Another writer's change shows once the moment passes.
    gh.externalCommit("main", { "site/index.html": "moved\n" });
    expect(text(await store.read("main", "site/index.html"))).toBe("a\n");
    vi.useFakeTimers({ now: Date.now() + 2_500, toFake: ["Date"] });
    try {
      expect(text(await store.read("main", "site/index.html"))).toBe("moved\n");
    } finally {
      vi.useRealTimers();
    }
    // The returned bytes are a copy: mutating them does not poison the cache.
    const b = (await store.read(sha, "site/index.html"))!;
    b[0] = 0;
    expect(text(await store.read(sha, "site/index.html"))).toBe("a\n");
  });

  it("sees its own writes at once, and writes from the branch's fresh head", async () => {
    const { gh, store } = fakeStore(SEED);
    expect(text(await store.read("main", "site/index.html"))).toBe("a\n");
    await store.commit("main", [{ path: "site/index.html", content: enc.encode("mine\n") }], "Mine", author);
    expect(text(await store.read("main", "site/index.html"))).toBe("mine\n");
    // Another writer moved the branch inside the moment: the next write
    // builds on their commit, never over it.
    gh.externalCommit("main", { "x.txt": "theirs\n" });
    await store.commit("main", [{ path: "y.txt", content: enc.encode("mine too\n") }], "Mine too", author);
    expect(gh.fileAt("main", "x.txt")).toBe("theirs\n");
    expect(gh.fileAt("main", "y.txt")).toBe("mine too\n");
    // A branch made here is listed and read at once.
    await store.createBranch("outboard/fresh", "main");
    expect(await store.branches("outboard/")).toContain("outboard/fresh");
    expect(text(await store.read("outboard/fresh", "y.txt"))).toBe("mine too\n");
  });

  it("writes text inside the tree and only binary files as blobs", async () => {
    const { gh, store } = fakeStore(SEED);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff]);
    await store.commit("main", [{ path: "outboard/threads/main/2.json", content: enc.encode('{"id":"main/2","é":"ü"}\n') }, { path: "outboard/threads/main/2.png", content: png }], "Comment #2", author);
    expect(gh.count("POST", /\/git\/blobs$/)).toBe(1);
    expect(gh.fileAt("main", "outboard/threads/main/2.json")).toBe('{"id":"main/2","é":"ü"}\n');
    expect([...(await store.read("main", "outboard/threads/main/2.png"))!]).toEqual([...png]);
  });

  it("never waits for good on a lookup another request started and abandoned", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const gh = new FakeGitHub();
      gh.seed("main", SEED);
      // The first listing of branch heads never answers: on a Worker, the
      // request that asked was cancelled, and its I/O with it.
      let hung = false;
      const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!hung && /matching-refs\/heads\?/.test(String(input))) {
          hung = true;
          return new Promise<Response>(() => {});
        }
        return gh.fetch(input, init);
      }) as typeof gh.fetch;
      const store = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch });
      void store.read("main", "site/index.html");
      const second = store.read("main", "site/index.html");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(text(await second)).toBe("a\n");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads many files in one GraphQL query, and binary ones alone", async () => {
    const { gh, store } = fakeStore({ ...SEED, "outboard/a.json": '{"a":1}\n', "outboard/b.md": "# b\n" });
    gh.externalCommit("main", { "outboard/logo.png": "\u0000png" });
    const paths = ["outboard/a.json", "outboard/b.md", "outboard/logo.png", "outboard/missing.json"];
    await store.prefetch!("main", paths);
    expect(gh.graphqlBlobReads).toBe(1);
    expect(text(await store.read("main", "outboard/a.json"))).toBe('{"a":1}\n');
    expect(text(await store.read("main", "outboard/b.md"))).toBe("# b\n");
    expect(gh.count("GET", /\/git\/blobs\//)).toBe(0);
    expect(await store.read("main", "outboard/logo.png")).not.toBeNull();
    expect(gh.count("GET", /\/git\/blobs\//)).toBe(1);
    // Read already: not asked for again.
    await store.prefetch!("main", paths);
    expect(gh.graphqlBlobReads).toBe(1);
  });

  it("compares two commits once, however often it's asked", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    await Promise.all([store.changes("main", "outboard/q1"), store.log("main", "outboard/q1"), store.mergeBase("main", "outboard/q1")]);
    await store.changes("main", "outboard/q1");
    expect(gh.count("GET", /\/compare\//)).toBe(1);
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("c\n") }], "Q1 again", author);
    expect((await store.changes("main", "outboard/q1")).map((f) => f.path)).toEqual(["site/index.html"]);
    expect(gh.count("GET", /\/compare\//)).toBe(2);
  });

  it("walks subtrees when the recursive tree comes back truncated", async () => {
    const { gh, store } = fakeStore(SEED);
    gh.truncate = true;
    expect(text(await store.read("main", "outboard/threads/main/1.json"))).toBe('{"n":1}\n');
    expect(await store.list("main", "outboard")).toEqual(["users.json"]);
    expect(await store.list("main", "outboard/threads/main")).toEqual(["1.json"]);
    expect(await store.read("main", "outboard/nope.json")).toBeNull();
    expect(await store.version!("main", "outboard/threads")).toMatch(/^[0-9a-f]{40}$/);
    expect(text(await store.read("main", "README.md"))).toBe("# test\n");
    expect(gh.count("GET", /\/git\/trees\/[0-9a-f]+$/)).toBeGreaterThan(0); // shallow walks
  });

  it("commits blob → tree → commit → ref, attributed to the person, keeping file modes", async () => {
    const { gh, store } = fakeStore(SEED);
    const before = gh.refs.get("main")!;
    await store.commit("main", [{ path: "outboard/threads/main/2.json", content: enc.encode("{}") }, { path: "site/index.html", content: null }, { path: "never/was.txt", content: null }], "Comment #2", author);
    const head = gh.refs.get("main")!;
    const c = gh.commits.get(head)!;
    expect(c.parents).toEqual([before]);
    expect(c.message).toBe("Comment #2");
    expect(c.author).toMatchObject(author);
    expect(c.committer).toMatchObject(author);
    expect(Date.parse(c.author.date)).toBeGreaterThan(0);
    expect(gh.fileAt("main", "outboard/threads/main/2.json")).toBe("{}");
    expect(gh.fileAt("main", "site/index.html")).toBeNull();
    expect(gh.count("PATCH", /\/git\/refs\/heads\/main$/)).toBe(1);
    // Binary content round-trips.
    await store.commit("main", [{ path: "a.png", content: new Uint8Array([0, 1, 2, 255]) }], "png", author);
    expect([...(await store.read("main", "a.png"))!]).toEqual([0, 1, 2, 255]);
    // Deleting only what is not there commits nothing.
    const now = gh.refs.get("main");
    await store.commit("main", [{ path: "never/was.txt", content: null }], "nothing", author);
    expect(gh.refs.get("main")).toBe(now);
    await expect(store.commit("main", [{ path: "/abs", content: null }], "x", author)).rejects.toThrow(/unsafe/);
  });

  it("builds again on the new head when the branch moves mid-write, keeping both", async () => {
    const { gh, store } = fakeStore(SEED);
    gh.beforeRefUpdate = (branch) => {
      gh.beforeRefUpdate = undefined;
      gh.externalCommit(branch, { "theirs.txt": "t" });
    };
    await store.commit("main", [{ path: "mine.txt", content: enc.encode("m") }], "mine", author);
    expect(gh.fileAt("main", "mine.txt")).toBe("m");
    expect(gh.fileAt("main", "theirs.txt")).toBe("t");
    // It keeps moving: a conflict after four tries, with nothing saved.
    const moving = (branch: string) => {
      gh.externalCommit(branch, { "theirs.txt": String(Math.random()) });
    };
    gh.beforeRefUpdate = moving;
    const err = await store.commit("main", [{ path: "again.txt", content: enc.encode("a") }], "again", author).catch((e: unknown) => e);
    gh.beforeRefUpdate = undefined;
    expect(err).toBeInstanceOf(StoreConflictError);
    expect((err as Error).message).toBe("main moved while Outboard was writing to it; nothing was saved. Try again.");
    expect(gh.fileAt("main", "again.txt")).toBeNull();
  });

  it("writes over a file only while it holds what the writer read", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.commit("main", [{ path: "page.json", content: enc.encode("one") }], "one", author);
    const read = (await store.read("main", "page.json"))!;
    // Another run changes it in between, from elsewhere.
    gh.externalCommit("main", { "page.json": "theirs" });
    const err = await store.commit("main", [{ path: "page.json", content: enc.encode("mine"), was: read }], "mine", author).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoreChangedError);
    expect((err as StoreChangedError).paths).toEqual(["page.json"]);
    expect(gh.fileAt("main", "page.json")).toBe("theirs");
    // Over what it holds now, it lands; `was: null` is a file that must not be there yet.
    await store.commit("main", [{ path: "page.json", content: enc.encode("mine"), was: enc.encode("theirs") }], "mine", author);
    expect(gh.fileAt("main", "page.json")).toBe("mine");
    await expect(store.commit("main", [{ path: "page.json", content: enc.encode("x"), was: null }], "x", author)).rejects.toBeInstanceOf(StoreChangedError);
    await store.commit("main", [{ path: "new.json", content: enc.encode("n"), was: null }], "n", author);
    expect(gh.fileAt("main", "new.json")).toBe("n");
  });

  it("lands the rest of a batch when one of its writers read a file that changed since", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.commit("main", [{ path: "page.json", content: enc.encode("one") }], "one", author);
    gh.externalCommit("main", { "page.json": "theirs" });
    // Queued behind one in flight, the two would land as one commit.
    const first = store.commit("main", [{ path: "a.txt", content: enc.encode("a") }], "a", author);
    const stale = store.commit("main", [{ path: "page.json", content: enc.encode("mine"), was: enc.encode("one") }], "stale", author).catch((e: unknown) => e);
    const fine = store.commit("main", [{ path: "b.txt", content: enc.encode("b") }], "b", author);
    await first;
    expect(await stale).toBeInstanceOf(StoreChangedError);
    await fine;
    expect(gh.fileAt("main", "b.txt")).toBe("b");
    expect(gh.fileAt("main", "page.json")).toBe("theirs");
  });

  it("says a protected branch is protected, and who can change that, with nothing saved", async () => {
    const { gh, store } = fakeStore(SEED);
    const before = gh.refs.get("main");
    // Classic branch protection, then a ruleset: both refuse the ref update with a 422.
    for (const rule of ["Protected branch update failed for refs/heads/main.", "Repository rule violations found\n\nChanges must be made through a pull request."]) {
      gh.protectedBranches.set("main", rule);
      const err = await store.commit("main", [{ path: "outboard/threads/main/9.json", content: enc.encode("{}") }], "Comment #9", author).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(StoreConflictError);
      expect((err as Error).message).toBe("GitHub protects main, and Outboard’s token isn’t allowed to change it, so nothing was saved. Someone who manages acme/site can let Outboard’s token bypass that rule in the repository’s branch settings.");
      expect(gh.refs.get("main")).toBe(before);
    }
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "q.txt", content: enc.encode("q") }], "q", author);
    await expect(store.merge("outboard/q1", "main", "Publish", author)).rejects.toThrow(/^GitHub protects main/);
  });

  it("serialises concurrent writes so none is lost", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    await Promise.all(Array.from({ length: 6 }, (_, i) => store.commit(i % 2 ? "main" : "outboard/q1", [{ path: `f/${i}.txt`, content: enc.encode(String(i)) }], `write ${i}`, author)));
    expect(await store.list("main", "f")).toEqual(["1.txt", "3.txt", "5.txt"]);
    expect(await store.list("outboard/q1", "f")).toEqual(["0.txt", "2.txt", "4.txt"]);
    // One person's waiting writes to a branch land together: one commit a branch.
    expect(gh.commits.size).toBe(3);
  });

  it("lists branches across pages and creates them from a head", async () => {
    const { gh, store } = fakeStore(SEED);
    for (let i = 0; i < 130; i++) gh.refs.set(`outboard/r${String(i).padStart(3, "0")}`, gh.refs.get("main")!);
    gh.refs.set("outboardical", gh.refs.get("main")!);
    const names = await store.branches("outboard/");
    expect(names.length).toBe(130);
    expect(names[0]).toBe("outboard/r000");
    // More branches than one listing holds: listed by prefix, page by page.
    expect(gh.count("GET", /matching-refs/)).toBe(3);
    expect(await store.branches("")).toContain("main");
    gh.externalCommit("main", { "x.txt": "x" });
    await store.createBranch("outboard/new", "main");
    expect(gh.refs.get("outboard/new")).toBe(gh.refs.get("main"));
    await expect(store.createBranch("outboard/new", "main")).rejects.toThrow(/Reference already exists/);
    await expect(store.createBranch("outboard/x", "nope")).rejects.toThrow(/no branch nope/);
  });

  it("maps errors: 404 reads are null, others carry GitHub's message", async () => {
    const { gh, store } = fakeStore(SEED);
    expect(await store.read("nope", "README.md")).toBeNull();
    expect(await store.list("nope", "site")).toEqual([]);
    expect(await store.version!("nope", "site")).toBeNull();
    expect(await store.branches("zzz/")).toEqual([]);
    gh.failNext = { status: 500, message: "Server Error: something broke" };
    const err = await store.read("main", "README.md").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GithubApiError);
    expect((err as GithubApiError).status).toBe(500);
    expect((err as Error).message).toMatch(/something broke/);
    const bad = githubStore({ owner: "acme", repo: "site", token: "wrong", fetch: gh.fetch });
    await expect(bad.read("main", "README.md")).rejects.toThrow(/Bad credentials/);
    await expect(store.mergeBase("main", "nope")).rejects.toThrow(/cannot compare/);
    await expect(store.merge("nope", "main", "x", author)).rejects.toThrow(/does not exist/);
  });

  it("reports a rename as a delete and an add, and reads each commit's paths", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "site/index.html", content: null }, { path: "site/home.html", content: enc.encode("a\n") }], "Rename home", author);
    expect(await store.changes("main", "outboard/q1")).toEqual([
      { path: "site/home.html", status: "added" },
      { path: "site/index.html", status: "deleted" },
    ]);
    const log = await store.log("main", "outboard/q1");
    expect(log[0]!.paths).toEqual(["site/home.html", "site/index.html"]);
    // Commit file lists are immutable: fetched once.
    await store.log("main", "outboard/q1");
    expect(gh.count("GET", /^\/repos\/acme\/site\/commits\//)).toBe(1);
  });

  it("merges through the merges endpoint with the person as co-author", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "q1.txt", content: enc.encode("q") }], "Q1", author);
    await store.merge("outboard/q1", "main", "Publish Q1", author);
    const c = gh.commits.get(gh.refs.get("main")!)!;
    expect(c.parents).toEqual([gh.commits.get(gh.refs.get("main")!)!.parents[0], gh.refs.get("outboard/q1")]);
    expect(c.message).toBe("Publish Q1\n\nCo-authored-by: Ana Ruiz <ana@example.com>");
  });

  it("opens, finds and merges a proposal, marking a draft ready first", async () => {
    const { gh, store } = fakeStore(SEED);
    expect(await store.proposals.find("outboard/q1")).toBeNull();
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "q1.txt", content: enc.encode("q") }], "Q1", author);
    const opened = await store.proposals.open("outboard/q1", "main", "Q1 launch", "What changes");
    expect(opened).toEqual({ number: 1, url: "https://github.com/acme/site/pull/1", state: "open", draft: true });
    expect(await store.proposals.find("outboard/q1")).toEqual(opened);
    await store.proposals.merge(1, "Publish Q1 launch");
    expect(gh.count("POST", /^\/graphql$/)).toBe(1);
    expect(gh.pulls[0]!.draft).toBe(false);
    expect(await store.proposals.find("outboard/q1")).toMatchObject({ number: 1, state: "merged" });
    expect(gh.fileAt("main", "q1.txt")).toBe("q");
    expect(gh.commits.get(gh.refs.get("main")!)!.message).toBe("Publish Q1 launch");
    // The most recent proposal wins.
    await store.createBranch("outboard/q2", "main");
    gh.pulls.push({ number: 2, head: "outboard/q1", base: "main", title: "again", body: "", draft: false, state: "open", merged_at: null, node_id: "PR_node2" });
    expect(await store.proposals.find("outboard/q1")).toMatchObject({ number: 2, state: "open", draft: false });
  });

  it("finds a branch's preview from the builds its host reported", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    // A host that reports no builds: no preview.
    expect(await store.preview("outboard/q1")).toBeNull();
    const first = gh.refs.get("outboard/q1")!;
    gh.deployments.push({ id: 1, sha: first, ref: "outboard/q1", statuses: [{ state: "in_progress" }] });
    const fresh = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch });
    expect(await fresh.preview("outboard/q1")).toEqual({ url: null, current: false, state: "building" });
    gh.deployments[0]!.statuses.push({ state: "success", environment_url: "https://q1-abc.example.app" });
    const later = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch });
    expect(await later.preview("outboard/q1")).toEqual({ url: "https://q1-abc.example.app", current: true, state: "ready" });
    // A new commit: its build is under way, so the preview is the last one that finished.
    await later.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    gh.deployments.push({ id: 2, sha: gh.refs.get("outboard/q1")!, ref: "outboard/q1", statuses: [{ state: "queued" }] });
    const after = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch });
    expect(await after.preview("outboard/q1")).toEqual({ url: "https://q1-abc.example.app", current: false, state: "building" });
    // It failed: still the last good one, and the state says so.
    gh.deployments[1]!.statuses.push({ state: "failure" });
    const failed = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch });
    expect(await failed.preview("outboard/q1")).toEqual({ url: "https://q1-abc.example.app", current: false, state: "failed" });
    // Asked again within ten seconds, the answer is kept.
    const calls = gh.count("GET", /deployments/);
    await failed.preview("outboard/q1");
    expect(gh.count("GET", /deployments/)).toBe(calls);
  });

  it("finds a preview by its address on a host that reports builds as check runs", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    const at = (fetch: typeof gh.fetch) => githubStore({ owner: "acme", repo: "site", token: "test-token", fetch, previewUrl: "https://{branch}-acme-site.acme.workers.dev" });
    expect(await at(gh.fetch).preview("outboard/q1")).toBeNull();
    const first = gh.refs.get("outboard/q1")!;
    const run = (status: string, conclusion: string | null) => ({ name: "Workers Builds: acme-site", status, conclusion, app: { slug: "cloudflare-workers-and-pages" } });
    // Someone else's checks aren't the host's builds.
    gh.checkRuns.set(first, [{ name: "lint", status: "in_progress", conclusion: null, app: { slug: "github-actions" } }, run("in_progress", null)]);
    expect(await at(gh.fetch).preview("outboard/q1")).toEqual({ url: null, current: false, state: "building" });
    gh.checkRuns.set(first, [run("completed", "success")]);
    expect(await at(gh.fetch).preview("outboard/q1")).toEqual({ url: "https://outboard-q1-acme-site.acme.workers.dev", current: true, state: "ready" });
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    gh.checkRuns.set(gh.refs.get("outboard/q1")!, [run("completed", "failure")]);
    expect(await at(gh.fetch).preview("outboard/q1")).toEqual({ url: "https://outboard-q1-acme-site.acme.workers.dev", current: false, state: "failed" });
    // A comment after it builds nothing: the failure still shows, never "building".
    gh.externalCommit("outboard/q1", { "outboard/threads/q1/1.json": "{}\n" }, "Comment #1");
    expect(await at(gh.fetch).preview("outboard/q1")).toEqual({ url: "https://outboard-q1-acme-site.acme.workers.dev", current: false, state: "failed" });
  });

  it("reads a failed build's error lines from Cloudflare when a token is set", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    const ACCOUNT = "0123456789abcdef0123456789abcdef";
    const BUILD = "11111111-2222-4333-8444-555555555555";
    const asked: { url: string; auth: string | null }[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("https://api.cloudflare.com/")) return gh.fetch(input, init);
      asked.push({ url, auth: new Headers(init?.headers).get("authorization") });
      return Response.json({ success: true, result: { lines: [[1, "Running build command: npm run build"], [2, "\u001b[31merror\u001b[39m: Expected \">\" but found \"<\""], [3, "  src/pages/index.astro:12:4"], [4, "Failed: build command exited with code: 1"]], truncated: false } });
    }) as typeof gh.fetch;
    const at = (cloudflareToken?: string) => githubStore({ owner: "acme", repo: "site", token: "test-token", fetch, previewUrl: "https://{branch}-acme-site.acme.workers.dev", ...(cloudflareToken ? { cloudflareToken } : {}) });
    const run = (conclusion: string, details_url?: string) => ({ name: "Workers Builds: acme-site", status: "completed", conclusion, app: { slug: "cloudflare-workers-and-pages" }, ...(details_url ? { details_url } : {}) });
    const details = `https://dash.cloudflare.com/${ACCOUNT}/workers/services/view/acme-site/production/builds/${BUILD}`;
    gh.checkRuns.set(gh.refs.get("outboard/q1")!, [run("success")]);
    // A build that worked has nothing to explain.
    expect(await at("cf-token").buildLog!("outboard/q1")).toBeNull();
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    gh.checkRuns.set(gh.refs.get("outboard/q1")!, [run("failure", details)]);
    // Without the token, nothing is asked of Cloudflare.
    expect(await at().buildLog!("outboard/q1")).toBeNull();
    expect(asked).toEqual([]);
    const withToken = at("cf-token");
    const log = await withToken.buildLog!("outboard/q1");
    expect(log).toBe('Running build command: npm run build\nerror: Expected ">" but found "<"\n  src/pages/index.astro:12:4\nFailed: build command exited with code: 1');
    expect(asked).toEqual([{ url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/builds/builds/${BUILD}/logs`, auth: "Bearer cf-token" }]);
    // A failed build's output is read once.
    await withToken.buildLog!("outboard/q1");
    expect(asked).toHaveLength(1);
    // A check that links anywhere else never gets the token.
    gh.checkRuns.set(gh.refs.get("outboard/q1")!, [run("failure", `https://evil.example/${ACCOUNT}/workers/services/view/acme-site/production/builds/${BUILD}`)]);
    expect(await at("cf-token").buildLog!("outboard/q1")).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("times a commit's build against the branch's last one", async () => {
    const { gh, store } = fakeStore(SEED);
    const at = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch, previewUrl: "https://{branch}-acme-site.acme.workers.dev" });
    const before = gh.refs.get("main")!;
    const run = (status: string, conclusion: string | null, started_at: string, completed_at?: string) => ({ name: "Workers Builds: acme-site", status, conclusion, app: { slug: "cloudflare-workers-and-pages" }, started_at, ...(completed_at ? { completed_at } : {}) });
    gh.checkRuns.set(before, [run("completed", "success", "2026-11-10T10:00:00Z", "2026-11-10T10:01:12Z")]);
    await store.commit("main", [{ path: "site/index.html", content: enc.encode("c\n") }], "Publish", author);
    const head = gh.refs.get("main")!;
    expect(await at.build!(head, "main")).toBeNull();
    gh.checkRuns.set(head, [run("in_progress", null, "2026-11-10T11:00:00Z")]);
    expect(await at.build!(head, "main")).toEqual({ state: "building", startedAt: "2026-11-10T11:00:00Z", typicalMs: 72_000 });
    gh.checkRuns.set(head, [run("completed", "failure", "2026-11-10T11:00:00Z", "2026-11-10T11:00:30Z")]);
    expect(await at.build!(head, "main")).toEqual({ state: "failed", startedAt: "2026-11-10T11:00:00Z" });
  });

  it("says a build failed when the preview serves an older commit and only Outboard's files came after", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    const address = "https://outboard-q1-acme-site.acme.workers.dev";
    const served = gh.refs.get("outboard/q1")!;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(address) ? Response.json({ branch: "outboard/q1", commit: served }) : gh.fetch(input, init))) as typeof gh.fetch;
    const at = () => githubStore({ owner: "acme", repo: "site", token: "test-token", fetch, previewUrl: "https://{branch}-acme-site.acme.workers.dev", previewIgnore: ["outboard"] });
    const run = (status: string, conclusion: string | null) => ({ name: "Workers Builds: acme-site", status, conclusion, app: { slug: "cloudflare-workers-and-pages" } });
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    gh.checkRuns.set(gh.refs.get("outboard/q1")!, [run("completed", "failure")]);
    gh.externalCommit("outboard/q1", { "outboard/threads/q1/1.json": "{}\n" }, "Resolve #1");
    expect(await at().preview("outboard/q1")).toEqual({ url: address, current: false, state: "failed" });
  });

  it("asks a preview found by address which commit it serves, when checks can't be read", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    const address = "https://outboard-q1-acme-site.acme.workers.dev";
    let served: string | null = null;
    const asked: string[] = [];
    // A fine-grained token: GitHub refuses its check-runs reads.
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(address)) {
        asked.push(url);
        return served ? Response.json({ branch: "outboard/q1", commit: served }) : new Response("Not found", { status: 404 });
      }
      if (/\/check-runs/.test(url)) return Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
      return gh.fetch(input, init);
    }) as typeof gh.fetch;
    const at = () => githubStore({ owner: "acme", repo: "site", token: "test-token", fetch, previewUrl: "https://{branch}-acme-site.acme.workers.dev", previewBuild: "/outboard/api/build", previewIgnore: ["outboard"] });
    // Nothing answers there yet, and the checks say nothing: no preview.
    expect(await at().preview("outboard/q1")).toBeNull();
    expect(asked).toEqual([`${address}/outboard/api/build`]);
    const first = gh.refs.get("outboard/q1")!;
    served = first;
    expect(await at().preview("outboard/q1")).toEqual({ url: address, current: true, state: "ready" });
    // A comment builds nothing (the host's watch paths skip Outboard's files):
    // the preview it serves is still current.
    gh.externalCommit("outboard/q1", { "outboard/threads/q1/1.json": "{}\n" }, "Comment #1");
    expect(await at().preview("outboard/q1")).toEqual({ url: address, current: true, state: "ready" });
    // A new commit: the preview still serves the one before.
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    expect(await at().preview("outboard/q1")).toEqual({ url: address, current: false, state: "building" });
    served = gh.refs.get("outboard/q1")!;
    expect(await at().preview("outboard/q1")).toEqual({ url: address, current: true, state: "ready" });
  });

  it("keeps a preview that renders on request current while only the corpus's words change", async () => {
    const { gh, store } = fakeStore(SEED);
    await store.createBranch("outboard/q1", "main");
    const address = "https://outboard-q1-acme-site.acme.workers.dev";
    const served = gh.refs.get("outboard/q1")!;
    let onRequest = true;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(address)) return Response.json({ branch: "outboard/q1", commit: served, ...(onRequest ? { onRequest: true } : {}) });
      if (/\/check-runs/.test(String(input))) return Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
      return gh.fetch(input, init);
    }) as typeof gh.fetch;
    const at = () => githubStore({ owner: "acme", repo: "site", token: "test-token", fetch, previewUrl: "https://{branch}-acme-site.acme.workers.dev", previewIgnore: ["outboard"], previewContent: () => "outboard/content" });
    gh.externalCommit("outboard/q1", { "outboard/content/pages/home/content.json": "{}\n", "outboard/threads/q1/1.json": "{}\n" }, "Retitle home");
    expect(await at().preview("outboard/q1")).toEqual({ url: address, current: true, state: "ready" });
    // A build that serves only what it was built with: the words wait for it.
    onRequest = false;
    expect((await at().preview("outboard/q1"))?.current).toBe(false);
    onRequest = true;
    // An asset is the build's file, and code is code: both wait for a build.
    gh.externalCommit("outboard/q1", { "outboard/content/assets/hero.json": "{}\n" }, "Hero");
    expect((await at().preview("outboard/q1"))?.current).toBe(false);
  });

  it("names a branch's preview the way the host can serve it", async () => {
    expect(await previewAlias("outboard/spring-launch")).toBe("outboard-spring-launch");
    expect(await previewAlias("Feature/Ünïcode__x")).toBe("feature-n-code-x");
    expect(await previewAlias("2026/launch")).toBe("b-2026-launch");
    const long = `outboard/${"a".repeat(60)}`;
    const alias = await previewAlias(long, 49);
    expect(alias).toMatch(/^outboard-a+-[0-9a-f]{4}$/);
    expect(alias.length).toBeLessThanOrEqual(49);
    expect(await previewAlias(long, 49)).toBe(alias);
    // The alias gets what the rest of its DNS label leaves.
    const address = await previewAddress("https://{branch}-acme-site.acme.workers.dev", long);
    expect(new URL(address).hostname.split(".")[0]!.length).toBe(63);
    expect(address.endsWith("-acme-site.acme.workers.dev")).toBe(true);
  });

  it("opens a plain proposal where drafts are unsupported, and maps a merge conflict", async () => {
    const { gh, store } = fakeStore(SEED);
    gh.draftsUnsupported = true;
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    await store.commit("main", [{ path: "site/index.html", content: enc.encode("c\n") }], "Main", author);
    const opened = await store.proposals.open("outboard/q1", "main", "Q1", "");
    expect(opened.draft).toBe(false);
    expect(gh.count("POST", /\/pulls$/)).toBe(2);
    const err = await store.proposals.merge(opened.number, "Publish").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoreConflictError);
    expect((err as Error).message).toMatch(/not mergeable/);
    expect(gh.fileAt("main", "site/index.html")).toBe("c\n");
    await expect(store.proposals.open("nope", "main", "x", "")).rejects.toThrow(/Validation Failed/);
  });
});

// ---------------------------------------------------------------------------
// GitHub App auth.
// ---------------------------------------------------------------------------

describe("conditional reads", () => {
  it("asks again with the last answer's ETag: unchanged is a 304 that answers the same, changed is read anew", async () => {
    const { gh, store } = fakeStore(SEED, { refTtlMs: 0 });
    const first = await store.head!("main");
    expect(gh.notModified).toBe(0);
    expect(await store.head!("main")).toBe(first);
    expect(gh.notModified).toBe(1);
    gh.seed("main", { ...SEED, "README.md": "# changed\n" }); // another writer moves main
    const after = await store.head!("main", { fresh: true });
    expect(after).not.toBe(first);
    expect(gh.notModified).toBe(1);
    // What was read survives the 304: the file reads as it is now.
    expect(text(await store.read("main", "README.md"))).toBe("# changed\n");
  });
});

describe("githubStore with a GitHub App", () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem" } });
  const publicKey = () => globalThis.crypto.subtle.importKey("spki", pemBody(pair.publicKey), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  function pemBody(pem: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(Buffer.from(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64"));
  }

  it("wraps a PKCS#1 key into the same PKCS#8 bytes the platform exports", async () => {
    const { createPrivateKey } = await import("node:crypto");
    const pkcs8 = createPrivateKey(pair.privateKey).export({ type: "pkcs8", format: "der" });
    expect(Buffer.from(pkcs1ToPkcs8(pemBody(pair.privateKey))).equals(pkcs8)).toBe(true);
  });

  it("signs an RS256 JWT the public key verifies, from PKCS#1 and PKCS#8 alike", async () => {
    const { createPrivateKey } = await import("node:crypto");
    const pkcs8Pem = createPrivateKey(pair.privateKey).export({ type: "pkcs8", format: "pem" }) as string;
    const pub = await publicKey();
    for (const pem of [pair.privateKey, pkcs8Pem]) {
      const now = Date.now();
      const jwt = await appJwt(42, await importRsaKey(pem), now);
      const [h, p, s] = jwt.split(".");
      expect(await globalThis.crypto.subtle.verify("RSASSA-PKCS1-v1_5", pub, Buffer.from(s!, "base64url"), enc.encode(`${h}.${p}`))).toBe(true);
      const claims = JSON.parse(Buffer.from(p!, "base64url").toString("utf8"));
      expect(claims.iss).toBe("42");
      expect(claims.iat).toBe(Math.floor(now / 1000) - 60);
      expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    }
    await expect(importRsaKey("not a key")).rejects.toThrow(/PEM/);
  });

  it("exchanges the JWT for an installation token and caches it until near expiry", async () => {
    const gh = new FakeGitHub();
    gh.seed("main", SEED);
    gh.appPublicKey = await publicKey();
    const store = githubStore({ owner: "acme", repo: "site", app: { appId: 12345, privateKey: pair.privateKey, installationId: 777 }, fetch: gh.fetch });
    await Promise.all([store.read("main", "README.md"), store.list("main", "site")]);
    expect(text(await store.read("main", "README.md"))).toBe("# test\n");
    expect(gh.tokensIssued).toBe(1);
    expect(gh.requests.filter((r) => !r.path.startsWith("/app/")).every((r) => r.auth === "ghs_1")).toBe(true);
    expect(gh.lastJwtClaims?.iss).toBe("12345");

    // A token inside its last five minutes is renewed.
    const soon = new FakeGitHub();
    soon.seed("main", SEED);
    soon.appPublicKey = gh.appPublicKey;
    soon.tokenTtlMs = 4 * 60_000;
    const renewing = githubStore({ owner: "acme", repo: "site", app: { appId: "12345", privateKey: pair.privateKey, installationId: "777" }, fetch: soon.fetch });
    await renewing.read("main", "README.md");
    await renewing.read("main", "README.md");
    // Every call finds the token inside its last five minutes and renews it.
    expect(soon.tokensIssued).toBeGreaterThan(1);
    expect(soon.tokensIssued).toBe(soon.requests.filter((r) => !r.path.startsWith("/app/")).length);
  });

  it("surfaces a rejected JWT", async () => {
    const gh = new FakeGitHub();
    gh.seed("main", SEED);
    const other = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
    gh.appPublicKey = await publicKey();
    const store = githubStore({ owner: "acme", repo: "site", app: { appId: 12345, privateKey: other.privateKey, installationId: 777 }, fetch: gh.fetch });
    await expect(store.read("main", "README.md")).rejects.toThrow(/JSON web token/);
  });
});

// ---------------------------------------------------------------------------
// git and memory specifics of the new methods.
// ---------------------------------------------------------------------------

describe("gitStore merges", () => {
  const repo = () => {
    const dir = tempRepo(SEED);
    repos.push(dir);
    return dir;
  };

  it("merges into the checked-out branch with a merge commit by the person, refusing a dirty tree", async () => {
    const dir = repo();
    const store = gitStore({ repoRoot: dir });
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "q1.txt", content: enc.encode("q") }], "Q1", author);
    writeFileSync(join(dir, "README.md"), "dirty\n");
    await expect(store.merge("outboard/q1", "main", "Publish", author)).rejects.toBeInstanceOf(DirtyTreeError);
    git(dir, "checkout", "--", "README.md");
    await store.merge("outboard/q1", "main", "Publish Q1", author);
    expect(git(dir, "log", "-1", "--format=%s|%an|%ae|%P", "main").trim()).toMatch(/^Publish Q1\|Ana Ruiz\|ana@example.com\|[0-9a-f]{40} [0-9a-f]{40}$/);
    expect(existsSync(join(dir, "q1.txt"))).toBe(true);
  });

  it("aborts a conflicted merge on the checked-out branch, leaving the tree clean", async () => {
    const dir = repo();
    const store = gitStore({ repoRoot: dir });
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "site/index.html", content: enc.encode("b\n") }], "Q1", author);
    await store.commit("main", [{ path: "site/index.html", content: enc.encode("c\n") }], "Main", author);
    await expect(store.merge("outboard/q1", "main", "Publish", author)).rejects.toBeInstanceOf(StoreConflictError);
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
    expect(existsSync(join(dir, ".git/MERGE_HEAD"))).toBe(false);
  });

  it("merges a branch that is not checked out by merge-tree, with two parents and the person", async () => {
    const dir = repo();
    const store = gitStore({ repoRoot: dir });
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "q1.txt", content: enc.encode("q") }], "Q1", author);
    await store.commit("main", [{ path: "m.txt", content: enc.encode("m") }], "Main", bot);
    await store.merge("main", "outboard/q1", "Bring main in", author);
    expect(git(dir, "log", "-1", "--format=%s|%an|%P", "outboard/q1").trim()).toMatch(/^Bring main in\|Ana Ruiz\|[0-9a-f]{40} [0-9a-f]{40}$/);
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
  });

  it("refuses a lost swap on a merge-tree merge", async () => {
    const dir = repo();
    const store = gitStore({
      repoRoot: dir,
      beforeUpdateRef: (branch) => {
        const tree = git(dir, "rev-parse", `${branch}^{tree}`).trim();
        const parent = git(dir, "rev-parse", branch).trim();
        git(dir, "update-ref", `refs/heads/${branch}`, git(dir, "commit-tree", tree, "-p", parent, "-m", "someone else").trim());
      },
    });
    await store.createBranch("outboard/q1", "main");
    await git(dir, "commit", "--quiet", "--allow-empty", "-m", "main moves");
    await expect(store.merge("main", "outboard/q1", "Bring main in", author)).rejects.toBeInstanceOf(StoreConflictError);
    expect(git(dir, "log", "-1", "--format=%s", "outboard/q1").trim()).toBe("someone else");
  });

  it("reads a sha as a revision, never as the checked-out working tree", async () => {
    const dir = repo();
    const store = gitStore({ repoRoot: dir });
    const sha = git(dir, "rev-parse", "main").trim();
    writeFileSync(join(dir, "site/index.html"), "working tree\n");
    expect(text(await store.read("main", "site/index.html"))).toBe("working tree\n");
    expect(text(await store.read(sha, "site/index.html"))).toBe("a\n");
    expect(await store.version!(sha, "site")).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("memoryStore log", () => {
  it("keeps every commit, and answers the log method", async () => {
    const store = memoryStore({ files: SEED });
    await store.createBranch("outboard/q1", "main");
    await store.commit("outboard/q1", [{ path: "q.txt", content: enc.encode("q") }], "Q1", author);
    expect(store.commits.length).toBe(1);
    expect(store.commits.at(-1)).toMatchObject({ branch: "outboard/q1", message: "Q1", author, paths: ["q.txt"] });
    expect(store.commits.map((c) => c.message)).toEqual(["Q1"]);
    expect((await store.log("main", "outboard/q1"))[0]).toMatchObject({ subject: "Q1", author, paths: ["q.txt"] });
    expect(await store.read("base:outboard/q1", "q.txt")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A deployment set up from its environment alone.
// ---------------------------------------------------------------------------

describe("a deployment set up from its environment", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("is the GitHub store when OUTBOARD_GITHUB_REPO names one, on the deployment's branch", async () => {
    expect(githubStoreFromEnv({})).toBeNull();
    expect(() => githubStoreFromEnv({ OUTBOARD_GITHUB_REPO: "not a repo" })).toThrow("owner/repo");
    expect(() => githubStoreFromEnv({ OUTBOARD_GITHUB_REPO: "acme/site" })).toThrow("OUTBOARD_GITHUB_TOKEN");
    const gh = new FakeGitHub();
    gh.seed("main", { "README.md": "# main\n" });
    gh.seed("sandbox", { "README.md": "# sandbox\n" });
    vi.stubGlobal("fetch", gh.fetch);
    const store = githubStoreFromEnv({ OUTBOARD_GITHUB_REPO: "acme/site", OUTBOARD_GITHUB_TOKEN: "test-token", OUTBOARD_DEFAULT_BRANCH: "sandbox", VERCEL_GIT_COMMIT_REF: "outboard/spring" })!;
    expect(await store.defaultBranch()).toBe("sandbox");
    expect(await store.currentBranch()).toBe("outboard/spring");
    expect(store.switchTo).toBeUndefined();
    // Its own name wins over the host's.
    expect(await githubStoreFromEnv({ OUTBOARD_GITHUB_REPO: "acme/site", OUTBOARD_GITHUB_TOKEN: "t", OUTBOARD_DEPLOY_BRANCH: "sandbox", VERCEL_GIT_COMMIT_REF: "x" })!.currentBranch()).toBe("sandbox");
  });

  it("serves Outboard from GitHub with no checkout: threads on the default branch, the corpus read through the store, background work handed to the host", async () => {
    const plain = new URL("../../../fixtures/corpus-plain/", import.meta.url);
    const corpus: Record<string, string> = {};
    const walk = (dir: string, rel: string) => {
      for (const name of readdirSync(dir)) {
        const abs = join(dir, name);
        if (statSync(abs).isDirectory()) walk(abs, `${rel}${name}/`);
        else corpus[`content/${rel}${name}`] = readFileSync(abs, "utf8");
      }
    };
    walk(plain.pathname, "");
    const gh = new FakeGitHub();
    gh.seed("sandbox", { ...corpus, "content/outboard/users.json": JSON.stringify(USERS), "content/outboard/outboard.json": JSON.stringify(CONFIG) });
    vi.stubGlobal("fetch", gh.fetch);
    vi.stubEnv("OUTBOARD_GITHUB_REPO", "acme/site");
    vi.stubEnv("OUTBOARD_GITHUB_TOKEN", "test-token");
    vi.stubEnv("OUTBOARD_DEFAULT_BRANCH", "sandbox");
    vi.stubEnv("OUTBOARD_SECRET", "test-secret-0123456789abcdef0123456789");
    // Built elsewhere: only repository paths reach the deployment.
    const kept: Promise<unknown>[] = [];
    const outboard = createOutboard({ root: "content/outboard", corpus: "content", dev: true, mailer: null, tagger: async () => ["copy"], capturer: { capture: async () => new Uint8Array() }, agentModel: null, siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
    const cobie = await signIn(outboard, "cobie@example.com");
    const session = await cobie.json("GET", "/outboard/api/session");
    expect(session.body).toMatchObject({ hosted: true, corpus: true, scope: "main" });

    const res = await outboard.handle(new Request("http://localhost:4400/outboard/api/threads", { method: "POST", headers: { "content-type": "application/json", cookie: cobie.cookie }, body: JSON.stringify({ page: { path: "/" }, anchor: null, meta: {}, body: "Hello from the deployment" }) }), { waitUntil: (p) => kept.push(p) });
    expect(res!.status).toBe(201);
    expect(kept).toHaveLength(1);
    await Promise.all(kept);
    const thread = JSON.parse(text(await (await githubStoreFromEnv(process.env))!.read("sandbox", "content/outboard/threads/main/1.json"))!);
    expect(thread.comments[0].body).toBe("Hello from the deployment");
    expect(thread.tags.map((t: { name: string }) => t.name)).toEqual(["copy"]);

    // The corpus, from the store: an entry opens in the editor.
    const entry = await cobie.json("GET", "/outboard/api/entries?id=customers/harbor");
    expect(entry.status).toBe(200);
    expect(entry.body.doc.fields.find((f: { path: string }) => f.path === "quote")).toBeTruthy();
    // Nothing Outboard answers is for a search engine.
    expect(entry.res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("starts, reviews and publishes a release without waiting on GitHub more than it must", async () => {
    const plain = new URL("../../../fixtures/corpus-plain/", import.meta.url);
    const corpus: Record<string, string> = {};
    const walk = (dir: string, rel: string) => {
      for (const name of readdirSync(dir)) {
        const abs = join(dir, name);
        if (statSync(abs).isDirectory()) walk(abs, `${rel}${name}/`);
        else corpus[`content/${rel}${name}`] = readFileSync(abs, "utf8");
      }
    };
    walk(plain.pathname, "");
    const gh = new FakeGitHub();
    gh.seed("sandbox", { ...corpus, "site/styles.css": "a {}\n", "content/outboard/users.json": JSON.stringify(USERS), "content/outboard/outboard.json": JSON.stringify(CONFIG) });
    vi.stubGlobal("fetch", gh.fetch);
    vi.stubEnv("OUTBOARD_GITHUB_REPO", "acme/site");
    vi.stubEnv("OUTBOARD_GITHUB_TOKEN", "test-token");
    vi.stubEnv("OUTBOARD_DEFAULT_BRANCH", "sandbox");
    vi.stubEnv("OUTBOARD_SECRET", "test-secret-0123456789abcdef0123456789");
    const outboard = createOutboard({ root: "content/outboard", corpus: "content", dev: true, mailer: null, tagger: null, capturer: { capture: async () => new Uint8Array() }, agentModel: null, siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
    const cobie = await signIn(outboard, "cobie@example.com");

    // Started: the branch and its record at once, the proposed change after.
    const kept: Promise<unknown>[] = [];
    const created = await outboard.handle(new Request("http://localhost:4400/outboard/api/releases", { method: "POST", headers: { "content-type": "application/json", cookie: cobie.cookie, origin: "http://localhost:4400" }, body: JSON.stringify({ name: "Spring" }) }), { waitUntil: (p) => kept.push(p) });
    expect(created!.status).toBe(201);
    expect(gh.pulls).toHaveLength(0);
    await Promise.all(kept);
    expect(gh.pulls).toMatchObject([{ head: "outboard/spring", base: "sandbox", draft: true }]);

    // A change to the site's code alone: its review reads no corpus to name it.
    gh.externalCommit("outboard/spring", { "site/styles.css": "a { color: red }\n" }, "Red links");
    // Another writer's commit (the agent's, on the queue) shows a moment later.
    vi.useFakeTimers({ now: Date.now() + 2_500, toFake: ["Date"] });
    const cookie = `${cobie.cookie}; outboard_release=spring`;
    const review = async () => {
      const before = gh.requests.length;
      const res = await outboard.handle(new Request("http://localhost:4400/outboard/api/releases/spring/changes", { headers: { cookie } }));
      return { body: await res!.json(), requests: gh.requests.slice(before) };
    };
    const first = await review();
    expect(first.body.code.map((c: { file: string }) => c.file)).toEqual(["site/styles.css"]);
    expect(first.body.content).toEqual([]);
    expect(first.body.release.pr).toMatch(/\/pull\/1$/);
    expect(first.body.check.errors).toBe(0);
    // Asked again: the comparison and the content check are kept.
    const again = await review();
    expect(again.body.code).toEqual(first.body.code);
    expect(again.requests.filter((r) => /\/compare\/|\/git\/blobs\/|\/graphql/.test(r.path))).toEqual([]);
    expect(again.requests.length).toBeLessThan(first.requests.length);

    // The live site moves on: the review says so, and brings it in.
    gh.externalCommit("sandbox", { "site/new-page.html": "<h1>New</h1>\n", "content/outboard/threads/main/9.json": "{}\n" }, "New page");
    vi.setSystemTime(Date.now() + 2_500);
    expect((await review()).body.live).toEqual({ files: 1 });
    const post = (path: string) => outboard.handle(new Request(`http://localhost:4400/outboard/api/releases/spring/${path}`, { method: "POST", headers: { "content-type": "application/json", cookie, origin: "http://localhost:4400" }, body: "{}" }));
    const brought = await post("update");
    expect(brought!.status).toBe(200);
    expect((await brought!.json()).files).toEqual(["site/new-page.html"]);
    expect(gh.fileAt("outboard/spring", "site/new-page.html")).toBe("<h1>New</h1>\n");
    expect(gh.fileAt("outboard/spring", "site/styles.css")).toBe("a { color: red }\n");
    expect((await review()).body.live).toEqual({ files: 0 });
    // Both change the same file: nothing moves, and the answer names it.
    gh.externalCommit("sandbox", { "site/styles.css": "a { color: blue }\n" }, "Blue links");
    vi.setSystemTime(Date.now() + 2_500);
    const head = gh.refs.get("outboard/spring");
    const clash = await post("update");
    expect(clash!.status).toBe(409);
    expect((await clash!.json()).error).toMatch(/both changed site\/styles\.css/);
    expect(gh.refs.get("outboard/spring")).toBe(head);
    gh.externalCommit("sandbox", { "site/styles.css": "a { color: red }\n" }, "Red links after all");
    vi.setSystemTime(Date.now() + 2_500);

    // Published through its proposed change.
    const published = await outboard.handle(new Request("http://localhost:4400/outboard/api/releases/spring/publish", { method: "POST", headers: { "content-type": "application/json", cookie, origin: "http://localhost:4400" }, body: "{}" }));
    expect(published!.status).toBe(200);
    expect(gh.pulls[0]).toMatchObject({ state: "closed", draft: false });
    expect(gh.fileAt("sandbox", "site/styles.css")).toBe("a { color: red }\n");
    // Then its build, as the host reports it, until the live site has it.
    const { commit } = (await published!.json()) as { commit: string };
    expect(commit).toBe(gh.refs.get("sandbox"));
    const live = async () => (await outboard.handle(new Request(`http://localhost:4400/outboard/api/published?commit=${commit}`, { headers: { cookie } })))!.json();
    expect(await live()).toEqual({ state: "waiting" });
    gh.deployments.push({ id: 77, sha: commit, ref: "sandbox", statuses: [{ state: "in_progress" }] });
    expect(await live()).toMatchObject({ state: "building" });
    gh.deployments.at(-1)!.statuses.push({ state: "success", environment_url: "https://site.example" });
    // Nowhere to ask what the live site serves: built is live.
    expect(await live()).toEqual({ state: "live" });
    vi.useRealTimers();
  });
});


describe("a publish's build", () => {
  it("calls a commit live when all since what the site serves is Outboard's own files", async () => {
    const gh = new FakeGitHub();
    gh.seed("sandbox", { "content/outboard/users.json": JSON.stringify(USERS), "content/outboard/outboard.json": JSON.stringify(CONFIG), "site/index.html": "<h1>Hi</h1>\n" });
    vi.stubGlobal("fetch", gh.fetch);
    vi.stubEnv("OUTBOARD_GITHUB_REPO", "acme/site");
    vi.stubEnv("OUTBOARD_GITHUB_TOKEN", "test-token");
    vi.stubEnv("OUTBOARD_DEFAULT_BRANCH", "sandbox");
    vi.stubEnv("OUTBOARD_SECRET", "test-secret-0123456789abcdef0123456789");
    try {
      gh.externalCommit("sandbox", { "site/index.html": "<h1>Hello</h1>\n" }, "Publish “General updates”");
      const built = gh.refs.get("sandbox")!;
      gh.externalCommit("sandbox", { "content/outboard/releases/main.json": "{}\n" }, "Record that “General updates” published");
      const record = gh.refs.get("sandbox")!;
      let serving = built;
      const siteFetch = (async (url: string | URL | Request) => (String(url).endsWith("/outboard/api/build") ? Response.json({ branch: "sandbox", commit: serving }) : new Response("", { status: 404 }))) as typeof fetch;
      const outboard = createOutboard({ root: "content/outboard", dev: true, mailer: null, tagger: null, capturer: { capture: async () => new Uint8Array() }, agentModel: null, siteUrl: "https://site.example", siteFetch });
      const cobie = await signIn(outboard, "cobie@example.com");
      const published = async (commit: string) => (await outboard.handle(new Request(`http://localhost:4400/outboard/api/published?commit=${commit}`, { headers: { cookie: cobie.cookie } })))!.json();
      // The record builds nothing; the site serves the merge before it: it's live.
      expect(await published(record)).toEqual({ state: "live" });
      // A change the site builds isn't, until a build of it serves.
      gh.externalCommit("sandbox", { "site/index.html": "<h1>Hey</h1>\n" }, "Edit");
      const edit = gh.refs.get("sandbox")!;
      expect(await published(edit)).toEqual({ state: "waiting" });
      serving = edit;
      expect(await published(edit)).toEqual({ state: "live" });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("a publish followed from a release's preview", () => {
  it("is live once this deployment serves it, though the host's checks can't be read", async () => {
    const gh = new FakeGitHub();
    gh.seed("sandbox", { "content/outboard/users.json": JSON.stringify(USERS), "content/outboard/outboard.json": JSON.stringify(CONFIG), "site/index.html": "<h1>Hi</h1>\n" });
    vi.stubGlobal("fetch", gh.fetch);
    vi.stubEnv("OUTBOARD_GITHUB_REPO", "acme/site");
    vi.stubEnv("OUTBOARD_GITHUB_TOKEN", "test-token");
    vi.stubEnv("OUTBOARD_DEFAULT_BRANCH", "sandbox");
    vi.stubEnv("OUTBOARD_SECRET", "test-secret-0123456789abcdef0123456789");
    vi.stubEnv("OUTBOARD_PREVIEW_URL", "https://{branch}-site.example.workers.dev");
    try {
      gh.externalCommit("sandbox", { "site/index.html": "<h1>Hello</h1>\n" }, "Publish “General updates”");
      const merged = gh.refs.get("sandbox")!;
      // Asking its own address reaches only its static files (a Worker's assets).
      const siteFetch = (async () => new Response("Not found", { status: 404 })) as typeof fetch;
      const outboard = createOutboard({ root: "content/outboard", dev: true, mailer: null, tagger: null, capturer: { capture: async () => new Uint8Array() }, agentModel: null, siteUrl: "https://site.example", siteFetch, deployCommit: merged });
      const cobie = await signIn(outboard, "cobie@example.com");
      const fromPreview = { cookie: cobie.cookie, "x-outboard-forwarded-origin": "https://outboard-general-site.example.workers.dev", "x-outboard-branch": "outboard/general" };
      const res = await outboard.handle(new Request(`https://site.example/outboard/api/published?commit=${merged}`, { headers: fromPreview }));
      expect(await res!.json()).toEqual({ state: "live" });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("the hosted store under load", () => {
  const posts = (gh: FakeGitHub) => gh.requests.filter((r) => r.method === "POST" && r.path.endsWith("/git/commits")).length;

  it("lands commits waiting for the same branch by the same person as one", async () => {
    const { gh, store } = fakeStore(SEED);
    const before = posts(gh);
    await Promise.all([
      store.commit("main", [{ path: "outboard/threads/main/2.json", content: enc.encode('{"n":2}\n') }], "Comment on #2", author),
      store.commit("main", [{ path: "outboard/threads/main/3.json", content: enc.encode('{"n":3}\n') }], "Comment on #3", author),
      store.commit("main", [{ path: "site/index.html", content: enc.encode("b\n") }], "Edit the home page\n\nWhy: asked in #3", bot),
      store.commit("main", [{ path: "outboard/threads/main/2.json", content: enc.encode('{"n":2,"r":1}\n') }], "Reply on #2", author),
    ]);
    // Ana's two, then Claude's own, then Ana's again: attribution never mixes.
    expect(posts(gh) - before).toBe(3);
    expect(text(await store.read("main", "outboard/threads/main/2.json"))).toBe('{"n":2,"r":1}\n');
    expect(text(await store.read("main", "outboard/threads/main/3.json"))).toBe('{"n":3}\n');
    const messages = [...gh.commits.values()].sort((a, b) => a.order - b.order).map((c) => c.message);
    expect(messages.slice(-3)).toEqual(["Comment on #2; Comment on #3", "Edit the home page\n\nWhy: asked in #3", "Reply on #2"]);
  });

  it("joins messages so every thread they name stays on the first line", () => {
    expect(joinMessages(["One #1"])).toBe("One #1");
    expect(joinMessages(["One #1", "Two #2\n\nbody", "One #1"])).toBe("One #1; Two #2\n\nbody");
  });

  it("says GitHub's rate limit as such, and waits out a short pause once", async () => {
    const gh = new FakeGitHub();
    gh.seed("main", SEED);
    let limit: { status: number; headers: Record<string, string> } | null = null;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (limit) {
        const answer = limit;
        limit = answer.headers["retry-after"] === "0" ? null : answer;
        return new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), { status: answer.status, headers: answer.headers });
      }
      return gh.fetch(input, init);
    }) as typeof globalThis.fetch;
    const store = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch, refTtlMs: 0 });
    expect(text(await store.read("main", "README.md"))).toBe("# test\n");

    limit = { status: 403, headers: { "retry-after": "0" } };
    await store.commit("main", [{ path: "site/index.html", content: enc.encode("c\n") }], "Edit", author);
    expect(text(await store.read("main", "site/index.html"))).toBe("c\n");

    limit = { status: 429, headers: { "retry-after": "120" } };
    const error = await store.commit("main", [{ path: "site/index.html", content: enc.encode("d\n") }], "Edit", author).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubRateLimitError);
    expect(error).toBeInstanceOf(GithubApiError);
    expect((error as GithubRateLimitError).retryAfter).toBe(120);
    expect((error as Error).message).toMatch(/slow down.*2 minutes/);
  });

  it("tells a rate limit from another refusal", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(rateLimitWait(403, h({}), "Resource not accessible by integration")).toBeNull();
    expect(rateLimitWait(403, h({}), "Protected branch update failed")).toBeNull();
    expect(rateLimitWait(429, h({ "retry-after": "30" }), "")).toBe(30);
    expect(rateLimitWait(403, h({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1100" }), "API rate limit exceeded", 1_000_000)).toBe(100);
    expect(rateLimitWait(403, h({}), "You have exceeded a secondary rate limit")).toBe(60);
  });
});

describe("what never changes, kept by the host", () => {
  const shelf = () => {
    const map = new Map<string, string>();
    return { map, get: async (key: string) => map.get(key) ?? null, put: async (key: string, value: string) => void map.set(key, value) };
  };

  it("spares a fresh instance the commit, the tree and a file read on its own", async () => {
    const objects = shelf();
    const { gh, store } = fakeStore(SEED, { objects });
    expect(text(await store.read("main", "README.md"))).toBe("# test\n");
    await new Promise((r) => setTimeout(r, 0));
    expect([...objects.map.keys()].map((k) => k.replace(/[0-9a-f]{40}$/, "<sha>")).sort()).toEqual(["acme/site/blob/<sha>", "acme/site/commit/<sha>", "acme/site/tree/<sha>"]);

    const before = gh.requests.length;
    const fresh = githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch, objects });
    expect(text(await fresh.read("main", "README.md"))).toBe("# test\n");
    expect(await fresh.list("main", "site")).toEqual(await store.list("main", "site"));
    expect(gh.requests.slice(before).map((r) => r.path).filter((p) => /\/git\/(commits|trees|blobs)\//.test(p))).toEqual([]);

    // Its own commit's tree is kept as it is made; the many read together aren't kept one by one.
    await fresh.commit("main", [{ path: "notes/a.md", content: enc.encode("a") }, { path: "notes/b.md", content: enc.encode("b") }], "Notes", author);
    await new Promise((r) => setTimeout(r, 0));
    expect([...objects.map.keys()].filter((k) => k.includes("/commit/"))).toHaveLength(2);
    const blobsKept = [...objects.map.keys()].filter((k) => k.includes("/blob/")).length;
    await githubStore({ owner: "acme", repo: "site", token: "test-token", fetch: gh.fetch, objects }).prefetch?.("main", ["notes/a.md", "notes/b.md"]);
    expect([...objects.map.keys()].filter((k) => k.includes("/blob/"))).toHaveLength(blobsKept);
  });

  it("asks GitHub when the host's cache fails or holds nonsense", async () => {
    const broken = { get: async () => Promise.reject(new Error("down")), put: async () => Promise.reject(new Error("down")) };
    expect(text(await fakeStore(SEED, { objects: broken }).store.read("main", "README.md"))).toBe("# test\n");
    const nonsense = { get: async () => "{not json", put: async () => undefined };
    expect(text(await fakeStore(SEED, { objects: nonsense }).store.read("main", "README.md"))).toBe("# test\n");
    const wrong = { get: async () => JSON.stringify({ tree: "x" }), put: async () => undefined };
    expect(text(await fakeStore(SEED, { objects: wrong }).store.read("main", "README.md"))).toBe("# test\n");
  });
});

describe("a cold start in few round trips", () => {
  it("shares one round trip between readers after the same object", async () => {
    const { gh, store } = fakeStore(SEED);
    const [a, b, c] = await Promise.all([store.read("main", "README.md"), store.read("main", "site/index.html"), store.read("main", "README.md")]);
    expect([text(a), text(b), text(c)]).toEqual(["# test\n", "a\n", "# test\n"]);
    expect(gh.count("GET", /\/git\/commits\//)).toBe(1);
    expect(gh.count("GET", /\/git\/trees\//)).toBe(1);
    expect(gh.count("GET", /\/git\/blobs\//)).toBe(2);
  });

  it("keeps the releases' listing where the branches are too many for one", async () => {
    const { gh, store } = fakeStore(SEED);
    const main = gh.refs.get("main")!;
    for (let i = 0; i < 120; i++) gh.refs.set(`topic/${String(i).padStart(3, "0")}`, main);
    for (const slug of ["q1", "q2", "q3"]) gh.refs.set(`outboard/${slug}`, main);

    expect(await store.branches("outboard/")).toEqual(["outboard/q1", "outboard/q2", "outboard/q3"]);
    // One listing answers the branch under it, a narrower prefix, and each head.
    expect(await store.branches("outboard/q2")).toEqual(["outboard/q2"]);
    expect(await Promise.all(["outboard/q1", "outboard/q2", "outboard/q3"].map((b) => store.head!(b)))).toEqual([main, main, main]);
    expect(await store.head!("main")).toBe(main);
    expect(gh.count("GET", /\/git\/matching-refs\/heads\/outboard\/\?/)).toBe(1);
    expect(gh.count("GET", /\/git\/ref\/heads\/outboard\//)).toBe(0);
    expect(gh.count("GET", /\/git\/ref\/heads\/main$/)).toBe(1);
    // The whole listing was tried once, and isn't again for a while.
    expect(gh.count("GET", /\/git\/matching-refs\/heads\?/)).toBe(1);

    // Once the moment passes, another writer's branch shows, and what was
    // asked after one at a time is asked after together.
    gh.refs.set("outboard/q4", main);
    vi.useFakeTimers({ now: Date.now() + 2_500, toFake: ["Date"] });
    try {
      const before = gh.requests.length;
      expect(await store.head!("main")).toBe(main);
      expect(await store.branches("outboard/")).toEqual(["outboard/q1", "outboard/q2", "outboard/q3", "outboard/q4"]);
      expect(gh.requests.slice(before).map((r) => r.path.replace(/^.*\/git\//, "")).sort()).toEqual(["matching-refs/heads/outboard/?per_page=100", "ref/heads/main"]);
      expect(gh.count("GET", /\/git\/matching-refs\/heads\?/)).toBe(1);
    } finally {
      vi.useRealTimers();
    }

    // Its own new branch shows at once.
    await store.createBranch("outboard/q5", "main");
    expect(await store.branches("outboard/")).toContain("outboard/q5");
    expect(await store.head!("outboard/q5")).toBe(main);
  });

  it("reads one file from each of several branches in one round trip", async () => {
    const { gh, store } = fakeStore(SEED);
    for (const slug of ["q1", "q2", "q3"]) {
      gh.refs.set(`outboard/${slug}`, gh.refs.get("main")!);
      if (slug !== "q3") gh.externalCommit(`outboard/${slug}`, { [`outboard/releases/${slug}.json`]: `{"slug":"${slug}"}\n` });
    }
    const files = ["q1", "q2", "q3"].map((slug) => ({ branch: `outboard/${slug}`, path: `outboard/releases/${slug}.json` }));
    await Promise.all([store.prefetchAcross!(files), store.prefetchAcross!(files)]);
    expect(gh.graphqlBlobReads).toBe(1);
    const before = gh.requests.length;
    expect(await Promise.all(files.map((f) => store.read(f.branch, f.path).then(text)))).toEqual(['{"slug":"q1"}\n', '{"slug":"q2"}\n', null]);
    // Nothing more asked: not a commit, a tree or a file.
    expect(gh.requests.length).toBe(before);
    // Asked again, it has nothing left to fetch; the branch's other files read as ever.
    await store.prefetchAcross!(files);
    expect(gh.graphqlBlobReads).toBe(1);
    expect(text(await store.read("outboard/q1", "README.md"))).toBe("# test\n");
    // A branch that moved is read afresh.
    gh.externalCommit("outboard/q1", { "outboard/releases/q1.json": '{"slug":"q1","name":"Q1"}\n' });
    vi.useFakeTimers({ now: Date.now() + 2_500, toFake: ["Date"] });
    try {
      expect(text(await store.read("outboard/q1", "outboard/releases/q1.json"))).toBe('{"slug":"q1","name":"Q1"}\n');
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers a session on a cold deployment in a dozen GitHub calls, not one per release", async () => {
    const gh = new FakeGitHub();
    gh.seed("sandbox", { "site/index.html": "a\n", "content/outboard/users.json": JSON.stringify(USERS), "content/outboard/outboard.json": JSON.stringify(CONFIG) });
    vi.stubGlobal("fetch", gh.fetch);
    vi.stubEnv("OUTBOARD_GITHUB_REPO", "acme/site");
    vi.stubEnv("OUTBOARD_GITHUB_TOKEN", "test-token");
    vi.stubEnv("OUTBOARD_DEFAULT_BRANCH", "sandbox");
    vi.stubEnv("OUTBOARD_DEPLOY_BRANCH", "sandbox");
    vi.stubEnv("OUTBOARD_SECRET", "test-secret-0123456789abcdef0123456789");
    const options = { root: "content/outboard", dev: true, mailer: null, tagger: null, capturer: { capture: async () => new Uint8Array() }, agentModel: null, siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch };
    const first = createOutboard(options);
    const cobie = await signIn(first, "cobie@example.com");
    const kept: Promise<unknown>[] = [];
    for (const name of ["One", "Two", "Three", "Four", "Five", "Six"]) {
      const made = await first.handle(new Request("http://localhost:4400/outboard/api/releases", { method: "POST", headers: { "content-type": "application/json", cookie: cobie.cookie, origin: "http://localhost:4400" }, body: JSON.stringify({ name }) }), { waitUntil: (p) => kept.push(p) });
      expect(made!.status).toBe(201);
    }
    await Promise.all(kept);
    await cobie.json("GET", "/outboard/api/session");
    // As many other branches as a busy repository has.
    for (let i = 0; i < 110; i++) gh.refs.set(`topic/${i}`, gh.refs.get("sandbox")!);

    // Another instance: nothing kept from before.
    const cold = createOutboard(options);
    const before = gh.requests.length;
    const res = await cold.handle(new Request("http://localhost:4400/outboard/api/session", { headers: { cookie: cobie.cookie } }));
    expect(res!.status).toBe(200);
    const session = (await res!.json()) as { releases: { slug: string }[] };
    expect(session.releases.map((r) => r.slug).sort()).toEqual(["five", "four", "one", "six", "three", "two"]);
    const asked = gh.requests.slice(before);
    expect(asked.length).toBeLessThanOrEqual(14);
    // The releases' records in one round trip, with no tree listed for any of them.
    expect(asked.filter((r) => r.path === "/graphql")).toHaveLength(1);
    expect(asked.filter((r) => /\/git\/trees\//.test(r.path)).length).toBeLessThanOrEqual(2);

    // Warm, a moment later: the heads, asked after together, and nothing else.
    vi.useFakeTimers({ now: Date.now() + 2_500, toFake: ["Date"] });
    try {
      const then = gh.requests.length;
      expect((await cold.handle(new Request("http://localhost:4400/outboard/api/session", { headers: { cookie: cobie.cookie } })))!.status).toBe(200);
      expect(gh.requests.length - then).toBeLessThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
