// A fake GitHub for tests and local runs: refs, blobs, trees, commits,
// compare, merges, pulls, GraphQL, check runs and installation tokens,
// modelled closely enough to hold the store to the real API's semantics.

import { createHash } from "node:crypto";

const enc = new TextEncoder();
const dec = new TextDecoder();

interface FEntry {
  name: string;
  mode: string;
  type: "blob" | "tree";
  sha: string;
}
interface FPerson {
  name: string;
  email: string;
  date: string;
}
interface FCommit {
  tree: string;
  parents: string[];
  message: string;
  author: FPerson;
  committer: FPerson;
  order: number;
}
interface FPull {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
  state: "open" | "closed";
  merged_at: string | null;
  node_id: string;
}
type Flat = Map<string, { mode: string; sha: string }>;

const sha1 = (s: string | Uint8Array) => createHash("sha1").update(s).digest("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

export class FakeGitHub {
  readonly blobs = new Map<string, Uint8Array>();
  /** GraphQL queries that read blobs many at once. */
  graphqlBlobReads = 0;
  readonly trees = new Map<string, FEntry[]>();
  readonly commits = new Map<string, FCommit>();
  readonly refs = new Map<string, string>();
  readonly pulls: FPull[] = [];
  /** Builds the site's host reported, newest last; each status list oldest first. */
  readonly deployments: { id: number; sha: string; ref: string; statuses: { state: string; environment_url?: string }[] }[] = [];
  readonly checkRuns = new Map<string, { name: string; status: string; conclusion: string | null; app: { slug: string }; started_at?: string; completed_at?: string; details_url?: string }[]>();
  readonly requests: { method: string; path: string; auth: string }[] = [];
  defaultBranch = "main";
  truncate = false;
  draftsUnsupported = false;
  failNext: { status: number; message: string } | null = null;
  /** Branches GitHub refuses to move, with the message its rule answers. */
  readonly protectedBranches = new Map<string, string>();
  beforeRefUpdate?: (branch: string) => void;
  readonly tokens = new Set<string>(["test-token"]);
  // GitHub App
  appPublicKey?: CryptoKey;
  appId = "12345";
  installationId = "777";
  tokenTtlMs = 60 * 60_000;
  tokensIssued = 0;
  lastJwtClaims?: { iat: number; exp: number; iss: string };
  private order = 0;

  constructor(
    readonly owner = "acme",
    readonly repo = "site",
  ) {}

  // -- objects ---------------------------------------------------------------
  putBlob(bytes: Uint8Array): string {
    const sha = sha1(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), Buffer.from(bytes)]));
    this.blobs.set(sha, bytes);
    return sha;
  }
  putTree(entries: FEntry[]): string {
    const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : 1));
    const sha = sha1(`tree ${JSON.stringify(sorted)}`);
    this.trees.set(sha, sorted);
    return sha;
  }
  buildTree(flat: Flat): string {
    const here: FEntry[] = [];
    const dirs = new Map<string, Flat>();
    for (const [path, e] of flat) {
      const slash = path.indexOf("/");
      if (slash === -1) here.push({ name: path, mode: e.mode, type: "blob", sha: e.sha });
      else {
        const dir = path.slice(0, slash);
        if (!dirs.has(dir)) dirs.set(dir, new Map());
        dirs.get(dir)!.set(path.slice(slash + 1), e);
      }
    }
    for (const [dir, sub] of dirs) here.push({ name: dir, mode: "040000", type: "tree", sha: this.buildTree(sub) });
    return this.putTree(here);
  }
  flatten(treeSha: string, prefix = "", out: Flat = new Map()): Flat {
    for (const e of this.trees.get(treeSha) ?? []) {
      if (e.type === "tree") this.flatten(e.sha, `${prefix}${e.name}/`, out);
      else out.set(`${prefix}${e.name}`, { mode: e.mode, sha: e.sha });
    }
    return out;
  }
  isFolder(treeSha: string, path: string): boolean {
    return [...this.flatten(treeSha).keys()].some((p) => p.startsWith(`${path}/`));
  }
  putCommit(c: Omit<FCommit, "order">): string {
    const order = ++this.order;
    const sha = sha1(`commit ${JSON.stringify(c)} ${order}`);
    this.commits.set(sha, { ...c, order });
    return sha;
  }
  seed(branch: string, files: Record<string, string>): string {
    const flat: Flat = new Map(Object.entries(files).map(([p, c]) => [p, { mode: "100644", sha: this.putBlob(enc.encode(c)) }]));
    const who = { name: "Seed", email: "seed@example.com", date: "2026-01-01T00:00:00Z" };
    const sha = this.putCommit({ tree: this.buildTree(flat), parents: [], message: "init", author: who, committer: who });
    this.refs.set(branch, sha);
    return sha;
  }
  /** Another writer commits straight to a branch. */
  externalCommit(branch: string, files: Record<string, string | null>, message = "someone else"): string {
    const head = this.refs.get(branch)!;
    const flat = this.flatten(this.commits.get(head)!.tree);
    for (const [p, c] of Object.entries(files)) {
      if (c === null) flat.delete(p);
      else flat.set(p, { mode: "100644", sha: this.putBlob(enc.encode(c)) });
    }
    const who = { name: "Other", email: "other@example.com", date: new Date().toISOString() };
    const sha = this.putCommit({ tree: this.buildTree(flat), parents: [head], message, author: who, committer: who });
    this.refs.set(branch, sha);
    return sha;
  }
  fileAt(branch: string, path: string): string | null {
    const e = this.flatten(this.commits.get(this.refs.get(branch)!)!.tree).get(path);
    return e ? dec.decode(this.blobs.get(e.sha)!) : null;
  }
  ancestors(sha: string): Set<string> {
    const seen = new Set<string>();
    const queue = [sha];
    while (queue.length) {
      const s = queue.pop()!;
      if (seen.has(s)) continue;
      seen.add(s);
      queue.push(...this.commits.get(s)!.parents);
    }
    return seen;
  }
  mergeBase(a: string, b: string): string | null {
    const theirs = this.ancestors(b);
    let best: string | null = null;
    for (const s of this.ancestors(a)) if (theirs.has(s) && (best === null || this.commits.get(s)!.order > this.commits.get(best)!.order)) best = s;
    return best;
  }
  resolve(rev: string): string | null {
    if (/^[0-9a-f]{40}$/.test(rev) && this.commits.has(rev)) return rev;
    return this.refs.get(rev) ?? null;
  }
  diff(fromTree: string | null, toTree: string) {
    const a = fromTree ? this.flatten(fromTree) : new Map();
    const b = this.flatten(toTree);
    const removed = [...a.keys()].filter((p) => !b.has(p));
    const added = [...b.keys()].filter((p) => !a.has(p));
    const files: { filename: string; status: string; previous_filename?: string }[] = [];
    for (const p of [...a.keys()].filter((p) => b.has(p) && b.get(p)!.sha !== a.get(p)!.sha)) files.push({ filename: p, status: "modified" });
    // Exact renames, as GitHub reports them.
    for (const p of added) {
      const from = removed.find((r) => a.get(r)!.sha === b.get(p)!.sha);
      if (from) {
        removed.splice(removed.indexOf(from), 1);
        files.push({ filename: p, status: "renamed", previous_filename: from });
      } else files.push({ filename: p, status: "added" });
    }
    for (const p of removed) files.push({ filename: p, status: "removed" });
    return files.sort((x, y) => (x.filename < y.filename ? -1 : 1));
  }
  /** File-level three-way merge; null on a conflict. */
  threeWay(base: string, ours: string, theirs: string): string | null {
    const b = this.flatten(this.commits.get(base)!.tree);
    const o = this.flatten(this.commits.get(ours)!.tree);
    const t = this.flatten(this.commits.get(theirs)!.tree);
    const out: Flat = new Map();
    for (const p of new Set([...b.keys(), ...o.keys(), ...t.keys()])) {
      const [bs, os, ts] = [b.get(p)?.sha, o.get(p)?.sha, t.get(p)?.sha];
      let pick: string | undefined;
      if (os === ts) pick = os;
      else if (os === bs) pick = ts;
      else if (ts === bs) pick = os;
      else return null;
      if (pick !== undefined) out.set(p, { mode: (o.get(p) ?? t.get(p))!.mode, sha: pick });
    }
    return this.buildTree(out);
  }
  mergeInto(base: string, head: string, message: string): { sha: string } | "noop" | "conflict" {
    const into = this.refs.get(base)!;
    const from = this.resolve(head)!;
    if (this.ancestors(into).has(from)) return "noop";
    const tree = this.threeWay(this.mergeBase(into, from)!, into, from);
    if (tree === null) return "conflict";
    const who = { name: "outboard-bot[bot]", email: "bot@users.noreply.github.com", date: new Date().toISOString() };
    const sha = this.putCommit({ tree, parents: [into, from], message, author: who, committer: who });
    this.refs.set(base, sha);
    return { sha };
  }
  commitJson(sha: string) {
    const c = this.commits.get(sha)!;
    return { sha, tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })), message: c.message, author: c.author, committer: c.committer };
  }
  pullJson(p: FPull) {
    return { number: p.number, html_url: `https://github.com/${this.owner}/${this.repo}/pull/${p.number}`, state: p.state, draft: p.draft, merged_at: p.merged_at, node_id: p.node_id, head: { ref: p.head }, base: { ref: p.base } };
  }
  count(method: string, pattern: RegExp): number {
    return this.requests.filter((r) => r.method === method && pattern.test(r.path)).length;
  }

  // -- HTTP ------------------------------------------------------------------
  /** GETs answered 304 because the caller's ETag still matched. */
  notModified = 0;
  /** Every GET's answer carries an ETag of its body, and a matching If-None-Match is a 304, as GitHub does. */
  readonly fetch = (async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const res = await this.handle(input, init);
    if ((init.method ?? "GET").toUpperCase() !== "GET" || res.status !== 200) return res;
    const text = await res.text();
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    const etag = `W/"${(h >>> 0).toString(16)}-${text.length}"`;
    const headers = new Headers(res.headers);
    headers.set("ETag", etag);
    if (new Headers(init.headers).get("if-none-match") === etag) {
      this.notModified++;
      return new Response(null, { status: 304, headers });
    }
    return new Response(text, { status: 200, headers });
  }) as typeof fetch;

  private readonly handle = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const auth = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    this.requests.push({ method, path: url.pathname + url.search, auth });
    const json = (status: number, body?: unknown, extra: Record<string, string> = {}) =>
      new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...extra } });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (headers.get("accept") !== "application/vnd.github+json" || headers.get("x-github-api-version") !== "2022-11-28") return json(400, { message: "missing headers" });

    if (method === "POST" && url.pathname === `/app/installations/${this.installationId}/access_tokens`) {
      if (!(await this.verifyJwt(auth))) return json(401, { message: "A JSON web token could not be decoded" });
      const token = `ghs_${++this.tokensIssued}`;
      this.tokens.add(token);
      return json(201, { token, expires_at: new Date(Date.now() + this.tokenTtlMs).toISOString() });
    }
    if (!this.tokens.has(auth)) return json(401, { message: "Bad credentials" });
    if (this.failNext) {
      const f = this.failNext;
      this.failNext = null;
      return json(f.status, { message: f.message });
    }
    if (method === "POST" && url.pathname === "/graphql") {
      // Blobs read many at once: `bN: object(oid: "…") { ... on Blob { text isBinary isTruncated } }`.
      if (/\.\.\. on Blob/.test(body.query)) {
        this.graphqlBlobReads++;
        const repository: Record<string, unknown> = {};
        // A file by where it is: `fN: object(expression: "<commit>:<path>") { ... on Blob { oid … } }`.
        for (const [, alias, commit, path] of String(body.query).matchAll(/(f\d+): object\(expression: "([0-9a-f]{40}):([^"]*)"\)/g)) {
          const c = this.commits.get(commit!);
          const entry = c ? this.flatten(c.tree).get(path!) : undefined;
          const bytes = entry ? this.blobs.get(entry.sha) : undefined;
          if (!entry || !bytes) repository[alias!] = c && this.isFolder(c.tree, path!) ? {} : null;
          else {
            const binary = bytes.includes(0);
            repository[alias!] = { oid: entry.sha, text: binary ? null : dec.decode(bytes), isBinary: binary, isTruncated: false };
          }
        }
        for (const [, alias, sha] of String(body.query).matchAll(/(b\d+): object\(oid: "([0-9a-f]{40})"\)/g)) {
          const bytes = this.blobs.get(sha!);
          if (!bytes) repository[alias!] = null;
          else {
            const binary = bytes.includes(0);
            repository[alias!] = { text: binary ? null : dec.decode(bytes), isBinary: binary, isTruncated: false };
          }
        }
        return json(200, { data: { repository } });
      }
      const pull = this.pulls.find((p) => p.node_id === body.variables?.id);
      if (!pull || !/markPullRequestReadyForReview/.test(body.query)) return json(200, { errors: [{ message: "Could not resolve to a node" }] });
      pull.draft = false;
      return json(200, { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
    }
    const prefix = `/repos/${this.owner}/${this.repo}`;
    if (!url.pathname.startsWith(prefix)) return json(404, { message: "Not Found" });
    const path = decodeURIComponent(url.pathname.slice(prefix.length));
    const q = url.searchParams;
    let m: RegExpExecArray | null;

    if (method === "GET" && path === "") return json(200, { full_name: `${this.owner}/${this.repo}`, default_branch: this.defaultBranch });

    if (method === "GET" && (m = /^\/git\/ref\/heads\/(.+)$/.exec(path))) {
      const sha = this.refs.get(m[1]!);
      return sha ? json(200, { ref: `refs/heads/${m[1]}`, object: { sha, type: "commit" } }) : json(404, { message: "Not Found" });
    }
    if (method === "GET" && (m = /^\/git\/matching-refs\/heads(?:\/(.*))?$/.exec(path))) {
      const all = [...this.refs.keys()].filter((n) => n.startsWith(m![1] ?? "")).sort().map((n) => ({ ref: `refs/heads/${n}`, object: { sha: this.refs.get(n), type: "commit" } }));
      const per = Number(q.get("per_page") ?? 30);
      const page = Number(q.get("page") ?? 1);
      const slice = all.slice((page - 1) * per, page * per);
      const extra: Record<string, string> = {};
      if (page * per < all.length) {
        const next = new URL(url);
        next.searchParams.set("page", String(page + 1));
        extra.Link = `<${next}>; rel="next", <${url}>; rel="first"`;
      }
      return json(200, slice, extra);
    }
    if (method === "POST" && path === "/git/refs") {
      const name = String(body.ref).replace(/^refs\/heads\//, "");
      if (this.refs.has(name)) return json(422, { message: "Reference already exists" });
      if (!this.commits.has(body.sha)) return json(422, { message: "Object does not exist" });
      this.refs.set(name, body.sha);
      return json(201, { ref: body.ref, object: { sha: body.sha } });
    }
    if (method === "PATCH" && (m = /^\/git\/refs\/heads\/(.+)$/.exec(path))) {
      const name = m[1]!;
      if (this.protectedBranches.has(name)) return json(422, { message: this.protectedBranches.get(name), documentation_url: "https://docs.github.com/rest/git/refs#update-a-reference" });
      this.beforeRefUpdate?.(name);
      const old = this.refs.get(name);
      if (!old) return json(422, { message: "Reference does not exist" });
      if (!this.commits.has(body.sha)) return json(422, { message: "Object does not exist" });
      if (!body.force && !this.ancestors(body.sha).has(old)) return json(422, { message: "Update is not a fast forward" });
      this.refs.set(name, body.sha);
      return json(200, { ref: `refs/heads/${name}`, object: { sha: body.sha } });
    }
    if (method === "GET" && (m = /^\/git\/commits\/([0-9a-f]{40})$/.exec(path))) {
      return this.commits.has(m[1]!) ? json(200, this.commitJson(m[1]!)) : json(404, { message: "Not Found" });
    }
    if (method === "POST" && path === "/git/commits") {
      if (!this.trees.has(body.tree) || !(body.parents as string[]).every((p) => this.commits.has(p))) return json(422, { message: "Object does not exist" });
      const sha = this.putCommit({ tree: body.tree, parents: body.parents, message: body.message, author: body.author, committer: body.committer ?? body.author });
      return json(201, this.commitJson(sha));
    }
    if (method === "GET" && (m = /^\/git\/trees\/([0-9a-f]{40})$/.exec(path))) {
      const sha = m[1]!;
      if (!this.trees.has(sha)) return json(404, { message: "Not Found" });
      if (q.get("recursive")) {
        const tree: { path: string; mode: string; type: string; sha: string }[] = [];
        const walk = (t: string, pre: string) => {
          for (const e of this.trees.get(t)!) {
            tree.push({ path: `${pre}${e.name}`, mode: e.mode, type: e.type, sha: e.sha });
            if (e.type === "tree") walk(e.sha, `${pre}${e.name}/`);
          }
        };
        walk(sha, "");
        // Truncation: GitHub returns what fit; here, only the top level.
        return json(200, { sha, tree: this.truncate ? tree.filter((e) => !e.path.includes("/")) : tree, truncated: this.truncate });
      }
      return json(200, { sha, tree: this.trees.get(sha)!.map((e) => ({ path: e.name, mode: e.mode, type: e.type, sha: e.sha })), truncated: false });
    }
    if (method === "POST" && path === "/git/trees") {
      const flat: Flat = body.base_tree ? this.flatten(body.base_tree) : new Map();
      for (const e of body.tree as { path: string; mode: string; sha?: string | null; content?: string }[]) {
        // A folder: its whole subtree replaced, or removed with a null sha.
        if (e.mode === "040000") {
          if (e.sha && !this.trees.has(e.sha)) return json(422, { message: "tree.sha is not a valid tree" });
          for (const k of [...flat.keys()]) if (k.startsWith(`${e.path}/`)) flat.delete(k);
          if (e.sha) for (const [k, v] of this.flatten(e.sha)) flat.set(`${e.path}/${k}`, v);
          continue;
        }
        // GitHub writes a blob for inline text itself.
        if (typeof e.content === "string") {
          flat.set(e.path, { mode: e.mode, sha: this.putBlob(new TextEncoder().encode(e.content)) });
          continue;
        }
        if (e.sha === null) {
          if (!flat.has(e.path)) return json(422, { message: `GitRPC::BadObjectState: ${e.path} is not in the tree` });
          flat.delete(e.path);
        } else {
          if (!e.sha || !this.blobs.has(e.sha)) return json(422, { message: "tree.sha is not a valid blob" });
          flat.set(e.path, { mode: e.mode, sha: e.sha });
        }
      }
      return json(201, { sha: this.buildTree(flat) });
    }
    if (method === "POST" && path === "/git/blobs") {
      if (body.encoding !== "base64") return json(422, { message: "encoding" });
      return json(201, { sha: this.putBlob(new Uint8Array(Buffer.from(body.content, "base64"))) });
    }
    if (method === "GET" && (m = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(path))) {
      const bytes = this.blobs.get(m[1]!);
      if (!bytes) return json(404, { message: "Not Found" });
      return json(200, { sha: m[1], size: bytes.length, encoding: "base64", content: (b64(bytes).match(/.{1,60}/g) ?? []).join("\n") + "\n" });
    }
    if (method === "GET" && (m = /^\/compare\/(.+)\.\.\.(.+)$/.exec(path))) {
      const base = this.resolve(m[1]!);
      const head = this.resolve(m[2]!);
      if (!base || !head) return json(404, { message: "Not Found" });
      const mb = this.mergeBase(base, head);
      if (!mb) return json(404, { message: "No common ancestor" });
      const behind = this.ancestors(base);
      const commits = [...this.ancestors(head)]
        .filter((s) => !behind.has(s))
        .sort((a, b) => this.commits.get(a)!.order - this.commits.get(b)!.order)
        .map((s) => ({ sha: s, parents: this.commits.get(s)!.parents.map((p) => ({ sha: p })), commit: { message: this.commits.get(s)!.message, author: this.commits.get(s)!.author } }));
      return json(200, { merge_base_commit: { sha: mb }, commits, files: this.diff(this.commits.get(mb)!.tree, this.commits.get(head)!.tree) });
    }
    if (method === "GET" && (m = /^\/commits\/([0-9a-f]{40})$/.exec(path))) {
      const c = this.commits.get(m[1]!);
      if (!c) return json(404, { message: "Not Found" });
      const parent = c.parents[0] ? this.commits.get(c.parents[0])!.tree : null;
      return json(200, { sha: m[1], commit: { message: c.message, author: c.author }, files: this.diff(parent, c.tree) });
    }
    if (method === "GET" && (m = /^\/commits\/([0-9a-f]{40})\/check-runs$/.exec(path))) {
      const runs = this.checkRuns.get(m[1]!) ?? [];
      return json(200, { total_count: runs.length, check_runs: runs });
    }
    if (method === "GET" && path === "/deployments") {
      const sha = url.searchParams.get("sha");
      const per = Number(url.searchParams.get("per_page") ?? 30);
      const list = [...this.deployments].reverse().filter((d) => sha === null || d.sha === sha);
      return json(200, list.slice(0, per).map((d) => ({ id: d.id, sha: d.sha, ref: d.ref, environment: "Preview" })));
    }
    if (method === "GET" && (m = /^\/deployments\/(\d+)\/statuses$/.exec(path))) {
      const d = this.deployments.find((x) => x.id === Number(m![1]));
      if (!d) return json(404, { message: "Not Found" });
      const per = Number(url.searchParams.get("per_page") ?? 30);
      return json(200, [...d.statuses].reverse().slice(0, per));
    }
    if (method === "GET" && path === "/commits") {
      let at = this.resolve(url.searchParams.get("sha") ?? this.defaultBranch);
      const per = Number(url.searchParams.get("per_page") ?? 30);
      const out: { sha: string }[] = [];
      while (at && out.length < per) {
        out.push({ sha: at });
        at = this.commits.get(at)!.parents[0] ?? null;
      }
      return json(200, out);
    }
    if (method === "POST" && path === "/merges") {
      if (!this.refs.has(body.base) || !this.resolve(body.head)) return json(404, { message: "Base or head does not exist" });
      if (this.protectedBranches.has(body.base)) return json(422, { message: this.protectedBranches.get(body.base) });
      const r = this.mergeInto(body.base, body.head, body.commit_message);
      if (r === "noop") return json(204);
      if (r === "conflict") return json(409, { message: "Merge conflict" });
      return json(201, { sha: r.sha, commit: { message: body.commit_message } });
    }
    if (method === "GET" && path === "/pulls") {
      const head = q.get("head");
      const state = q.get("state") ?? "open";
      const list = this.pulls
        .filter((p) => (!head || `${this.owner}:${p.head}` === head) && (state === "all" || p.state === state))
        .sort((a, b) => b.number - a.number)
        .map((p) => this.pullJson(p));
      return json(200, list);
    }
    if (method === "POST" && path === "/pulls") {
      if (body.draft && this.draftsUnsupported) {
        return json(422, { message: "Validation Failed", errors: [{ resource: "PullRequest", code: "custom", message: "Draft pull requests are not supported in this repository." }] });
      }
      if (!this.refs.has(body.head) || !this.refs.has(body.base)) return json(422, { message: "Validation Failed", errors: [{ resource: "PullRequest", field: "head", code: "invalid" }] });
      const number = this.pulls.length + 1;
      const pull: FPull = { number, head: body.head, base: body.base, title: body.title, body: body.body, draft: !!body.draft, state: "open", merged_at: null, node_id: `PR_node${number}` };
      this.pulls.push(pull);
      return json(201, this.pullJson(pull));
    }
    if (method === "GET" && (m = /^\/pulls\/(\d+)$/.exec(path))) {
      const pull = this.pulls[Number(m[1]) - 1];
      return pull ? json(200, this.pullJson(pull)) : json(404, { message: "Not Found" });
    }
    if (method === "PUT" && (m = /^\/pulls\/(\d+)\/merge$/.exec(path))) {
      const pull = this.pulls[Number(m[1]) - 1];
      if (!pull) return json(404, { message: "Not Found" });
      if (pull.draft) return json(405, { message: "Pull Request is still a draft" });
      if (pull.state !== "open") return json(405, { message: "Pull Request is not mergeable" });
      const r = this.mergeInto(pull.base, pull.head, body.commit_title);
      if (r === "conflict") return json(405, { message: "Pull Request is not mergeable" });
      pull.state = "closed";
      pull.merged_at = new Date().toISOString();
      return json(200, { merged: true, sha: r === "noop" ? this.refs.get(pull.base) : r.sha, message: "Pull Request successfully merged" });
    }
    return json(404, { message: "Not Found" });
  };

  private async verifyJwt(jwt: string): Promise<boolean> {
    if (!this.appPublicKey) return false;
    const [h, p, s] = jwt.split(".");
    if (!h || !p || !s) return false;
    const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    if (header.alg !== "RS256") return false;
    const ok = await globalThis.crypto.subtle.verify("RSASSA-PKCS1-v1_5", this.appPublicKey, Buffer.from(s, "base64url"), enc.encode(`${h}.${p}`));
    if (!ok) return false;
    const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    this.lastJwtClaims = claims;
    const now = Math.floor(Date.now() / 1000);
    return claims.iss === this.appId && claims.iat <= now && claims.exp > now && claims.exp - claims.iat <= 600;
  }
}

