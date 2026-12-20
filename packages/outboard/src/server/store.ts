// The store (contracts §2): where Outboard's files live. Every read and
// write names a branch, so a local git backend and a hosted one
// behave alike. The local backend is plain git: it shells out, attributes
// commits to the person, and never does anything clever.

import type { CommitBuild, Preview } from "./types.js";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

export interface StoreChange {
  /** Repo-relative path. */
  path: string;
  /** Null deletes the file. */
  content: Uint8Array | null;
  /** The file as the writer read it (null: it wasn't there). Given, the
   *  commit is made only while the branch still holds exactly that, else
   *  StoreChangedError and nothing is written: a writer that read, thought
   *  and wrote can't put its copy over a change made meanwhile. */
  was?: Uint8Array | null;
}

export interface StoreAuthor {
  name: string;
  email: string;
}

/** A file a branch changed, against where it left its base (three-dot). */
export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted";
}

/** One commit on a branch that its base does not have. */
export interface StoreLogEntry {
  sha: string;
  subject: string;
  author: StoreAuthor;
  /** ISO time. */
  at: string;
  /** Repo-relative paths the commit touched. */
  paths: string[];
}

/** A proposed change (a pull request) — hosted stores only. */
export interface Proposal {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
}

export type { CommitBuild, Preview } from "./types.js";

export interface RepoStore {
  /** Local: HEAD; hosted: the deployment's branch. */
  currentBranch(): Promise<string>;
  /** The branch general feedback (scope `main`) lives on. */
  defaultBranch(): Promise<string>;
  read(branch: string, path: string): Promise<Uint8Array | null>;
  /** Hosted: fetch many files ahead of the `read`s that follow, in few
   *  round trips. Best effort: a file it misses is read alone. */
  prefetch?(branch: string, paths: string[]): Promise<void>;
  /** Hosted: one file from each of several branches, fetched ahead of the
   *  `read`s that follow in one round trip. Best effort, as `prefetch`. */
  prefetchAcross?(files: { branch: string; path: string }[]): Promise<void>;
  /** File names directly under `dir`. */
  list(branch: string, dir: string): Promise<string[]>;
  /** Every file under `dir` (`""` for the whole repository), repo-relative, sorted. */
  tree(branch: string, dir: string): Promise<string[]>;
  /** Every file under `dir` with its content's id (git's blob sha): two
   *  files with the same id hold the same bytes, on any branch, so a reader
   *  can keep what it parsed by id and read only what changed.
   *  Null when the store can't say cheaply (a checked-out working tree). */
  ids?(branch: string, dir: string): Promise<Map<string, string> | null>;
  commit(branch: string, changes: StoreChange[], message: string, author: StoreAuthor): Promise<void>;
  branches(prefix: string): Promise<string[]>;
  createBranch(name: string, from: string): Promise<void>;
  /** Local only: check out `branch`; refuses on a dirty tree. */
  switchTo?(branch: string): Promise<void>;
  /** Local only: tracked paths with uncommitted changes, outside the paths given. */
  dirty?(ignore?: string[]): Promise<string[]>;
  /** The branch's head commit (a cheap token that changes with every commit); null when there is no branch. */
  head?(branch: string, opts?: { fresh?: boolean }): Promise<string | null>;
  /** A cheap token that changes whenever anything under `dir` on `branch` does; null when the dir is absent. */
  version?(branch: string, dir: string): Promise<string | null>;
  /** Where `head` left `base`: a revision `read` and `list` accept in place of a branch. */
  mergeBase(base: string, head: string): Promise<string>;
  /** Files `head` changed since it left `base`, sorted by path. */
  changes(base: string, head: string): Promise<ChangedFile[]>;
  /** Commits on `head` that `base` lacks, oldest first. `paths: false`
   *  says the touched paths aren't needed, which spares a hosted store a
   *  request per commit (they may then be empty). */
  log(base: string, head: string, opts?: { paths?: boolean }): Promise<StoreLogEntry[]>;
  /** Bring `from` into `into` with a merge commit (a fast-forward is never
   *  used, so the publish is one commit). StoreConflictError, and nothing
   *  written, when both sides changed the same lines. */
  merge(from: string, into: string, message: string, author: StoreAuthor): Promise<void>;
  /** Where `branch` was published into `live`: the merge commit
   *  that brought it, and that merge's first parent — the live site just
   *  before. Null when no such merge is found. */
  findPublish?(branch: string, live: string): Promise<{ merge: string; before: string } | null>;
  /** Apply the change from revision `from` to revision `to` onto branch
   *  `onto` as one commit, three-way, so what `onto` has changed since
   *  `from` stays: `from` a publish's merge and `to` its first
   *  parent undoes that publish. Paths under `keep` stay as `onto` has
   *  them. `from` must be an ancestor of `onto`. StoreConflictError, and
   *  nothing written, when both changed the same lines. */
  apply?(onto: string, from: string, to: string, keep: string[], message: string, author: StoreAuthor): Promise<void>;
  /** Hosted only: the branch's preview build, when the site's host reports
   *  builds; null when it reports none. */
  preview?(branch: string): Promise<Preview | null>;
  /** Hosted only: how the site's host built one commit of `branch`, timed;
   *  null when it reports nothing of it. */
  build?(sha: string, branch: string): Promise<CommitBuild | null>;
  /** Hosted only: the error lines of `branch`'s failed build, when the
   *  host's API gives them to a token the site's owner added; else null. */
  buildLog?(branch: string): Promise<string | null>;
  /** Hosted only: the pull request that proposes `head` into `base`. */
  proposals?: {
    find(head: string): Promise<Proposal | null>;
    open(head: string, base: string, title: string, body: string): Promise<Proposal>;
    /** Merge it (what Publish does when there is one). StoreConflictError on a conflict. */
    merge(number: number, message: string): Promise<void>;
    /** Close it unmerged (what Delete Release does). */
    close?(number: number): Promise<void>;
  };
}

/** The branch moved under a write (compare-and-swap lost). */
export class StoreConflictError extends Error {
  readonly code: string = "conflict";
}

/** A file a commit was told it `was` holds something else now:
 *  someone changed it since the writer read it. Nothing was written. */
export class StoreChangedError extends StoreConflictError {
  override readonly code = "changed";
  constructor(readonly paths: string[]) {
    super(`${paths.join(", ")} changed since ${paths.length === 1 ? "it was" : "they were"} read; nothing was saved.`);
  }
}

/** The paths whose `was` no longer holds, given what each holds now. */
export async function changedSince(changes: StoreChange[], now: (path: string) => Promise<Uint8Array | null>, key: (bytes: Uint8Array) => Promise<Uint8Array> = async (b) => b): Promise<string[]> {
  const checked = changes.filter((c) => c.was !== undefined);
  const [held, read] = await Promise.all([Promise.all(checked.map((c) => now(c.path))), Promise.all(checked.map((c) => (c.was ? key(c.was) : null)))]);
  return checked.filter((c, i) => !sameBytes(read[i] ?? null, held[i] ?? null)).map((c) => c.path);
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The working tree has changes that a branch switch would disturb. */
export class DirtyTreeError extends Error {
  readonly code = "dirty";
  constructor(readonly paths: string[]) {
    super(`The working tree has uncommitted changes: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}. Commit or stash them, then try again.`);
  }
}

// ---------------------------------------------------------------------------
// Serialisation: one write at a time per repository.
// ---------------------------------------------------------------------------

// On a host that drops a cancelled request's I/O — a Cloudflare Worker — a
// promise another request started may never settle, and whoever waits on it
// waits for good. Work shared between requests is therefore joined
// for a bounded time; past it, a caller does the work itself.

/** `p`'s value, or undefined when it hasn't settled within `ms`. A rejection passes through. */
export async function waitAtMost<T>(p: Promise<T>, ms: number): Promise<{ value: T } | undefined> {
  let timer: Parameters<typeof clearTimeout>[0];
  try {
    return await Promise.race([
      p.then((value) => ({ value })),
      new Promise<undefined>((r) => {
        timer = setTimeout(r, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Join `flying` (work another caller started) for at most `ms`, else `start` it afresh.
 *  A joined read that fails is started afresh too: it may have failed only
 *  because the request that began it ended — a reload cancels a page's
 *  reads on a Worker — and that is no answer for this one. */
export async function joinOrStart<T>(flying: Promise<T> | undefined, start: () => Promise<T>, ms = JOIN_MS): Promise<T> {
  if (flying) {
    const joined = await waitAtMost(flying, ms).catch(() => undefined);
    if (joined) return joined.value;
  }
  return start();
}

/** How long a read joins another request's: GitHub answers in well under it. */
export const JOIN_MS = 10_000;
/** How long a write waits for the one before it to finish. */
const LOCK_WAIT_MS = 60_000;

const locks = new Map<string, Promise<unknown>>();

export function serialised<T>(key: string, fn: () => Promise<T>, wait = LOCK_WAIT_MS): Promise<T> {
  const held = locks.get(key);
  // A write whose request was cancelled never lets go: wait so long, then go.
  const prev = held ? waitAtMost(held, wait) : Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  locks.set(key, settled);
  void settled.then(() => {
    if (locks.get(key) === settled) locks.delete(key);
  });
  return next;
}

// ---------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------

interface GitResult {
  stdout: Buffer;
  stderr: string;
}

class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    readonly exitCode: number | null,
  ) {
    super(message);
  }
}

function runGit(cwd: string, args: string[], opts: { input?: Uint8Array | string; env?: NodeJS.ProcessEnv } = {}): Promise<GitResult> {
  return new Promise((resolvePromise, reject) => {
    const child = execFile(
      "git",
      ["-C", cwd, ...args],
      { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...opts.env } },
      (error, stdout, stderr) => {
        const err = stderr.toString("utf8");
        if (error) {
          const code = typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : null;
          reject(new GitError(`git ${args[0]} failed: ${err.trim() || error.message}`, err, code));
        } else resolvePromise({ stdout, stderr: err });
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
}

async function git(cwd: string, args: string[], opts?: { input?: Uint8Array | string; env?: NodeJS.ProcessEnv }): Promise<string> {
  return (await runGit(cwd, args, opts)).stdout.toString("utf8");
}

/** The repository holding `dir`, or null when there is none. */
export async function gitToplevel(dir: string): Promise<string | null> {
  try {
    return (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    return null;
  }
}

function authorEnv(author: StoreAuthor): NodeJS.ProcessEnv {
  return {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
}

/** A full commit sha: a revision, never a branch name. */
const COMMIT_SHA = /^[0-9a-f]{40}$/;

function safeRepoPath(path: string): string {
  const parts = path.split("/");
  if (path.startsWith("/") || parts.some((p) => p === ".." || p === "" || p === "." || p.toLowerCase() === ".git")) throw new Error(`unsafe path: ${path}`);
  return path;
}

export interface GitStoreOptions {
  /** The repository root (the git toplevel). */
  repoRoot: string;
  /** The branch scope `main` lives on. Default: the branch checked out when the
   *  store first asks, unless that is an `outboard/*` release branch — then
   *  origin/HEAD, `main`, or `master`. */
  defaultBranch?: string;
  /** Test seam: runs after a temp-index commit is built and before the ref moves. */
  beforeUpdateRef?: (branch: string) => Promise<void> | void;
}

export function gitStore(options: GitStoreOptions): RepoStore {
  const root = options.repoRoot;
  let home: string | undefined = options.defaultBranch;

  // Read from the file git keeps it in: this is asked on every read, and a process each time is slow.
  let gitDir: Promise<string> | undefined;
  const currentBranch = async (): Promise<string> => {
    try {
      const head = (await readFile(join(await (gitDir ??= git(root, ["rev-parse", "--absolute-git-dir"]).then((out) => out.trim())), "HEAD"), "utf8")).trim();
      if (head.startsWith("ref: refs/heads/")) return head.slice("ref: refs/heads/".length);
      if (/^[0-9a-f]{40,64}$/.test(head)) return "HEAD"; // detached
    } catch {
      gitDir = undefined;
    }
    try {
      return (await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).trim();
    } catch {
      return "HEAD"; // detached
    }
  };

  const branchExists = async (name: string): Promise<boolean> => {
    try {
      await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
      return true;
    } catch {
      return false;
    }
  };

  const defaultBranch = async (): Promise<string> => {
    if (home !== undefined) return home;
    const current = await currentBranch();
    if (current !== "HEAD" && !current.startsWith("outboard/")) {
      home = current;
      return home;
    }
    // A release branch is checked out (a restart mid-release): the default
    // branch is the candidate it grew from — origin's HEAD, main or master,
    // whichever shares the most recent history with it.
    const candidates: string[] = [];
    try {
      const ref = (await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).trim();
      const name = ref.replace(/^origin\//, "");
      if (name) candidates.push(name);
    } catch {
      /* no origin HEAD */
    }
    candidates.push("main", "master");
    let best: { name: string; base: string } | null = null;
    for (const name of [...new Set(candidates)]) {
      if (!(await branchExists(name))) continue;
      if (current === "HEAD") return (home = name);
      try {
        const base = (await git(root, ["merge-base", `refs/heads/${name}`, "HEAD"])).trim();
        // Later history wins: this merge base descends from the best so far.
        const later = best !== null && base !== best.base && (await git(root, ["merge-base", "--is-ancestor", best.base, base]).then(() => true, () => false));
        if (!best || later) best = { name, base };
      } catch {
        /* unrelated history */
      }
    }
    return best ? (home = best.name) : current;
  };

  // A revision is a branch name or a commit sha (what `mergeBase` returns);
  // a sha is never the checked-out branch.
  const rev = (branch: string): string => (COMMIT_SHA.test(branch) ? branch : `refs/heads/${branch}`);
  const isCheckedOut = async (branch: string): Promise<boolean> => !COMMIT_SHA.test(branch) && (await currentBranch()) === branch;

  const read = async (branch: string, path: string): Promise<Uint8Array | null> => {
    safeRepoPath(path);
    if (await isCheckedOut(branch)) {
      try {
        return new Uint8Array(await readFile(join(root, path)));
      } catch {
        return null;
      }
    }
    try {
      const { stdout } = await runGit(root, ["show", `${rev(branch)}:${path}`]);
      return new Uint8Array(stdout);
    } catch {
      return null;
    }
  };

  const list = async (branch: string, dir: string): Promise<string[]> => {
    safeRepoPath(dir);
    if (await isCheckedOut(branch)) {
      try {
        const entries = await readdir(join(root, dir), { withFileTypes: true });
        return entries.filter((e) => e.isFile()).map((e) => e.name).sort();
      } catch {
        return [];
      }
    }
    try {
      const out = await git(root, ["ls-tree", "-z", `${rev(branch)}:${dir}`]);
      return out
        .split("\0")
        .filter(Boolean)
        .map((line) => {
          const tab = line.indexOf("\t");
          const type = line.slice(0, tab).split(" ")[1];
          return { type, name: line.slice(tab + 1) };
        })
        .filter((e) => e.type === "blob")
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  };

  const tree = async (branch: string, dir: string): Promise<string[]> => {
    if (dir !== "") safeRepoPath(dir);
    const scope = dir === "" ? [] : ["--", dir];
    try {
      // Checked out: what is in the working tree, new files included, ignored ones not.
      const out = (await isCheckedOut(branch)) ? await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...scope]) : await git(root, ["ls-tree", "-r", "-z", "--name-only", rev(branch), ...scope]);
      const files = [...new Set(out.split("\0").filter(Boolean))];
      if (!(await isCheckedOut(branch))) return files.sort();
      const present: string[] = [];
      for (const f of files) if (await stat(join(root, f)).then((s) => s.isFile(), () => false)) present.push(f);
      return present.sort();
    } catch {
      return [];
    }
  };

  const version = async (branch: string, dir: string): Promise<string | null> => {
    safeRepoPath(dir);
    if (await isCheckedOut(branch)) {
      try {
        const entries = await readdir(join(root, dir), { withFileTypes: true });
        const hash = createHash("sha1");
        for (const e of entries.filter((x) => x.isFile()).sort((a, b) => a.name.localeCompare(b.name))) {
          const s = await stat(join(root, dir, e.name));
          hash.update(`${e.name}:${s.size}:${s.mtimeMs}\n`);
        }
        return `w${hash.digest("hex").slice(0, 20)}`;
      } catch {
        return null;
      }
    }
    try {
      return (await git(root, ["rev-parse", "--verify", "--quiet", `${rev(branch)}:${dir}`])).trim();
    } catch {
      return null;
    }
  };

  const ids = async (branch: string, dir: string): Promise<Map<string, string> | null> => {
    if (dir !== "") safeRepoPath(dir);
    if (await isCheckedOut(branch)) return null;
    try {
      const out = await git(root, ["ls-tree", "-r", "-z", rev(branch), ...(dir === "" ? [] : ["--", dir])]);
      const map = new Map<string, string>();
      for (const line of out.split("\0")) {
        const tab = line.indexOf("\t");
        if (tab < 0) continue;
        const [, type, sha] = line.slice(0, tab).split(" ");
        if (type === "blob" && sha) map.set(line.slice(tab + 1), sha);
      }
      return map;
    } catch {
      return null;
    }
  };

  const commitWorkingTree = async (changes: StoreChange[], message: string, author: StoreAuthor) => {
    const toAdd: string[] = [];
    for (const change of changes) {
      const abs = join(root, change.path);
      if (change.content === null) {
        await rm(abs, { force: true });
      } else {
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, change.content);
        toAdd.push(change.path);
      }
    }
    // New files must be known to git before `commit --only` can name them;
    // removed files must leave the index too, or `commit --only` refuses a
    // path that never was tracked.
    if (toAdd.length > 0) await git(root, ["add", "--", ...toAdd]);
    const removed = changes.filter((c) => c.content === null).map((c) => c.path);
    const tracked: string[] = [];
    for (const p of removed) {
      const known = (await git(root, ["ls-files", "--", p])).trim() !== "";
      if (known) tracked.push(p);
    }
    const committable = [...toAdd, ...tracked];
    if (committable.length === 0) return;
    await git(root, ["-c", "commit.gpgsign=false", "commit", "--quiet", "--no-verify", "--only", "-m", message, "--", ...committable], { env: authorEnv(author) });
  };

  const commitByIndex = async (branch: string, changes: StoreChange[], message: string, author: StoreAuthor) => {
    const ref = `refs/heads/${branch}`;
    const old = (await git(root, ["rev-parse", "--verify", ref])).trim();
    const tmp = mkdtempSync(join(tmpdir(), "outboard-index-"));
    const env = { GIT_INDEX_FILE: join(tmp, "index") };
    try {
      await git(root, ["read-tree", old], { env });
      for (const change of changes) {
        if (change.content === null) {
          await git(root, ["update-index", "--force-remove", "--", change.path], { env });
        } else {
          const sha = (await git(root, ["hash-object", "-w", "--stdin"], { input: change.content })).trim();
          await git(root, ["update-index", "--add", "--cacheinfo", `100644,${sha},${change.path}`], { env });
        }
      }
      const tree = (await git(root, ["write-tree"], { env })).trim();
      const commit = (await git(root, ["commit-tree", tree, "-p", old, "-m", message], { env: authorEnv(author) })).trim();
      await options.beforeUpdateRef?.(branch);
      try {
        await git(root, ["update-ref", "-m", `outboard: ${message}`, ref, commit, old]);
      } catch (error) {
        throw new StoreConflictError(`${branch} moved while Outboard was writing to it; nothing was saved. Try again.`, { cause: error });
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };

  const dirty = async (ignore: string[] = []): Promise<string[]> => {
    const out = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]);
    const paths: string[] = [];
    const entries = out.split("\0").filter(Boolean);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const code = entry.slice(0, 2);
      const path = entry.slice(3);
      if (code.startsWith("R") || code.startsWith("C")) i++; // the rename's source follows
      if (ignore.some((dir) => path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`))) continue;
      paths.push(path);
    }
    return paths;
  };

  const mergeBase = async (base: string, head: string): Promise<string> => (await git(root, ["merge-base", rev(base), rev(head)])).trim();

  const changes = async (base: string, head: string): Promise<ChangedFile[]> => {
    const out = await git(root, ["diff", "--name-status", "-z", "--no-renames", `${rev(base)}...${rev(head)}`]);
    const parts = out.split("\0");
    const files: ChangedFile[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const code = parts[i]!;
      const path = parts[i + 1]!;
      if (!code || !path) continue;
      files.push({ path, status: code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified" });
    }
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  };

  const log = async (base: string, head: string): Promise<StoreLogEntry[]> => {
    // Records start with RS; header fields split by US; with -z the header
    // ends in NUL and each touched path follows NUL-terminated.
    const out = await git(root, ["log", "--reverse", "-z", "--format=%x1e%H%x1f%s%x1f%an%x1f%ae%x1f%aI", "--name-only", `${rev(base)}..${rev(head)}`]);
    const entries: StoreLogEntry[] = [];
    for (const record of out.split("\x1e")) {
      if (!record) continue;
      const end = record.indexOf("\0");
      const header = end === -1 ? record : record.slice(0, end);
      const [sha = "", subject = "", name = "", email = "", at = ""] = header.split("\x1f");
      const paths = end === -1 ? [] : record.slice(end + 1).split("\0").map((p) => p.replace(/^\n/, "")).filter(Boolean);
      entries.push({ sha, subject, author: { name, email }, at: new Date(at).toISOString(), paths });
    }
    return entries;
  };

  const merge = async (from: string, into: string, message: string, author: StoreAuthor): Promise<void> => {
    await serialised(root, async () => {
      const conflict = (cause?: unknown) =>
        new StoreConflictError(`${from} and ${into} both changed the same lines; nothing was published. Bring ${into} into ${from}, settle the difference, then try again.`, cause === undefined ? undefined : { cause });
      if (await isCheckedOut(into)) {
        const paths = await dirty();
        if (paths.length > 0) throw new DirtyTreeError(paths);
        try {
          await git(root, ["-c", "commit.gpgsign=false", "merge", "--quiet", "--no-ff", "--no-edit", "--no-verify", "-m", message, `refs/heads/${from}`], { env: authorEnv(author) });
        } catch (error) {
          let merging = false;
          try {
            await git(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
            merging = true;
          } catch {
            /* not mid-merge */
          }
          if (!merging) throw error;
          await git(root, ["merge", "--abort"]).catch(() => undefined);
          throw conflict(error);
        }
        return;
      }
      const ref = `refs/heads/${into}`;
      const old = (await git(root, ["rev-parse", "--verify", ref])).trim();
      const theirs = (await git(root, ["rev-parse", "--verify", `refs/heads/${from}`])).trim();
      try {
        await git(root, ["merge-base", "--is-ancestor", theirs, old]);
        return; // already merged: nothing to publish
      } catch {
        /* not an ancestor: merge */
      }
      let tree: string;
      try {
        tree = (await git(root, ["merge-tree", "--write-tree", "--no-messages", old, theirs])).split("\n")[0]!.trim();
      } catch (error) {
        if (error instanceof GitError && error.exitCode === 1) throw conflict(error);
        throw error;
      }
      const commit = (await git(root, ["commit-tree", tree, "-p", old, "-p", theirs, "-m", message], { env: authorEnv(author) })).trim();
      await options.beforeUpdateRef?.(into);
      try {
        await git(root, ["update-ref", "-m", `outboard: ${message}`, ref, commit, old]);
      } catch (error) {
        throw new StoreConflictError(`${into} moved while Outboard was publishing to it; nothing was saved. Try again.`, { cause: error });
      }
    });
  };

  // The merge that published `branch` into `live`: among the merges
  // on `live`'s own line that `branch` doesn't hold, the one whose second
  // parent is the branch's tip — or, should the branch have moved on since,
  // the oldest whose second parent the branch holds.
  const findPublish = async (branch: string, live: string): Promise<{ merge: string; before: string } | null> => {
    const tip = (await git(root, ["rev-parse", "--verify", rev(branch)])).trim();
    const out = await git(root, ["log", "--first-parent", "--merges", "--format=%H %P", `${tip}..${rev(live)}`]);
    const merges = out
      .split("\n")
      .map((l) => l.trim().split(" "))
      .filter((p) => p.length >= 3)
      .reverse();
    const hit = merges.find((p) => p[2] === tip);
    if (hit) return { merge: hit[0]!, before: hit[1]! };
    for (const p of merges) {
      try {
        await git(root, ["merge-base", "--is-ancestor", p[2]!, tip]);
        return { merge: p[0]!, before: p[1]! };
      } catch {
        /* not this one */
      }
    }
    return null;
  };

  const apply = async (onto: string, from: string, to: string, keep: string[], message: string, author: StoreAuthor): Promise<void> => {
    await serialised(root, async () => {
      if (await isCheckedOut(onto)) throw new Error(`${onto} is checked out; Outboard applies an undo to a branch it isn't standing on.`);
      const ref = `refs/heads/${onto}`;
      const old = (await git(root, ["rev-parse", "--verify", ref])).trim();
      const f = (await git(root, ["rev-parse", "--verify", `${rev(from)}^{commit}`])).trim();
      const t = (await git(root, ["rev-parse", "--verify", `${rev(to)}^{commit}`])).trim();
      // Theirs: `to`, with the kept paths as `from` has them — so the
      // three-way sees no change to them, and `onto` keeps its own.
      const tmp = mkdtempSync(join(tmpdir(), "outboard-index-"));
      const env = { GIT_INDEX_FILE: join(tmp, "index") };
      let theirs: string;
      try {
        await git(root, ["read-tree", t], { env });
        for (const dir of keep) {
          const listed = await git(root, ["ls-files", "-z", "--", dir], { env });
          if (listed) await git(root, ["update-index", "--force-remove", "-z", "--stdin"], { env, input: listed });
          let kept = false;
          try {
            await git(root, ["rev-parse", "--verify", "--quiet", `${f}:${dir}`]);
            kept = true;
          } catch {
            /* `from` has none of it */
          }
          if (kept) await git(root, ["read-tree", `--prefix=${dir.replace(/\/+$/, "")}/`, `${f}:${dir}`], { env });
        }
        const tree = (await git(root, ["write-tree"], { env })).trim();
        theirs = (await git(root, ["commit-tree", tree, "-p", f, "-m", message], { env: authorEnv(author) })).trim();
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      let tree: string;
      try {
        tree = (await git(root, ["merge-tree", "--write-tree", "--no-messages", `--merge-base=${f}`, old, theirs])).split("\n")[0]!.trim();
      } catch (error) {
        if (error instanceof GitError && error.exitCode === 1) throw new StoreConflictError(`A later change edited the same lines, so the undo can’t be made on its own.`, { cause: error });
        throw error;
      }
      if (tree === (await git(root, ["rev-parse", `${old}^{tree}`])).trim()) return;
      const commit = (await git(root, ["commit-tree", tree, "-p", old, "-m", message], { env: authorEnv(author) })).trim();
      await options.beforeUpdateRef?.(onto);
      try {
        await git(root, ["update-ref", "-m", `outboard: ${message}`, ref, commit, old]);
      } catch (error) {
        throw new StoreConflictError(`${onto} moved while Outboard was writing to it; nothing was saved. Try again.`, { cause: error });
      }
    });
  };

  return {
    currentBranch,
    defaultBranch,
    read,
    list,
    tree,
    ids,
    version,
    async head(branch) {
      try {
        return (await git(root, ["rev-parse", "--verify", "--quiet", rev(branch)])).trim() || null;
      } catch {
        return null;
      }
    },
    dirty,
    mergeBase,
    changes,
    log,
    merge,
    findPublish,
    apply,
    async commit(branch, changes, message, author) {
      if (changes.length === 0) return;
      for (const c of changes) safeRepoPath(c.path);
      await serialised(root, async () => {
        const changed = await changedSince(changes, (path) => read(branch, path));
        if (changed.length > 0) throw new StoreChangedError(changed);
        if (await isCheckedOut(branch)) await commitWorkingTree(changes, message, author);
        else await commitByIndex(branch, changes, message, author);
      });
    },
    async branches(prefix) {
      const out = await git(root, ["for-each-ref", "--format=%(refname:short)", `refs/heads/${prefix}`]);
      return out
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.startsWith(prefix))
        .sort();
    },
    async createBranch(name, from) {
      await serialised(root, async () => {
        await git(root, ["branch", "--no-track", name, `refs/heads/${from}`]);
      });
    },
    async switchTo(branch) {
      await serialised(root, async () => {
        const paths = await dirty();
        if (paths.length > 0) throw new DirtyTreeError(paths);
        try {
          await git(root, ["checkout", "--quiet", branch]);
        } catch (error) {
          const stderr = error instanceof GitError ? error.stderr : String(error);
          const files = stderr
            .split("\n")
            .filter((l) => l.startsWith("\t"))
            .map((l) => l.trim());
          throw new DirtyTreeError(files.length > 0 ? files : [stderr.trim()]);
        }
      });
    },
  };
}

// ---------------------------------------------------------------------------
// memory: the same contract over a map, for tests and demos.
// ---------------------------------------------------------------------------

export interface MemoryCommit {
  branch: string;
  message: string;
  author: StoreAuthor;
  paths: string[];
  /** A fake commit id, unique per store. */
  sha: string;
  /** ISO time. */
  at: string;
}

export interface MemoryStore extends RepoStore {
  /** Every commit, oldest first. */
  readonly commits: MemoryCommit[];
  /** Seed a file without a commit record. */
  put(branch: string, path: string, content: string | Uint8Array): void;
}

/** Whether the store's working tree holds `branch`. Only a store that
 *  checks branches out (git, locally) has a working tree; a hosted store
 *  reads and writes every branch by ref. */
export async function workingTreeIs(store: RepoStore, branch: string): Promise<boolean> {
  return store.switchTo !== undefined && (await store.currentBranch()) === branch;
}

export function memoryStore(init: { branch?: string; files?: Record<string, string | Uint8Array> } = {}): MemoryStore {
  const main = init.branch ?? "main";
  const trees = new Map<string, Map<string, Uint8Array>>([[main, new Map()]]);
  const versions = new Map<string, number>([[main, 0]]);
  // Where each branch left the branch it was made from: the snapshot is its
  // merge base (readable as the revision `base:<name>`), `since` the first
  // commit of the branch's own (an index into `commits`).
  const origins = new Map<string, { from: string; snapshot: Map<string, Uint8Array>; since: number }>();
  let current = main;
  const commits: MemoryCommit[] = [];
  let clock = 0;
  const enc = new TextEncoder();
  const tree = (branch: string) => {
    const t = trees.get(branch);
    if (!t) throw new Error(`no branch ${branch}`);
    return t;
  };
  const revision = (rev: string): Map<string, Uint8Array> | undefined => (rev.startsWith("base:") ? origins.get(rev.slice(5))?.snapshot : trees.get(rev));
  const put = (branch: string, path: string, content: string | Uint8Array) => {
    tree(branch).set(path, typeof content === "string" ? enc.encode(content) : content);
    versions.set(branch, (versions.get(branch) ?? 0) + 1);
  };
  for (const [path, content] of Object.entries(init.files ?? {})) put(main, path, content);
  const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => {
    if (a === undefined || b === undefined) return a === b;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  // Each commit's tree and its branch's merge base then, so `changes` takes a sha as git does.
  const shots = new Map<string, { tree: Map<string, Uint8Array>; base: Map<string, Uint8Array> | undefined }>();
  const record = (branch: string, message: string, author: StoreAuthor, paths: string[]) => {
    clock++;
    const sha = createHash("sha1").update(`memory:${clock}:${branch}:${message}`).digest("hex");
    shots.set(sha, { tree: new Map(tree(branch)), base: origins.get(branch)?.snapshot });
    commits.push({ branch, message, author, paths, sha, at: new Date(Date.UTC(2026, 0, 1) + clock * 1000).toISOString() });
  };
  /** The branch whose origin snapshot is the merge base of a and b. */
  const baseOwner = (a: string, b: string): string => {
    if (origins.get(b)?.from === a) return b;
    if (origins.get(a)?.from === b) return a;
    const ob = origins.get(b)?.from;
    if (ob !== undefined && ob === origins.get(a)?.from) return b; // siblings: approximate with b's
    throw new Error(`no merge base known for ${a} and ${b}`);
  };
  const diff = (from: Map<string, Uint8Array>, to: Map<string, Uint8Array>): ChangedFile[] => {
    const out: ChangedFile[] = [];
    for (const path of new Set([...from.keys(), ...to.keys()])) {
      const a = from.get(path);
      const b = to.get(path);
      if (same(a, b)) continue;
      out.push({ path, status: a === undefined ? "added" : b === undefined ? "deleted" : "modified" });
    }
    return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  };

  const logFn = async (base: string, head: string): Promise<StoreLogEntry[]> => {
    tree(base);
    tree(head);
    if (base === head) return [];
    const since = origins.get(baseOwner(base, head))!.since;
    return commits
      .slice(since)
      .filter((c) => c.branch === head)
      .map((c) => ({ sha: c.sha, subject: c.message.split("\n")[0]!, author: c.author, at: c.at, paths: [...c.paths].sort() }));
  };
  return {
    log: logFn,
    commits,
    put,
    async currentBranch() {
      return current;
    },
    async defaultBranch() {
      return main;
    },
    async read(branch, path) {
      return revision(branch)?.get(path) ?? null;
    },
    async list(branch, dir) {
      const t = revision(branch);
      if (!t) return [];
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      return [...t.keys()]
        .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
        .map((p) => p.slice(prefix.length))
        .sort();
    },
    async tree(branch, dir) {
      const t = revision(branch);
      if (!t) return [];
      const prefix = dir === "" ? "" : dir.endsWith("/") ? dir : `${dir}/`;
      return [...t.keys()].filter((p) => p.startsWith(prefix)).sort();
    },
    async ids(branch, dir) {
      const t = revision(branch);
      const prefix = dir === "" ? "" : dir.endsWith("/") ? dir : `${dir}/`;
      const map = new Map<string, string>();
      for (const [p, bytes] of t ?? []) if (p.startsWith(prefix)) map.set(p, createHash("sha1").update(bytes).digest("hex"));
      return map;
    },
    async head(branch) {
      return trees.has(branch) ? `${branch}@${versions.get(branch) ?? 0}` : null;
    },
    async version(branch, dir) {
      const t = revision(branch);
      if (!t) return null;
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      const hash = createHash("sha1");
      let any = false;
      for (const [p, c] of [...t.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (!p.startsWith(prefix)) continue;
        any = true;
        hash.update(p).update("\0").update(c).update("\0");
      }
      return any ? hash.digest("hex").slice(0, 20) : null;
    },
    async commit(branch, changes, message, author) {
      if (changes.length === 0) return;
      const t = tree(branch);
      // Checked and written in one turn: no other commit can land between.
      const changed = changes.filter((c) => c.was !== undefined && !sameBytes(c.was ?? null, t.get(c.path) ?? null)).map((c) => c.path);
      if (changed.length > 0) throw new StoreChangedError(changed);
      for (const c of changes) {
        if (c.content === null) t.delete(c.path);
        else t.set(c.path, c.content);
      }
      versions.set(branch, (versions.get(branch) ?? 0) + 1);
      record(branch, message, author, changes.map((c) => c.path));
    },
    async branches(prefix) {
      return [...trees.keys()].filter((b) => b.startsWith(prefix)).sort();
    },
    async createBranch(name, from) {
      if (trees.has(name)) throw new Error(`branch ${name} exists`);
      const source = tree(from);
      trees.set(name, new Map(source));
      origins.set(name, { from, snapshot: new Map(source), since: commits.length });
    },
    async switchTo(branch) {
      tree(branch);
      current = branch;
    },
    async dirty() {
      return [];
    },
    async mergeBase(base, head) {
      tree(base);
      tree(head);
      if (base === head) return head;
      return `base:${baseOwner(base, head)}`;
    },
    async changes(base, head) {
      tree(base);
      if (base === head) return [];
      const shot = shots.get(head);
      if (shot) return diff(shot.base ?? tree(base), shot.tree);
      return diff(origins.get(baseOwner(base, head))!.snapshot, tree(head));
    },
    async merge(from, into, message, author) {
      const theirs = tree(from);
      const ours = tree(into);
      const owner = baseOwner(into, from);
      const origin = origins.get(owner)!;
      const base = origin.snapshot;
      const incoming = diff(base, theirs);
      if (incoming.length === 0) return; // nothing to bring
      const result = new Map(ours);
      const touched: string[] = [];
      for (const { path } of incoming) {
        const b = base.get(path);
        const t = theirs.get(path);
        const o = ours.get(path);
        if (same(o, t)) continue;
        if (!same(o, b)) throw new StoreConflictError(`${from} and ${into} both changed ${path}; nothing was published. Bring ${into} into ${from}, settle the difference, then try again.`);
        if (t === undefined) result.delete(path);
        else result.set(path, t);
        touched.push(path);
      }
      trees.set(into, result);
      versions.set(into, (versions.get(into) ?? 0) + 1);
      record(into, message, author, touched);
      // The merge moves the merge base: `from` is now part of `into`.
      if (owner === from) origins.set(from, { from: into, snapshot: new Map(theirs), since: commits.length });
      else origin.snapshot = new Map(theirs);
    },
  };
}
