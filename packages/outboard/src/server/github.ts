// The hosted store (contracts §2): the same RepoStore over the
// GitHub REST API, so a serverless function deployed with the site reads and
// commits to the repository with a token or a GitHub App — no checkout, no
// developer. Runs anywhere `fetch` and Web Crypto do (Node, workers, edge):
// no `node:` imports, no dependencies.
//
// Reads resolve a branch to its head commit on every call (other writers move
// branches), then walk immutable objects — a commit's tree, fetched once
// recursively, and blobs — through small caches keyed by sha. Writes build a
// tree on the head's, a commit attributed to the person, and move the ref
// with `force: false`: a branch that moved meanwhile is a StoreConflictError
// and nothing is saved, exactly like the git store's compare-and-swap.

import { cloudflareBuildLog } from "./build-log.js";
import { changedSince, joinOrStart, serialised, StoreChangedError, StoreConflictError, type ChangedFile, type CommitBuild, type Preview, type Proposal, type RepoStore, type StoreAuthor, type StoreChange, type StoreLogEntry } from "./store.js";
import { previewAddress, releaseAddresses } from "./preview.js";
import { keptPath } from "./own.js";

export interface GithubAppAuth {
  appId: string | number;
  /** The App's private key, PEM: PKCS#1 ("BEGIN RSA PRIVATE KEY", what GitHub
   *  hands out) or PKCS#8 ("BEGIN PRIVATE KEY"). */
  privateKey: string;
  installationId: string | number;
}

/** A host's own cache for the repository's unchanging objects. A
 *  miss or a failure is only a round trip to GitHub. */
export interface ObjectKeep {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface GithubStoreOptions {
  owner: string;
  repo: string;
  /** A token (fine-grained PAT, or any installation/OAuth token). Exactly one of `token` and `app`. */
  token?: string;
  /** A GitHub App installation. Exactly one of `token` and `app`. */
  app?: GithubAppAuth;
  /** The deployment's branch: `currentBranch()`. Default: the repo's default branch. */
  branch?: string;
  /** The branch scope `main` lives on. Default: the repo's default branch. */
  defaultBranch?: string;
  /** Default https://api.github.com; GitHub Enterprise Server: https://HOST/api/v3. */
  apiUrl?: string;
  /** Test seam and runtime override. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Somewhere the host keeps what never changes: a commit's tree,
   *  a tree's listing and a small file's contents, each by its sha, so a
   *  fresh instance needn't ask GitHub for them again. Best effort either
   *  way. It holds what the repository holds, so it must be the host's
   *  own, where no request can read it. */
  objects?: ObjectKeep;
  /** A host that reports its builds as check runs, not deployments
   *  (Cloudflare's Workers Builds): where a branch's build answers,
   *  `{branch}` standing for its alias (`previewAlias`), e.g.
   *  `https://{branch}-site.example.workers.dev`. */
  previewUrl?: string;
  /** Where people open a release's preview instead, on the site's own
   *  domain: `https://{branch}.example.com`, which the site passes on to
   *  the build at `previewUrl`. Outboard itself still reads the build. */
  releaseUrl?: string;
  /** Which check runs are the host's builds, by name or app. Default: Cloudflare's. */
  previewCheck?: RegExp;
  /** How long the branches' heads are kept between round trips:
   *  one listing answers every branch for this long. Writes always read the
   *  head fresh. Default 2000 ms; 0 asks GitHub every time. */
  refTtlMs?: number;
  /** Paths whose changes don't change the built site (Outboard's own files):
   *  a host told not to build for them (Workers Builds' watch paths) serves
   *  an older commit that is still current. */
  previewIgnore?: string[];
  /** Paths a build that renders its pages on request reads as they are now:
   *  the corpus's content files, a repository path. Such a build
   *  says so at `previewBuild` (`onRequest`), and stays current while
   *  only these (and `previewIgnore`) change. Asked when needed, since the
   *  corpus is found through the store. */
  previewContent?: () => string | null;
  /** Where a build found by `previewUrl` says which commit it serves:
   *  Outboard's `GET /api/build` under its base path. Default `/outboard/api/build`. */
  previewBuild?: string;
  /** Optional: a Cloudflare API token that can read Workers Builds
   *  (Workers CI Read), so a build that failed says why (`buildLog`).
   *  Sent only to Cloudflare's API; no route returns it. */
  cloudflareToken?: string;
}

export type GithubStore = RepoStore & { proposals: NonNullable<RepoStore["proposals"]>; preview: NonNullable<RepoStore["preview"]> };

/** A GitHub API call that failed; `message` carries GitHub's own. */
export class GithubApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

/** GitHub's rate limit (primary or secondary): nothing was done, and
 *  GitHub asks for `retryAfter` seconds' pause. Outboard answers 503 with a
 *  Retry-After, and the overlay says to try again. */
export class GithubRateLimitError extends GithubApiError {
  constructor(
    readonly retryAfter: number,
    status: number,
    body: unknown,
  ) {
    const minutes = Math.max(1, Math.ceil(retryAfter / 60));
    super(`GitHub asked Outboard to slow down, so nothing was saved. Try again in ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`, status, body);
  }
}

/** A pause GitHub asks for this long or less is waited out once, inside the request. */
const RATE_WAIT_MAX_S = 3;

/** Seconds GitHub asks Outboard to wait, when the answer is a rate limit; else null. */
export function rateLimitWait(status: number, headers: Headers, message: string, now = Date.now()): number | null {
  const limited = status === 429 || (status === 403 && (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(message)));
  if (!limited) return null;
  const after = Number(headers.get("retry-after"));
  if (headers.has("retry-after") && Number.isFinite(after)) return Math.max(0, after);
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset) && reset > 0) return Math.max(0, Math.ceil(reset - now / 1000));
  // A secondary limit without a header: GitHub asks for at least a minute.
  return 60;
}

// ---------------------------------------------------------------------------
// Small pieces: base64, an LRU, path checks.
// ---------------------------------------------------------------------------

const COMMIT_SHA = /^[0-9a-f]{40}$/;

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function base64url(bytes: Uint8Array | string): string {
  const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return toBase64(b).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

class Lru<K, V> {
  private readonly map = new Map<K, V>();
  constructor(private readonly max: number) {}
  get(key: K): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  delete(key: K): void {
    this.map.delete(key);
  }
  set(key: K, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as K);
  }
}

function safeRepoPath(path: string): string {
  const parts = path.split("/");
  if (path.startsWith("/") || parts.some((p) => p === ".." || p === "" || p === "." || p.toLowerCase() === ".git")) throw new Error(`unsafe path: ${path}`);
  return path;
}

/** A branch name inside a URL path: each segment encoded, slashes kept. */
const refPath = (name: string) => name.split("/").map(encodeURIComponent).join("/");

// ---------------------------------------------------------------------------
// GitHub App auth: an RS256 JWT signed with Web Crypto, exchanged for an
// installation token.
// ---------------------------------------------------------------------------

function derLength(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

function der(tag: number, ...content: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const len = content.reduce((n, c) => n + c.length, 0);
  const head = [tag, ...derLength(len)];
  const out = new Uint8Array(head.length + len);
  out.set(head, 0);
  let at = head.length;
  for (const c of content) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** PKCS#1 RSAPrivateKey → PKCS#8 PrivateKeyInfo:
 *  SEQUENCE { INTEGER 0, SEQUENCE { OID rsaEncryption, NULL }, OCTET STRING { pkcs1 } }. */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  const version = der(0x02, new Uint8Array([0]));
  const rsaEncryption = der(0x06, new Uint8Array([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01])); // 1.2.840.113549.1.1.1
  const algorithm = der(0x30, rsaEncryption, der(0x05));
  return der(0x30, version, algorithm, der(0x04, pkcs1));
}

/** Import a PEM private key (PKCS#1 or PKCS#8) for RS256 signing. */
export async function importRsaKey(pem: string): Promise<CryptoKey> {
  const match = /-----BEGIN ((?:RSA )?PRIVATE KEY)-----([\s\S]*?)-----END \1-----/.exec(pem.replace(/\\n/g, "\n"));
  if (!match) throw new Error("The GitHub App private key is not a PEM private key (expected BEGIN RSA PRIVATE KEY or BEGIN PRIVATE KEY).");
  const body = fromBase64(match[2]!);
  const pkcs8 = match[1] === "RSA PRIVATE KEY" ? pkcs1ToPkcs8(body) : body;
  return globalThis.crypto.subtle.importKey("pkcs8", pkcs8, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}

/** A GitHub App JWT: issued 60s in the past (clock drift), valid 9 minutes. */
export async function appJwt(appId: string | number, key: CryptoKey, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000) - 60;
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat, exp: iat + 600 - 60, iss: String(appId) }));
  const signature = await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${payload}`));
  return `${head}.${payload}.${base64url(new Uint8Array(signature))}`;
}

// ---------------------------------------------------------------------------
// The store.
// ---------------------------------------------------------------------------

interface TreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
}

interface TreeIndex {
  truncated: boolean;
  entries: Map<string, TreeEntry>;
}

interface GhCommitFile {
  filename: string;
  status: string;
  previous_filename?: string;
}

interface GhCompare {
  merge_base_commit: { sha: string };
  commits: { sha: string; parents?: { sha: string }[]; commit: { message: string; author: { name: string; email: string; date: string } | null } }[];
  files?: GhCommitFile[];
}

interface GhDeployment {
  id: number;
  sha: string;
  created_at?: string;
}
interface GhDeploymentStatus {
  state: "error" | "failure" | "inactive" | "in_progress" | "queued" | "pending" | "success";
  environment_url?: string;
  created_at?: string;
}
interface GhCheckRun {
  name: string;
  status: "queued" | "in_progress" | "completed" | "waiting" | "requested" | "pending";
  conclusion: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  app?: { slug?: string; name?: string } | null;
  details_url?: string | null;
}
interface GhPull {
  number: number;
  html_url: string;
  state: "open" | "closed";
  draft?: boolean;
  merged_at: string | null;
  node_id: string;
}

const LOG_PATHS_CAP = 100;

export function githubStore(options: GithubStoreOptions): GithubStore {
  if (!options.owner || !options.repo) throw new Error("githubStore needs `owner` and `repo`.");
  if (!!options.token === !!options.app) throw new Error("githubStore needs exactly one of `token` and `app`.");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const apiUrl = (options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const graphqlUrl = /\/api\/v3$/.test(apiUrl) ? apiUrl.replace(/\/api\/v3$/, "/api/graphql") : `${apiUrl}/graphql`;
  const repoPath = `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}`;
  const lockKey = `github:${apiUrl}/${options.owner}/${options.repo}`;

  // -- auth -----------------------------------------------------------------
  let key: Promise<CryptoKey> | undefined;
  let installation: { token: string; refreshAt: number } | undefined;
  let installationPending: Promise<string> | undefined;

  const installationToken = async (): Promise<string> => {
    const app = options.app!;
    if (installation && Date.now() < installation.refreshAt) return installation.token;
    return joinOrStart(installationPending, () => {
      const pending: Promise<string> = (async () => {
        key ??= importRsaKey(app.privateKey);
        const jwt = await appJwt(app.appId, await key);
        const res = await call("POST", `/app/installations/${encodeURIComponent(String(app.installationId))}/access_tokens`, undefined, jwt);
        const body = res.body as { token: string; expires_at: string };
        // Refresh five minutes before GitHub expires it (tokens last an hour).
        installation = { token: body.token, refreshAt: Date.parse(body.expires_at) - 5 * 60_000 };
        return body.token;
      })();
      installationPending = pending;
      void pending.catch(() => undefined).finally(() => installationPending === pending && (installationPending = undefined));
      return pending;
    });
  };

  const bearer = (): Promise<string> => (options.token ? Promise.resolve(options.token) : installationToken());

  // -- transport --------------------------------------------------------------
  const describe = (status: number, body: unknown): string => {
    const b = body as { message?: string; errors?: ({ message?: string } | string)[] } | null;
    const details = (b?.errors ?? []).map((e) => (typeof e === "string" ? e : e.message)).filter(Boolean);
    const message = b?.message ?? (typeof body === "string" && body ? body : `HTTP ${status}`);
    return details.length > 0 ? `${message}: ${details.join("; ")}` : message;
  };

  // Conditional reads: a GET asked again sends the ETag of its last
  // answer, and GitHub says 304 when nothing changed — quicker, and a 304
  // doesn't count against the rate limit. The reads asked most often are
  // branch heads, which change rarely. Objects named by their sha never
  // change and are kept by sha already.
  const validators = new Lru<string, { etag: string; body: unknown; headers: Headers }>(128);
  const SHA_NAMED = /\/git\/(blobs|trees|commits)\/[0-9a-f]{40}/;

  async function call(method: string, path: string, body?: unknown, auth?: string): Promise<{ status: number; body: unknown; headers: Headers }> {
    try {
      return await callOnce(method, path, body, auth);
    } catch (error) {
      // GitHub asked for a pause it says is short: wait it out once.
      if (!(error instanceof GithubRateLimitError) || error.retryAfter > RATE_WAIT_MAX_S) throw error;
      await new Promise((r) => setTimeout(r, Math.max(error.retryAfter, 0.25) * 1000));
      return callOnce(method, path, body, auth);
    }
  }

  async function callOnce(method: string, path: string, body?: unknown, auth?: string): Promise<{ status: number; body: unknown; headers: Headers }> {
    const url = /^https?:/.test(path) ? path : `${apiUrl}${path}`;
    const conditional = method === "GET" && auth === undefined && !SHA_NAMED.test(url);
    const kept = conditional ? validators.get(url) : undefined;
    const res = await doFetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${auth ?? (await bearer())}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "outboard",
        ...(kept ? { "If-None-Match": kept.etag } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.status === 304 && kept) {
      await res.body?.cancel();
      return { status: 200, body: structuredClone(kept.body), headers: kept.headers };
    }
    const text = res.status === 204 ? "" : await res.text();
    let parsed: unknown = text;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        /* not JSON */
      }
    } else parsed = null;
    if (!res.ok) {
      const wait = rateLimitWait(res.status, res.headers, describe(res.status, parsed));
      if (wait !== null) throw new GithubRateLimitError(wait, res.status, parsed);
      throw new GithubApiError(`GitHub ${res.status} on ${method} ${path.replace(apiUrl, "")}: ${describe(res.status, parsed)}`, res.status, parsed);
    }
    const etag = conditional ? res.headers.get("etag") : null;
    if (etag) validators.set(url, { etag, body: parsed, headers: res.headers });
    else if (conditional) validators.delete(url);
    return { status: res.status, body: parsed, headers: res.headers };
  }

  const repoCall = (method: string, path: string, body?: unknown) => call(method, `${repoPath}${path}`, body);

  /** GET, or null on a 404. */
  async function get<T>(path: string): Promise<T | null> {
    try {
      return (await repoCall("GET", path)).body as T;
    } catch (error) {
      if (error instanceof GithubApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Every page of a list endpoint, following the Link header. */
  async function getAll<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = `${apiUrl}${repoPath}${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    while (next) {
      let res;
      try {
        res = await call("GET", next);
      } catch (error) {
        if (error instanceof GithubApiError && error.status === 404) return out;
        throw error;
      }
      if (Array.isArray(res.body)) out.push(...(res.body as T[]));
      const link = res.headers.get("link") ?? "";
      next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    }
    return out;
  }

  // -- the repository's default branch ------------------------------------------
  let repoDefaultName: string | undefined;
  let repoDefault: Promise<string> | undefined;
  const repoDefaultBranch = async (): Promise<string> => {
    if (repoDefaultName) return repoDefaultName;
    return joinOrStart(repoDefault, () => {
      const p = (async () => {
        const repo = await get<{ default_branch: string }>("");
        if (!repo) throw new Error(`GitHub repository ${options.owner}/${options.repo} not found, or the credentials cannot see it.`);
        repoDefaultName = repo.default_branch;
        return repo.default_branch;
      })();
      repoDefault = p;
      p.catch(() => repoDefault === p && (repoDefault = undefined));
      return p;
    });
  };

  // -- objects (immutable, cached by sha) ---------------------------------------
  const commitTrees = new Lru<string, string>(512);
  const treeIndexes = new Lru<string, TreeIndex>(64);
  const shallowTrees = new Lru<string, TreeEntry[]>(256);
  const blobs = new Lru<string, Uint8Array>(4096);
  // Two readers after the same object share one round trip: a request's
  // reads start together now, and the session and the thread list arrive
  // side by side.
  // Past this instance, the host may keep them too. A file read
  // on its own is kept when it is small; the many read together (a list of
  // threads) are one round trip already, and would be one cache call each.
  const KEPT_BLOB = 256 * 1024;
  const keptKey = (kind: string, sha: string): string => `${options.owner}/${options.repo}/${kind}/${sha}`.toLowerCase();
  const kept = async <T>(kind: string, sha: string): Promise<T | null> => {
    if (!options.objects) return null;
    try {
      const text = await options.objects.get(keptKey(kind, sha));
      return text ? (JSON.parse(text) as T) : null;
    } catch {
      return null;
    }
  };
  const keep = (kind: string, sha: string, value: unknown): void => {
    if (!options.objects) return;
    try {
      void options.objects.put(keptKey(kind, sha), JSON.stringify(value)).catch(() => undefined);
    } catch {
      // Best effort.
    }
  };
  const flying = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, start: () => Promise<T>): Promise<T> =>
    joinOrStart(flying.get(key) as Promise<T> | undefined, () => {
      const p = start().finally(() => flying.get(key) === p && flying.delete(key));
      flying.set(key, p);
      return p;
    });

  // -- branch heads ----------------------------------------------------------
  // A request, and the polls around it, ask after the same few branches many
  // times, and each answer is a round trip. One listing of every head
  // answers them all for `refTtlMs`; what this store writes it records at
  // once; another writer's change shows within that moment. A write reads
  // its branch's head fresh, and GitHub moves a branch only forward, so a
  // head kept a moment can never overwrite anyone's work.
  const refTtl = options.refTtlMs ?? 2000;
  let listing: { at: number; heads: Promise<Map<string, string> | null>; value?: Map<string, string> | null } | undefined;
  const known = new Map<string, { at: number; sha: string | null }>();
  // A repository with more branches than one page: the whole listing
  // is not asked for again for a while, and the branches under one prefix —
  // the releases' — are listed and kept the same way instead.
  const MANY_MS = 5 * 60_000;
  let manyUntil = 0;
  const under = new Map<string, { at: number; heads: Promise<Map<string, string>>; value?: Map<string, string> }>();
  /** A kept listing that holds every branch starting with `prefix`, if one is fresh. */
  const keptUnder = (prefix: string) => {
    for (const [p, entry] of under) {
      if (Date.now() - entry.at >= refTtl) under.delete(p);
      else if (prefix.startsWith(p)) return entry;
    }
    return undefined;
  };
  // What was asked after one at a time is asked after together from then
  // on: the next request's branches cost one round trip, not one each.
  const askedPrefixes = new Set<string>();
  const askedNames = new Set<string>();
  const remember = (set: Set<string>, value: string) => {
    set.delete(value);
    set.add(value);
    if (set.size > 16) set.delete(set.values().next().value as string);
  };
  /** Start, without waiting, every listing and head that has gone stale. */
  const refreshAsked = (): void => {
    for (const prefix of askedPrefixes) if (!keptUnder(prefix)) void headsUnder(prefix).catch(() => undefined);
    for (const name of askedNames) {
      const k = known.get(name);
      if ((!k || Date.now() - k.at >= refTtl) && !keptUnder(name)) void lookup(name).catch(() => undefined);
    }
  };
  const headsUnder = async (prefix: string): Promise<Map<string, string>> => {
    const kept = keptUnder(prefix);
    if (kept?.value) return kept.value;
    remember(askedPrefixes, prefix);
    return joinOrStart(kept?.heads, () => {
      const entry: { at: number; heads: Promise<Map<string, string>>; value?: Map<string, string> } = { at: Date.now(), heads: Promise.resolve(new Map()) };
      entry.heads = getAll<{ ref: string; object: { sha: string } }>(`/git/matching-refs/heads/${refPath(prefix)}`).then((refs) => (entry.value = new Map(refs.map((r) => [r.ref.replace(/^refs\/heads\//, ""), r.object.sha]))));
      under.set(prefix, entry);
      entry.heads.catch(() => under.get(prefix) === entry && under.delete(prefix));
      refreshAsked();
      return entry.heads;
    });
  };
  const allHeads = async (): Promise<Map<string, string> | null> => {
    if (Date.now() < manyUntil) return null;
    const kept = listing && Date.now() - listing.at < refTtl ? listing : undefined;
    if (kept && kept.value !== undefined) return kept.value;
    return joinOrStart(kept?.heads, () => {
      const entry: NonNullable<typeof listing> = { at: Date.now(), heads: Promise.resolve(null) };
      entry.heads = (async () => {
        const res = await call("GET", `${apiUrl}${repoPath}/git/matching-refs/heads?per_page=100`);
        // More branches than one page: asked after one at a time instead.
        if (/rel="next"/.test(res.headers.get("link") ?? "")) {
          manyUntil = Date.now() + MANY_MS;
          return null;
        }
        if (!Array.isArray(res.body)) return null;
        return new Map((res.body as { ref: string; object: { sha: string } }[]).map((r) => [r.ref.replace(/^refs\/heads\//, ""), r.object.sha]));
      })()
        .catch(() => null)
        .then((value) => (entry.value = value));
      listing = entry;
      return entry.heads;
    });
  };
  const record = (branch: string, sha: string | null) => known.set(branch, { at: Date.now(), sha });
  /** Forget every kept head: a merge moved a branch this store can't name. */
  const forgetHeads = () => {
    listing = undefined;
    under.clear();
    known.clear();
  };

  /** A branch's head commit; a sha is itself. */
  const inflightRefs = new Map<string, Promise<string | null>>();
  const lookup = (rev: string): Promise<string | null> =>
    joinOrStart(inflightRefs.get(rev), () => {
      const p: Promise<string | null> = get<{ object: { sha: string } } | { object: { sha: string } }[]>(`/git/ref/heads/${refPath(rev)}`)
        // A prefix match can come back as an array on older servers: no such branch.
        .then((r) => {
          const sha = r && !Array.isArray(r) ? r.object.sha : null;
          record(rev, sha);
          return sha;
        })
        .finally(() => inflightRefs.get(rev) === p && inflightRefs.delete(rev));
      inflightRefs.set(rev, p);
      return p;
    });
  const resolve = async (rev: string, fresh = false): Promise<string | null> => {
    if (COMMIT_SHA.test(rev)) return rev;
    if (fresh || refTtl <= 0) return lookup(rev);
    const kept = known.get(rev);
    if (kept && Date.now() - kept.at < refTtl) return kept.sha;
    const heads = await allHeads();
    // Not listed: a branch made since the listing, or none at all.
    if (heads) return heads.get(rev) ?? lookup(rev);
    // Too many branches for one listing: the releases' own listing, else asked after by name.
    const listed = keptUnder(rev)?.value?.get(rev);
    if (listed) return listed;
    remember(askedNames, rev);
    const sha = lookup(rev);
    refreshAsked();
    return sha;
  };

  const commitTree = async (sha: string): Promise<string | null> => {
    const hit = commitTrees.get(sha);
    if (hit) return hit;
    return once(`commit:${sha}`, async () => {
      const had = await kept<string>("commit", sha);
      if (typeof had === "string" && COMMIT_SHA.test(had)) return commitTrees.set(sha, had), had;
      const commit = await get<{ tree: { sha: string } }>(`/git/commits/${sha}`);
      if (!commit) return null;
      commitTrees.set(sha, commit.tree.sha);
      keep("commit", sha, commit.tree.sha);
      return commit.tree.sha;
    });
  };

  const rootTree = async (rev: string): Promise<string | null> => {
    const sha = await resolve(rev);
    return sha ? commitTree(sha) : null;
  };

  const treeIndex = async (treeSha: string): Promise<TreeIndex> => {
    const hit = treeIndexes.get(treeSha);
    if (hit) return hit;
    return once(`tree:${treeSha}`, async () => {
      const had = await kept<TreeEntry[]>("tree", treeSha);
      const tree = Array.isArray(had) ? { tree: had, truncated: false } : await get<{ tree: TreeEntry[]; truncated: boolean }>(`/git/trees/${treeSha}?recursive=1`);
      const index: TreeIndex = { truncated: tree?.truncated ?? false, entries: new Map((tree?.tree ?? []).map((e) => [e.path, e])) };
      treeIndexes.set(treeSha, index);
      // A whole listing only: a truncated one is walked, and a missing tree may yet arrive.
      if (!Array.isArray(had) && tree && !tree.truncated) keep("tree", treeSha, tree.tree.map(({ path, type, sha, mode }) => ({ path, type, sha, mode })));
      return index;
    });
  };

  const shallowTree = async (treeSha: string): Promise<TreeEntry[]> => {
    const hit = shallowTrees.get(treeSha);
    if (hit) return hit;
    const tree = await get<{ tree: TreeEntry[] }>(`/git/trees/${treeSha}`);
    const entries = tree?.tree ?? [];
    shallowTrees.set(treeSha, entries);
    return entries;
  };

  /** The entry at `path` under a root tree. A truncated recursive listing
   *  (GitHub caps it at 100,000 entries / 7 MB) proves nothing by absence,
   *  so then the path is walked one subtree at a time. */
  const entryAt = async (root: string, path: string): Promise<TreeEntry | null> => {
    const index = await treeIndex(root);
    const hit = index.entries.get(path);
    if (hit || !index.truncated) return hit ?? null;
    let tree = root;
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const entry = (await shallowTree(tree)).find((e) => e.path === parts[i]);
      if (!entry) return null;
      if (i === parts.length - 1) return entry;
      if (entry.type !== "tree") return null;
      tree = entry.sha;
    }
    return null;
  };

  const blob = async (sha: string): Promise<Uint8Array | null> => {
    const hit = blobs.get(sha);
    if (hit) return hit;
    return once(`blob:${sha}`, async () => {
      const had = await kept<string>("blob", sha);
      if (typeof had === "string") {
        try {
          const bytes = fromBase64(had);
          return blobs.set(sha, bytes), bytes;
        } catch {
          // Not what was kept: ask GitHub.
        }
      }
      const b = await get<{ content: string; encoding: string }>(`/git/blobs/${sha}`);
      if (!b) return null;
      const bytes = b.encoding === "base64" ? fromBase64(b.content) : new TextEncoder().encode(b.content);
      blobs.set(sha, bytes);
      if (bytes.length <= KEPT_BLOB) keep("blob", sha, toBase64(bytes));
      return bytes;
    });
  };

  // -- reads ------------------------------------------------------------------------
  const read = async (rev: string, path: string): Promise<Uint8Array | null> => {
    safeRepoPath(path);
    const sha = await resolve(rev);
    if (!sha) return null;
    // Found ahead by `prefetchAcross`: no tree to list for one file.
    const at = filesAt.get(`${sha}:${path}`);
    if (at !== undefined) {
      const bytes = at === NO_FILE ? null : await blob(at);
      return bytes ? bytes.slice() : null;
    }
    const root = await commitTree(sha);
    if (!root) return null;
    const entry = await entryAt(root, path);
    if (!entry || entry.type !== "blob") return null;
    const bytes = await blob(entry.sha);
    return bytes ? bytes.slice() : null;
  };

  // One file from each of several branches in one round trip:
  // each release keeps its record on its own branch, and reading them the
  // usual way lists every branch's whole tree for one small file. Asked by
  // commit and path, so what is learnt holds for good; a branch whose tree
  // is already known is left to `read`. Best effort, as `prefetch` is.
  const NO_FILE = "";
  const filesAt = new Lru<string, string>(1024);
  const prefetchAcross = (files: { branch: string; path: string }[]): Promise<void> => once(`across:${files.map((f) => `${f.branch}:${f.path}`).join("\n")}`, () => fetchAcross(files));
  const fetchAcross = async (files: { branch: string; path: string }[]): Promise<void> => {
    const wanted = new Set<string>();
    await Promise.all(
      files.map(async ({ branch, path }) => {
        const sha = await resolve(branch);
        if (!sha || filesAt.get(`${sha}:${safeRepoPath(path)}`) !== undefined) return;
        const root = commitTrees.get(sha);
        if (!root || !treeIndexes.get(root)) wanted.add(`${sha}:${path}`);
      }),
    );
    const keys = [...wanted];
    for (let i = 0; i < keys.length; i += PREFETCH_BATCH) {
      const chunk = keys.slice(i, i + PREFETCH_BATCH);
      const fields = chunk.map((key, j) => `f${j}: object(expression: ${JSON.stringify(key)}) { ... on Blob { oid text isBinary isTruncated } }`).join(" ");
      try {
        const res = await call("POST", graphqlUrl, { query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`, variables: { owner: options.owner, name: options.repo } });
        const answer = res.body as { errors?: unknown; data?: { repository?: Record<string, { oid?: string; text?: string | null; isBinary?: boolean; isTruncated?: boolean } | null> } } | null;
        const repo = answer?.data?.repository;
        if (!repo || answer?.errors) return;
        chunk.forEach((key, j) => {
          const b = repo[`f${j}`];
          // Nothing there, or a folder: no such file at that commit, ever.
          if (!b || !b.oid) return filesAt.set(key, NO_FILE);
          if (!COMMIT_SHA.test(b.oid)) return;
          if (!b.isBinary && !b.isTruncated && typeof b.text === "string") blobs.set(b.oid, enc.encode(b.text));
          filesAt.set(key, b.oid);
        });
      } catch {
        return;
      }
    }
  };

  // Text files a hundred at a time through GraphQL: a corpus is
  // read whole for search and the content check, and one REST round trip
  // per file made that tens of seconds. Binary or very large files, and any
  // the query misses, are read one at a time as before.
  const PREFETCH_BATCH = 100;
  const enc = new TextEncoder();
  const prefetch = async (rev: string, paths: string[]): Promise<void> => {
    const root = await rootTree(rev);
    if (!root) return;
    const wanted = new Set<string>();
    for (const path of paths) {
      const entry = await entryAt(root, safeRepoPath(path));
      if (entry?.type === "blob" && COMMIT_SHA.test(entry.sha) && !blobs.get(entry.sha)) wanted.add(entry.sha);
    }
    const shas = [...wanted];
    for (let i = 0; i < shas.length; i += PREFETCH_BATCH) {
      const chunk = shas.slice(i, i + PREFETCH_BATCH);
      const fields = chunk.map((sha, j) => `b${j}: object(oid: "${sha}") { ... on Blob { text isBinary isTruncated } }`).join(" ");
      try {
        const res = await call("POST", graphqlUrl, { query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`, variables: { owner: options.owner, name: options.repo } });
        const repo = (res.body as { data?: { repository?: Record<string, { text: string | null; isBinary: boolean; isTruncated: boolean } | null> } } | null)?.data?.repository;
        chunk.forEach((sha, j) => {
          const b = repo?.[`b${j}`];
          if (b && !b.isBinary && !b.isTruncated && typeof b.text === "string") blobs.set(sha, enc.encode(b.text));
        });
      } catch {
        return;
      }
    }
  };

  const list = async (rev: string, dir: string): Promise<string[]> => {
    safeRepoPath(dir);
    const root = await rootTree(rev);
    if (!root) return [];
    const index = await treeIndex(root);
    if (!index.truncated) {
      const prefix = `${dir}/`;
      const names: string[] = [];
      for (const e of index.entries.values()) {
        if (e.type !== "blob" || !e.path.startsWith(prefix)) continue;
        const name = e.path.slice(prefix.length);
        if (!name.includes("/")) names.push(name);
      }
      return names.sort();
    }
    const entry = await entryAt(root, dir);
    if (!entry || entry.type !== "tree") return [];
    return (await shallowTree(entry.sha))
      .filter((e) => e.type === "blob")
      .map((e) => e.path)
      .sort();
  };

  const tree = async (rev: string, dir: string): Promise<string[]> => {
    if (dir !== "") safeRepoPath(dir);
    const root = await rootTree(rev);
    if (!root) return [];
    const prefix = dir === "" ? "" : `${dir}/`;
    const index = await treeIndex(root);
    if (!index.truncated) return [...index.entries.values()].filter((e) => e.type === "blob" && e.path.startsWith(prefix)).map((e) => e.path).sort();
    // Truncated: walk the subtrees under `dir`.
    const out: string[] = [];
    const start = dir === "" ? root : (await entryAt(root, dir))?.sha;
    if (!start) return [];
    const walk = async (sha: string, at: string) => {
      for (const e of await shallowTree(sha)) {
        const path = at ? `${at}/${e.path}` : e.path;
        if (e.type === "blob") out.push(path);
        else if (e.type === "tree") await walk(e.sha, path);
      }
    };
    await walk(start, dir);
    return out.sort();
  };

  const ids = async (rev: string, dir: string): Promise<Map<string, string> | null> => {
    if (dir !== "") safeRepoPath(dir);
    const root = await rootTree(rev);
    if (!root) return new Map();
    const index = await treeIndex(root);
    // Truncated (over 100,000 entries): a reader falls back to reading by path.
    if (index.truncated) return null;
    const prefix = dir === "" ? "" : `${dir}/`;
    const map = new Map<string, string>();
    for (const e of index.entries.values()) if (e.type === "blob" && e.path.startsWith(prefix)) map.set(e.path, e.sha);
    return map;
  };

  const version = async (rev: string, dir: string): Promise<string | null> => {
    safeRepoPath(dir);
    const root = await rootTree(rev);
    if (!root) return null;
    const entry = await entryAt(root, dir);
    return entry && entry.type === "tree" ? entry.sha : null;
  };

  // -- writes -----------------------------------------------------------------------
  // GitHub refuses a write to a protected branch, by branch protection or a
  // ruleset, with a 422 (or a 403) naming the rule. Trying again can't help,
  // so the person reads what happened and who can change it.
  const actor = options.app ? "Outboard’s GitHub App" : "Outboard’s token";
  const refusedByRule = (error: unknown): error is GithubApiError =>
    error instanceof GithubApiError && (error.status === 422 || error.status === 403) && /protected branch|rule violation|must be made through a pull request/i.test(describe(error.status, error.body));
  const protectedMessage = (branch: string) =>
    `GitHub protects ${branch}, and ${actor} isn’t allowed to change it, so nothing was saved. Someone who manages ${options.owner}/${options.repo} can let ${actor} bypass that rule in the repository’s branch settings.`;

  // Commits queue behind the one in flight (writes are serialised). When
  // several are waiting for the same branch by the same person, they land
  // as one commit: under load GitHub's write limit (about 500
  // writes an hour, three a commit) is the ceiling, and a quiet site never
  // waits, because a lone commit goes straight out.
  type Waiting = { changes: StoreChange[]; message: string; author: StoreAuthor; settle: (error?: unknown) => void };
  const waiting = new Map<string, Waiting[]>();

  const commit = (branch: string, changes: StoreChange[], message: string, author: StoreAuthor): Promise<void> => {
    if (changes.length === 0) return Promise.resolve();
    return new Promise<void>((resolveCommit, rejectCommit) => {
      for (const c of changes) safeRepoPath(c.path); // a throw here rejects
      const queue = waiting.get(branch) ?? [];
      waiting.set(branch, queue);
      queue.push({ changes, message, author, settle: (error) => (error === undefined ? resolveCommit() : rejectCommit(error)) });
      void serialised(lockKey, async () => {
        const batch = takeBatch(branch);
        if (batch.length === 0) return; // an earlier turn took it
        try {
          await writeMoving(branch, batch.flatMap((w) => w.changes), joinMessages(batch.map((w) => w.message)), batch[0]!.author);
          for (const w of batch) w.settle();
        } catch (error) {
          if (error instanceof StoreChangedError && batch.length > 1) {
            // One of them read a file that has changed since: the rest still land, each alone.
            for (const w of batch) await writeMoving(branch, w.changes, w.message, w.author).then(() => w.settle(), (e) => w.settle(e ?? new Error("The commit failed.")));
          } else for (const w of batch) w.settle(error ?? new Error("The commit failed."));
        }
      });
    });
  };

  /** The waiting commits at the front of a branch's queue by the same person. */
  const takeBatch = (branch: string): Waiting[] => {
    const queue = waiting.get(branch) ?? [];
    const first = queue[0];
    if (!first) return [];
    let n = 1;
    while (n < queue.length && sameAuthor(queue[n]!.author, first.author)) n++;
    const batch = queue.splice(0, n);
    if (queue.length === 0) waiting.delete(branch);
    return batch;
  };

  // The branch moved between reading its head and moving it (another
  // instance committed): built again on the new head. A file the
  // writer said it read (`was`) is checked again there, so nothing it
  // didn't see is written over.
  const moved = new WeakSet<Error>();
  const writeMoving = async (branch: string, changes: StoreChange[], message: string, author: StoreAuthor): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await writeCommit(branch, changes, message, author);
      } catch (error) {
        if (attempt < 4 && error instanceof Error && moved.has(error)) continue;
        throw error;
      }
    }
  };

  const writeCommit = async (branch: string, changes: StoreChange[], message: string, author: StoreAuthor): Promise<void> => {
    const head = await resolve(branch, true);
    if (!head) throw new Error(`There is no branch ${branch} on ${options.owner}/${options.repo}.`);
    const base = await commitTree(head);
    if (!base) throw new Error(`GitHub could not find commit ${head}.`);
    // Compared by git's blob ids: the tree already names what each file holds.
    const changed = await changedSince(changes, async (path) => {
      const entry = await entryAt(base, path);
      return entry?.type === "blob" ? new TextEncoder().encode(entry.sha) : null;
    }, blobId);
    if (changed.length > 0) throw new StoreChangedError(changed);
    // The last change to a path wins, as it would writing files in order.
    const last = new Map<string, StoreChange>();
    for (const c of changes) last.set(c.path, c);
    // Every file at once: text rides inside the tree request itself,
    // and only binary files (a screenshot) take a blob round trip first,
    // side by side — a comment is one commit, not a chain of requests.
    type TreeWrite = { path: string; mode: string; type: "blob"; sha?: string | null; content?: string };
    const written = await Promise.all(
      [...last.values()].map(async (c): Promise<TreeWrite | null> => {
        const existing = await entryAt(base, c.path);
        if (c.content === null) {
          // Deleting what is not there is a no-op, as in the git store.
          return existing?.type === "blob" ? { path: c.path, mode: existing.mode, type: "blob", sha: null } : null;
        }
        const mode = existing?.type === "blob" ? existing.mode : "100644";
        const text = inlineText(c.content);
        if (text !== null) return { path: c.path, mode, type: "blob", content: text };
        const created = (await repoCall("POST", "/git/blobs", { content: toBase64(c.content), encoding: "base64" })).body as { sha: string };
        return { path: c.path, mode, type: "blob", sha: created.sha };
      }),
    );
    const entries = written.filter((e): e is TreeWrite => e !== null);
    if (entries.length === 0) return;
    const tree = ((await repoCall("POST", "/git/trees", { base_tree: base, tree: entries })).body as { sha: string }).sha;
    if (tree === base) return; // nothing actually changed
    const who = { name: author.name, email: author.email, date: new Date().toISOString() };
    const created = (await repoCall("POST", "/git/commits", { message, tree, parents: [head], author: who, committer: who })).body as { sha: string };
    commitTrees.set(created.sha, tree);
    keep("commit", created.sha, tree);
    try {
      await repoCall("PATCH", `/git/refs/heads/${refPath(branch)}`, { sha: created.sha, force: false });
      record(branch, created.sha);
    } catch (error) {
      known.delete(branch);
      if (refusedByRule(error)) throw new StoreConflictError(protectedMessage(branch), { cause: error });
      if (error instanceof GithubApiError && (error.status === 422 || error.status === 409)) {
        const conflict = new StoreConflictError(`${branch} moved while Outboard was writing to it; nothing was saved. Try again.`, { cause: error });
        moved.add(conflict);
        throw conflict;
      }
      throw error;
    }
  };

  const branches = async (prefix: string): Promise<string[]> => {
    const heads = refTtl > 0 ? await allHeads() : null;
    if (heads) {
      const names = new Set([...heads.keys()].filter((name) => name.startsWith(prefix)));
      // What this store made or removed since the listing.
      for (const [name, k] of known) if (name.startsWith(prefix) && Date.now() - k.at < refTtl) k.sha ? names.add(name) : names.delete(name);
      return [...names].sort();
    }
    if (refTtl <= 0) {
      const refs = await getAll<{ ref: string }>(`/git/matching-refs/heads/${refPath(prefix)}`);
      return refs
        .map((r) => r.ref.replace(/^refs\/heads\//, ""))
        .filter((name) => name.startsWith(prefix))
        .sort();
    }
    const names = new Set([...(await headsUnder(prefix)).keys()].filter((name) => name.startsWith(prefix)));
    for (const [name, k] of known) if (name.startsWith(prefix) && Date.now() - k.at < refTtl) k.sha ? names.add(name) : names.delete(name);
    return [...names].sort();
  };

  const createBranch = async (name: string, from: string): Promise<void> => {
    await serialised(lockKey, async () => {
      const sha = await resolve(from, true);
      if (!sha) throw new Error(`There is no branch ${from} on ${options.owner}/${options.repo}.`);
      await repoCall("POST", "/git/refs", { ref: `refs/heads/${name}`, sha });
      record(name, sha);
    });
  };

  // -- comparing and merging ------------------------------------------------------------
  // The compare endpoint lists at most 300 files and 250 commits: a draft past
  // either is beyond what one release should hold, and the lists stop there.
  // Two commits compare the same way forever: kept by their shas.
  const compared = new Lru<string, { p: Promise<GhCompare>; value?: GhCompare }>(64);
  const compare = async (base: string, head: string): Promise<GhCompare> => {
    const [b, h] = await Promise.all([resolve(base), resolve(head)]);
    const key = b && h ? `${b}...${h}` : null;
    const hit = key ? compared.get(key) : undefined;
    if (hit?.value) return hit.value;
    return joinOrStart(hit?.p, () => {
      const entry: { p: Promise<GhCompare>; value?: GhCompare } = { p: Promise.resolve(null as never) };
      entry.p = (async () => {
        const res = await get<GhCompare>(key ? `/compare/${key}` : `/compare/${refPath(base)}...${refPath(head)}`);
        if (!res) throw new Error(`GitHub cannot compare ${base} with ${head} on ${options.owner}/${options.repo}.`);
        return (entry.value = res);
      })();
      if (key) {
        compared.set(key, entry);
        entry.p.catch(() => compared.get(key) === entry && compared.delete(key));
      }
      return entry.p;
    });
  };

  const mergeBase = async (base: string, head: string): Promise<string> => (await compare(base, head)).merge_base_commit.sha;

  const changes = async (base: string, head: string): Promise<ChangedFile[]> => {
    const out = new Map<string, ChangedFile["status"]>();
    for (const f of (await compare(base, head)).files ?? []) {
      if (f.status === "added" || f.status === "copied") out.set(f.filename, "added");
      else if (f.status === "removed") out.set(f.filename, "deleted");
      else if (f.status === "renamed") {
        if (f.previous_filename && !out.has(f.previous_filename)) out.set(f.previous_filename, "deleted");
        out.set(f.filename, "added");
      } else if (f.status !== "unchanged") out.set(f.filename, "modified");
    }
    return [...out]
      .map(([path, status]) => ({ path, status }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  };

  const commitPaths = new Lru<string, string[]>(512);
  const pathsOf = async (sha: string): Promise<string[]> => {
    const hit = commitPaths.get(sha);
    if (hit) return hit;
    const c = await get<{ files?: GhCommitFile[] }>(`/commits/${sha}`);
    const paths = new Set<string>();
    for (const f of c?.files ?? []) {
      paths.add(f.filename);
      if (f.previous_filename) paths.add(f.previous_filename);
    }
    const sorted = [...paths].sort();
    commitPaths.set(sha, sorted);
    return sorted;
  };

  const log = async (base: string, head: string, opts?: { paths?: boolean }): Promise<StoreLogEntry[]> => {
    const { commits } = await compare(base, head);
    // The compare's commits carry no file lists: one GET per commit, for the
    // newest LOG_PATHS_CAP of them (older ones list no paths), a few at a time.
    const withPaths = new Set(opts?.paths === false ? [] : commits.slice(-LOG_PATHS_CAP).map((c) => c.sha));
    const paths = new Map<string, string[]>();
    const queue = [...withPaths];
    await Promise.all(
      Array.from({ length: Math.min(6, queue.length) }, async () => {
        for (let sha = queue.shift(); sha; sha = queue.shift()) paths.set(sha, await pathsOf(sha));
      }),
    );
    return commits.map((c) => ({
      sha: c.sha,
      subject: c.commit.message.split("\n")[0]!,
      author: { name: c.commit.author?.name ?? "", email: c.commit.author?.email ?? "" },
      at: c.commit.author?.date ? new Date(c.commit.author.date).toISOString() : "",
      paths: paths.get(c.sha) ?? [],
    }));
  };

  const conflictMessage = (from: string, into: string) => `${from} and ${into} both changed the same lines; nothing was published. Bring ${into} into ${from}, settle the difference, then try again.`;

  const merge = async (from: string, into: string, message: string, author: StoreAuthor): Promise<void> => {
    // The merges endpoint commits as the token's identity; the person rides
    // along as a co-author trailer, which GitHub shows on the commit.
    const body = `${message}\n\nCo-authored-by: ${author.name} <${author.email}>`;
    await serialised(lockKey, async () => {
      try {
        await repoCall("POST", "/merges", { base: into, head: from, commit_message: body });
        forgetHeads();
      } catch (error) {
        if (refusedByRule(error)) throw new StoreConflictError(protectedMessage(into), { cause: error });
        if (error instanceof GithubApiError && error.status === 409) throw new StoreConflictError(conflictMessage(from, into), { cause: error });
        throw error;
      }
    });
  };

  // -- undoing a publish ----------------------------------------------------------
  // The merge that published `branch` into `live`: the first commit `live`
  // has past the branch's tip whose second parent is that tip.
  const findPublish = async (branch: string, live: string): Promise<{ merge: string; before: string } | null> => {
    const tip = await resolve(branch, true);
    if (!tip) return null;
    const { commits } = await compare(tip, live);
    const hit = commits.find((c) => c.parents?.[1]?.sha === tip);
    return hit ? { merge: hit.sha, before: hit.parents![0]!.sha } : null;
  };

  // GitHub has no revert: theirs is a commit on `from` holding `to`'s tree
  // (the kept folders as `from` has them), merged into `onto` — the merge's
  // base is `from`, so the three-way takes back from→to and nothing else.
  const apply = async (onto: string, from: string, to: string, keep: string[], message: string, author: StoreAuthor): Promise<void> => {
    await serialised(lockKey, async () => {
      const [f, t] = await Promise.all([resolve(from, true), resolve(to, true)]);
      if (!f || !t) throw new Error(`GitHub could not find ${!f ? from : to} on ${options.owner}/${options.repo}.`);
      const [fTree, tTree] = await Promise.all([commitTree(f), commitTree(t)]);
      if (!fTree || !tTree) throw new Error(`GitHub could not read ${!fTree ? from : to}.`);
      const entries: { path: string; mode: string; type: "tree"; sha: string | null }[] = [];
      for (const dir of keep.map((d) => d.replace(/\/+$/, ""))) {
        const [was, is] = await Promise.all([entryAt(fTree, dir), entryAt(tTree, dir)]);
        const keepSha = was?.type === "tree" ? was.sha : null;
        const toSha = is?.type === "tree" ? is.sha : null;
        if (keepSha !== toSha) entries.push({ path: dir, mode: "040000", type: "tree", sha: keepSha });
      }
      const tree = entries.length > 0 ? ((await repoCall("POST", "/git/trees", { base_tree: tTree, tree: entries })).body as { sha: string }).sha : tTree;
      if (tree === fTree) return; // nothing to take back
      const who = { name: author.name, email: author.email, date: new Date().toISOString() };
      const theirs = ((await repoCall("POST", "/git/commits", { message, tree, parents: [f], author: who, committer: who })).body as { sha: string }).sha;
      commitTrees.set(theirs, tree);
      const body = `${message}\n\nCo-authored-by: ${author.name} <${author.email}>`;
      try {
        await repoCall("POST", "/merges", { base: onto, head: theirs, commit_message: body });
        forgetHeads();
      } catch (error) {
        if (refusedByRule(error)) throw new StoreConflictError(protectedMessage(onto), { cause: error });
        if (error instanceof GithubApiError && error.status === 409) throw new StoreConflictError(`A later change edited the same lines, so the undo can’t be made on its own.`, { cause: error });
        throw error;
      }
    });
  };

  // -- proposals (pull requests) ---------------------------------------------------------
  const toProposal = (pr: GhPull): Proposal => ({
    number: pr.number,
    url: pr.html_url,
    state: pr.merged_at ? "merged" : pr.state === "open" ? "open" : "closed",
    draft: pr.draft ?? false,
  });

  const proposals: GithubStore["proposals"] = {
    async find(head) {
      const q = `/pulls?state=all&sort=created&direction=desc&per_page=10&head=${encodeURIComponent(`${options.owner}:${head}`)}`;
      const list = (await get<GhPull[]>(q)) ?? [];
      return list.length > 0 ? toProposal(list[0]!) : null;
    },
    async open(head, base, title, body) {
      try {
        return toProposal((await repoCall("POST", "/pulls", { title, head, base, body, draft: true })).body as GhPull);
      } catch (error) {
        // Draft pull requests need a plan that has them; open a plain one.
        if (error instanceof GithubApiError && error.status === 422 && /draft/i.test(JSON.stringify(error.body ?? ""))) {
          return toProposal((await repoCall("POST", "/pulls", { title, head, base, body })).body as GhPull);
        }
        throw error;
      }
    },
    async merge(number, message) {
      const pr = (await repoCall("GET", `/pulls/${number}`)).body as GhPull;
      if (pr.draft) {
        const res = await call("POST", graphqlUrl, {
          query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
          variables: { id: pr.node_id },
        });
        const errors = (res.body as { errors?: { message: string }[] } | null)?.errors;
        if (errors && errors.length > 0) throw new GithubApiError(`GitHub could not mark #${number} ready for review: ${errors.map((e) => e.message).join("; ")}`, res.status, res.body);
      }
      try {
        await repoCall("PUT", `/pulls/${number}/merge`, { merge_method: "merge", commit_title: message });
        forgetHeads();
      } catch (error) {
        if (error instanceof GithubApiError && (error.status === 405 || error.status === 409)) {
          throw new StoreConflictError(describe(error.status, error.body), { cause: error });
        }
        throw error;
      }
    },
    async close(number) {
      await repoCall("PATCH", `/pulls/${number}`, { state: "closed" });
    },
  };

  // -- previews -----------------------------------------------------------
  // A host that builds branches (Vercel, Netlify, Cloudflare Pages …) reports
  // each build to GitHub as a deployment of a commit, and a successful status
  // carries the address the build answers at. A branch's preview is its head
  // commit's build once that has finished, else the newest finished build
  // among its last few commits. Kept ten seconds: sessions ask often.
  const previews = new Map<string, { at: number; value: Promise<Preview | null> }>();
  const previewCheck = options.previewCheck ?? /cloudflare|workers/i;
  const previewBuild = options.previewBuild ?? "/outboard/api/build";
  const ignore = options.previewIgnore ?? [];
  // The commit a preview found by address serves, as it says itself,
  // and whether it renders its content on request; null
  // when nothing answers there, or not with a commit.
  async function serving(address: string): Promise<{ commit: string; onRequest: boolean } | null> {
    try {
      const res = await doFetch(`${address}${previewBuild}`, { headers: { Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const body = (await res.json()) as { commit?: unknown; onRequest?: unknown };
      return typeof body.commit === "string" && COMMIT_SHA.test(body.commit) ? { commit: body.commit, onRequest: body.onRequest === true } : null;
    } catch {
      return null;
    }
  }
  /** Whether a change since a preview's build leaves it current: Outboard's
   *  own files build nothing; on a build that renders on request,
   *  the corpus's words show as they are now — never its assets,
   *  which are the build's files. */
  const keepsCurrent = (path: string, onRequest: boolean): boolean => {
    if (ignore.some((dir) => keptPath(dir, path))) return true;
    if (!onRequest) return false;
    const corpus = options.previewContent?.();
    if (corpus === null || corpus === undefined) return false;
    const prefix = corpus === "" ? "" : `${corpus.replace(/^\/+|\/+$/g, "")}/`;
    return path.startsWith(prefix) && /\.(json|md)$/.test(path) && !path.startsWith(`${prefix}assets/`);
  };
  async function build(sha: string, branch: string): Promise<{ state: Preview["state"]; url: string | null; details?: string } | null> {
    // A host with an address pattern: its builds are check runs, and a
    // finished one answers at the branch's alias.
    if (options.previewUrl) {
      // A token that can't read checks (a fine-grained one has no such
      // permission) learns nothing here; the preview's own answer stands.
      let all: GhCheckRun[];
      try {
        all = (await get<{ check_runs: GhCheckRun[] }>(`/commits/${sha}/check-runs?per_page=50`))?.check_runs ?? [];
      } catch (error) {
        if (error instanceof GithubApiError && error.status === 403) return null;
        throw error;
      }
      const runs = all.filter((r) => previewCheck.test(r.name) || previewCheck.test(r.app?.slug ?? "") || previewCheck.test(r.app?.name ?? ""));
      if (runs.length === 0) return null;
      if (runs.some((r) => r.status !== "completed")) return { state: "building", url: null };
      if (runs.some((r) => r.conclusion === "success")) return { state: "ready", url: await previewAddress(options.previewUrl, branch) };
      const details = runs.find((r) => r.conclusion !== "success" && r.details_url)?.details_url;
      return { state: "failed", url: null, ...(details ? { details } : {}) };
    }
    for (const d of (await get<GhDeployment[]>(`/deployments?sha=${sha}&per_page=5`)) ?? []) {
      const [status] = (await get<GhDeploymentStatus[]>(`/deployments/${d.id}/statuses?per_page=1`)) ?? [];
      if (!status || status.state === "queued" || status.state === "pending" || status.state === "in_progress") return { state: "building", url: null };
      if (status.state === "failure" || status.state === "error") return { state: "failed", url: null };
      // A superseded build still answers; one with no address is no preview.
      if (status.environment_url) return { state: "ready", url: status.environment_url };
    }
    return null;
  }
  // -- a publish's build ---------------------------------------------------
  // How the host built one commit, timed: its check runs (a host with an
  // address pattern) or its deployment's statuses, whichever it reports.
  async function timed(sha: string): Promise<{ state: CommitBuild["state"]; startedAt: string | null; tookMs: number | null } | null> {
    let runs: GhCheckRun[] = [];
    try {
      runs = ((await get<{ check_runs: GhCheckRun[] }>(`/commits/${sha}/check-runs?per_page=50`))?.check_runs ?? []).filter((r) => previewCheck.test(r.name) || previewCheck.test(r.app?.slug ?? "") || previewCheck.test(r.app?.name ?? ""));
    } catch (error) {
      if (!(error instanceof GithubApiError && error.status === 403)) throw error;
    }
    if (runs.length > 0) {
      const startedAt = runs.map((r) => r.started_at).filter((t): t is string => !!t).sort()[0] ?? null;
      if (runs.some((r) => r.status !== "completed")) return { state: "building", startedAt, tookMs: null };
      const ended = runs.map((r) => r.completed_at).filter((t): t is string => !!t).sort().at(-1);
      const tookMs = startedAt && ended ? Date.parse(ended) - Date.parse(startedAt) : null;
      return { state: runs.some((r) => r.conclusion === "success") ? "ready" : "failed", startedAt, tookMs };
    }
    const [d] = (await get<GhDeployment[]>(`/deployments?sha=${sha}&per_page=1`)) ?? [];
    if (!d) return null;
    const [status] = (await get<GhDeploymentStatus[]>(`/deployments/${d.id}/statuses?per_page=1`)) ?? [];
    const startedAt = d.created_at ?? null;
    if (!status || status.state === "queued" || status.state === "pending" || status.state === "in_progress") return { state: "building", startedAt, tookMs: null };
    const tookMs = startedAt && status.created_at ? Date.parse(status.created_at) - Date.parse(startedAt) : null;
    return { state: status.state === "failure" || status.state === "error" ? "failed" : "ready", startedAt, tookMs };
  }
  // How long the branch's last finished build took, kept ten minutes: the
  // progress a publish shows is measured against it.
  const usual = new Map<string, { at: number; ms: number | null }>();
  async function usualMs(branch: string, besides: string): Promise<number | null> {
    const kept = usual.get(branch);
    if (kept && Date.now() - kept.at < 600_000) return kept.ms;
    let ms: number | null = null;
    const recent = ((await get<{ sha: string }[]>(`/commits?sha=${encodeURIComponent(branch)}&per_page=6`)) ?? []).map((c) => c.sha).filter((sha) => sha !== besides);
    for (const sha of recent) {
      const t = await timed(sha).catch(() => null);
      if (t?.tookMs && t.tookMs > 0) {
        ms = t.tookMs;
        break;
      }
    }
    usual.set(branch, { at: Date.now(), ms });
    return ms;
  }
  async function commitBuild(sha: string, branch: string): Promise<CommitBuild | null> {
    const own = await timed(sha);
    if (!own) return null;
    const typicalMs = own.state === "building" ? await usualMs(branch, sha).catch(() => null) : null;
    return { state: own.state, startedAt: own.startedAt, ...(typicalMs ? { typicalMs } : {}) };
  }

  const releases = options.previewUrl && options.releaseUrl ? releaseAddresses(options.previewUrl, options.releaseUrl) : null;
  /** A preview as people are given it: at the release's own address. */
  const named = (found: Preview | null): Preview | null => {
    const open = found?.url && releases ? releases.open(new URL(found.url).origin) : null;
    return found && open ? { ...found, url: open, reads: found.url! } : found;
  };
  const preview = (branch: string): Promise<Preview | null> => {
    const kept = previews.get(branch);
    // Another request's look may never finish if it was cancelled.
    return (kept && Date.now() - kept.at < 10_000 ? joinOrStart(kept.value, () => look(branch)) : look(branch)).then(named);
  };
  // -- why a build failed ---------------------------------------------------
  // GitHub says that a build failed and links to the host's page for it;
  // the output is the host's to give, to a token the owner added. Kept by
  // build, since a failed build's output never changes.
  const failed = new Map<string, string | null>();
  const logs = new Map<string, Promise<string | null>>();
  const buildLog = async (branch: string): Promise<string | null> => {
    const token = options.cloudflareToken;
    if (!token) return null;
    if ((await preview(branch).catch(() => null))?.state !== "failed") return null;
    const details = failed.get(branch);
    if (!details) return null;
    let log = logs.get(details);
    if (!log) {
      if (logs.size > 50) logs.clear();
      log = cloudflareBuildLog(details, token, doFetch);
      logs.set(details, log);
    }
    return log;
  };
  const look = (branch: string): Promise<Preview | null> => {
    const now = Date.now();
    const value = (async (): Promise<Preview | null> => {
      const head = await resolve(branch);
      if (!head) return null;
      // A preview found by address says which commit it serves.
      const address = options.previewUrl ? await previewAddress(options.previewUrl, branch) : null;
      const seen = address ? await serving(address) : null;
      const served = seen?.commit ?? null;
      if (address && served === head) return { url: address, current: true, state: "ready" };
      // Everything since is Outboard's own files, which build nothing,
      // or content a build that renders on request shows as it is.
      if (address && seen && (ignore.length > 0 || seen.onRequest) && (await changes(seen.commit, head).catch(() => null))?.every((f) => keepsCurrent(f.path, seen.onRequest))) return { url: address, current: true, state: "ready" };
      const own = await build(head, branch);
      failed.set(branch, own?.state === "failed" ? (own.details ?? null) : null);
      // It serves an older one: the head's build is under way, or failed.
      // A head of Outboard's own files builds nothing: the newest commit that
      // did build says, so a failed build never reads as building.
      if (address && served) {
        let state = own?.state;
        if (!state) {
          const recent = ((await get<{ sha: string }[]>(`/commits?sha=${encodeURIComponent(branch)}&per_page=10`)) ?? []).map((c) => c.sha).filter((sha) => sha !== head && sha !== served);
          for (const sha of recent) {
            const earlier = await build(sha, branch);
            if (earlier) {
              state = earlier.state;
              if (earlier.state === "failed") failed.set(branch, earlier.details ?? null);
              break;
            }
          }
        }
        return { url: address, current: false, state: state && state !== "ready" ? state : "building" };
      }
      if (own?.url) return { url: own.url, current: true, state: "ready" };
      const recent = ((await get<{ sha: string }[]>(`/commits?sha=${encodeURIComponent(branch)}&per_page=6`)) ?? []).map((c) => c.sha).filter((sha) => sha !== head);
      // A head that built nothing takes the state of the newest commit that did.
      let state = own?.state;
      for (const sha of recent) {
        const earlier = await build(sha, branch);
        if (!state && earlier?.state === "failed") failed.set(branch, earlier.details ?? null);
        state ??= earlier?.state;
        if (earlier?.url) return { url: earlier.url, current: false, state: state === "ready" ? "none" : (state ?? "none") };
      }
      return own ? { url: null, current: false, state: own.state } : null;
    })();
    previews.set(branch, { at: now, value });
    value.catch(() => previews.get(branch)?.value === value && previews.delete(branch));
    return value;
  };

  return {
    async currentBranch() {
      return options.branch ?? repoDefaultBranch();
    },
    async defaultBranch() {
      return options.defaultBranch ?? repoDefaultBranch();
    },
    read,
    prefetch,
    prefetchAcross,
    list,
    tree,
    ids,
    version,
    head: (branch: string, opts?: { fresh?: boolean }) => resolve(branch, opts?.fresh),
    commit,
    branches,
    createBranch,
    mergeBase,
    changes,
    log,
    merge,
    findPublish,
    apply,
    preview,
    build: commitBuild,
    buildLog,
    proposals,
  };
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Two commits are the same person's when their emails match. */
function sameAuthor(a: StoreAuthor, b: StoreAuthor): boolean {
  return a.email.toLowerCase() === b.email.toLowerCase() && a.name === b.name;
}

/** Several commit messages as one: their subjects on the first line, so
 *  each thread they name (`#n`) is still named there, then any bodies. */
export function joinMessages(messages: string[]): string {
  if (messages.length === 1) return messages[0]!;
  const subjects = messages.map((m) => m.split("\n")[0]!.trim()).filter(Boolean);
  const bodies = messages.map((m) => m.split("\n").slice(1).join("\n").trim()).filter(Boolean);
  return [[...new Set(subjects)].join("; "), ...bodies].join("\n\n");
}

/** A file GitHub can take as text inside a tree request: UTF-8, no NULs, under 512 KB. Anything else is a blob of its own. */
export function inlineText(bytes: Uint8Array): string | null {
  if (bytes.length > 512 * 1024 || bytes.includes(0)) return null;
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

/** Git's id for a file's bytes: the SHA-1 of `blob <length>\0` and the
 *  bytes, as the tree names it, so a file read can be checked against a
 *  tree without reading the file again. */
export async function blobId(bytes: Uint8Array): Promise<Uint8Array> {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-1", all))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return new TextEncoder().encode(hex);
}
