// The store-backed half of Outboard: settings, threads and releases read and
// written by branch. The HTTP routes and the MCP tools both sit on this, so a
// person and an agent change a thread the same way.

import { aliasesKey, renameInRelease, renameInThread, renameMentions } from "./handles.js";
import { agentHandles, AVATAR_FILE, DEFAULT_PROMPTS, handleAliases, normalizeConfig, normalizeUsers, parseJson, patchAgentKeys, patchConfig, patchMe, patchSignIn, patchUsers, PROMPT_IDS, promptFor, toJsonBytes, type SettingsPatch } from "./config.js";
import { revertPart } from "./changes.js";
import { isHue, pickHue, slugHue } from "./hues.js";
import { DirtyTreeError, JOIN_MS, serialised, StoreConflictError, type ChangedFile, type RepoStore, type StoreAuthor, type StoreChange } from "./store.js";
import { arrange, commitMessages, isChat, isScope, nextNumber } from "./threads.js";
import { applyOps, describeOps, normalizeStructure, serializeStructure, type Structure, type StructureOp } from "./structure.js";
import type { AgentConfig, OutboardConfig, EditableSettings, EndedSession, NotificationKind, Passkey, PromptId, PublishStep, UserEntry, Release, ReleasePage, Thread, User } from "./types.js";
import { ownPath } from "./own.js";

export type { ReleasePage } from "./types.js";

export const RELEASE_PREFIX = "outboard/";
/** General updates' standing draft on a hosted store: its edits
 *  collect here and publish into the live branch, as a release's do. */
export const GENERAL_BRANCH = `${RELEASE_PREFIX}general`;
/** Commits that can leave a draft with nothing: a discard, or its
 *  changes moved into a release (`commitMessages` › discard, discardPart, moveOut). */
const EMPTIES = /^(Discard |Move (the change to .+ |changes )into )/;
export const GENERAL_NAME = "General updates";

/** The most General updates publishes `releases/main.json` remembers. */
const MAX_PUBLISHES = 500;

/** The most pages one release keeps by hand. */
const MAX_PAGES = 200;

/** A page path as a release keeps it: `/pricing`, no query, hash or trailing slash; null for anything else. */
export function pagePathOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.trim().split(/[?#]/)[0]!;
  try {
    if (/^https?:\/\//i.test(p)) p = new URL(p).pathname;
  } catch {
    return null;
  }
  if (!p.startsWith("/") || p.startsWith("//") || p.length > 300 || /[\s<>"\\]/.test(p)) return null;
  p = p.replace(/\/+$/, "");
  return p === "" ? "/" : p;
}

function withoutOrder(release: Release): Release {
  const { order: _, ...rest } = release;
  return rest;
}

function cleanPages(list: unknown[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const p = pagePathOf(raw);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface Settings {
  config: OutboardConfig;
  users: User[];
}

export interface ActiveScope {
  scope: string;
  release: Release | null;
}

export function agentAuthor(agent: AgentConfig): StoreAuthor {
  return { name: agent.name, email: `${agent.id}@outboard.local` };
}

export function userAuthor(user: User): StoreAuthor {
  return { name: user.name, email: user.email };
}

/** "Q1 launch" → "q1-launch". */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug === "" ? "release" : slug;
}

function userEntry(u: User): UserEntry {
  return { email: u.email, name: u.name, handle: u.handle, role: u.role, ...(u.avatar ? { avatar: u.avatar } : {}), ...(u.passkeys?.length ? { passkeys: u.passkeys.length } : {}), ...(u.formerly?.length ? { formerly: u.formerly } : {}) };
}

/** Settings' names for the prompts, in commit messages. */
const PROMPT_NAMES: Record<PromptId, string> = { qa: "QA", qaDescription: "QA description", tagging: "Tagging", rewrites: "Suggested rewrites" };

export interface ServiceOptions {
  store: RepoStore;
  /** Outboard's directory, repo-relative, e.g. `outboard`. */
  root: string;
  site?: Partial<OutboardConfig["site"]>;
}

/** A commit refused because it touches the site's own code for Outboard. */
export class SiteModsWriteError extends Error {}

const guarded = new WeakSet<RepoStore>();

/** Nothing Outboard commits — a person's edit, an agent's run, a discard or a move — may
 *  touch `<root>/mods/`: the code the overlay runs is what the site's developers put in
 *  their repository, never what reached Outboard. Guarded on the store, the one
 *  way every write goes. A publish merges a branch and commits nothing of its own. */
export function guardSiteMods(store: RepoStore, root: string): RepoStore {
  if (guarded.has(store)) return store;
  const dir = `${root.replace(/^\/+|\/+$/g, "")}/mods/`.toLowerCase();
  const commit = store.commit.bind(store);
  store.commit = (branch, changes, message, author) => {
    const hit = changes.find((c) => c.path.replace(/^\/+/, "").toLowerCase().startsWith(dir));
    if (hit) return Promise.reject(new SiteModsWriteError(`${hit.path} is the site's own code for Outboard, changed in the repository, not through Outboard.`));
    return commit(branch, changes, message, author);
  };
  guarded.add(store);
  return store;
}

export class OutboardService {
  readonly store: RepoStore;
  readonly root: string;
  private site: Partial<OutboardConfig["site"]> | undefined;
  private cache = new Map<string, { version: string; threads: Thread[] }>();
  /** Thread files parsed, by content id: the same bytes parse the same on any branch. */
  private parsed = new Map<string, Thread | null>();
  /** For a store that cannot switch branches: the active scope, in memory. */
  private pinnedScope: string | null = null;
  /** Former handles → current, from the last read of users.json. */
  private aliases: Map<string, string> | null = null;
  /** Told of every thread this service writes, after the commit: how a
   *  task's trigger hears of an agent finishing or a new comment. */
  onWritten: ((thread: Thread) => void) | null = null;

  constructor(opts: ServiceOptions) {
    this.root = opts.root.replace(/^\/+|\/+$/g, "");
    this.store = guardSiteMods(opts.store, this.root);
    this.site = opts.site;
  }

  private path(...parts: string[]): string {
    return [this.root, ...parts].join("/");
  }

  // -- settings ---------------------------------------------------------------

  /** A setting file, or null when there is none. A store that can't be read
   *  throws: read as "no users", it signed everyone out and sent no sign-in
   *  link, with nothing said. */
  private async readSetting(name: string): Promise<unknown> {
    const current = await this.store.currentBranch();
    const here = await this.store.read(current, this.path(name));
    if (here !== null) return parseJson(here);
    const home = await this.store.defaultBranch();
    if (home === current) return null;
    return parseJson(await this.store.read(home, this.path(name)));
  }

  async settings(): Promise<Settings> {
    // Both files at once: every request waits on this.
    const [rawConfig, rawUsers] = await Promise.all([this.readSetting("outboard.json"), this.readSetting("users.json")]);
    const config = normalizeConfig(rawConfig, this.site);
    if (this.site?.url && !config.site.url) config.site.url = this.site.url;
    const users = normalizeUsers(rawUsers, config.agents);
    this.aliases = handleAliases(users, config.agents);
    return { config: currentHandles(config, this.aliases), users };
  }

  /** Former handles → current: every read of a thread or a release goes through them. */
  private async handleAliases(): Promise<Map<string, string>> {
    if (this.aliases === null) await this.settings().catch(() => undefined);
    return this.aliases ?? new Map();
  }

  /** What Settings shows and edits: the agents, whole, and each
   *  prompt's words with Outboard's own beside them. */
  async editableSettings(config?: OutboardConfig): Promise<EditableSettings> {
    const c = config ?? (await this.settings()).config;
    return {
      agents: c.agents,
      prompts: Object.fromEntries(PROMPT_IDS.map((id) => [id, { value: promptFor(c, id), default: DEFAULT_PROMPTS[id], custom: c.prompts?.[id] !== undefined }])) as EditableSettings["prompts"],
      theme: c.theme ?? {},
      tasks: c.tasks ?? [],
      siteSettings: c.siteSettings ?? {},
    };
  }

  /** A change from Settings: one commit to outboard.json, on the branch Outboard
   *  reads it from (the deployment's; locally, the checked-out one). */
  async saveSettings(patch: SettingsPatch, people: readonly string[], author: StoreAuthor, pictures: ReadonlyMap<string, { bytes: Uint8Array; type: "webp" | "png" }> = new Map(), by?: string): Promise<EditableSettings> {
    const what = [patch.agents !== undefined ? "agents" : null, ...Object.keys(patch.prompts ?? {}).map((id) => `${PROMPT_NAMES[id as PromptId] ?? id} prompt`), patch.theme !== undefined ? "theme" : null, patch.tasks !== undefined ? "tasks" : null, ...(isObject(patch.siteSettings) ? Object.keys(patch.siteSettings).map((id) => `${id} settings`) : [])].filter(Boolean).join(" and ");
    // An agent's new picture: named by its handle and content, as a
    // person's is, and written under avatars/ in the same commit.
    const files: { name: string; bytes: Uint8Array }[] = [];
    if (pictures.size && Array.isArray(patch.agents)) {
      const named = new Map<string, string>();
      for (const [id, pic] of pictures) {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", pic.bytes as Uint8Array<ArrayBuffer>));
        const name = `${id}-${Array.from(digest.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("")}.${pic.type}`;
        named.set(id, name);
        files.push({ name: `avatars/${name}`, bytes: pic.bytes });
      }
      patch = { ...patch, agents: patch.agents.map((a) => (typeof a === "object" && a !== null && named.has(String((a as { id?: unknown }).id ?? "").trim().toLowerCase()) ? { ...a, avatar: named.get(String((a as { id?: unknown }).id).trim().toLowerCase()) } : a)) };
    }
    const raw = await this.writeSetting(
      "outboard.json",
      (raw) => {
        const r = patchConfig(raw, patch, people, by ? { by } : {});
        return r.ok ? { ...r, also: [...files, ...(r.also ?? [])] } : r;
      },
      commitMessages.settings(what || "settings"),
      author,
    );
    // A renamed agent: every thread reads its new handle from the next read on.
    if (patch.agents !== undefined) this.aliases = null;
    return this.editableSettings(normalizeConfig(raw, this.site));
  }

  /** Change a setting file where Outboard reads it — the deployment's branch,
   *  locally the checked-out one — in one commit, with any files beside it
   *  (`also`: paths under Outboard's root, null to delete). */
  private async writeSetting(name: string, change: (raw: unknown) => { ok: true; raw: Record<string, unknown>; also?: { name: string; bytes: Uint8Array | null }[] } | { ok: false; error: string }, message: string | (() => string), author: StoreAuthor): Promise<Record<string, unknown>> {
    return serialised(`outboard:${this.root}:settings`, async () => {
      const branch = await this.store.currentBranch();
      const file = this.path(name);
      const here = await this.store.read(branch, file);
      const raw = here !== null ? parseJson(here) : parseJson(await this.store.read(await this.store.defaultBranch(), file));
      const result = change(raw);
      if (!result.ok) throw new HttpError(400, result.error);
      const also = (result.also ?? []).map((f) => ({ path: this.path(f.name), content: f.bytes }));
      await this.store.commit(branch, [{ path: file, content: toJsonBytes(result.raw) }, ...also], typeof message === "string" ? message : message(), author);
      return result.raw;
    });
  }

  // -- the Content panel's arrangement ------------------------------------

  /** How people arranged the Content panel: hand-made folders and dragged orders. */
  async structure(): Promise<Structure> {
    return normalizeStructure(await this.readSetting("structure.json"));
  }

  /** Apply arranging operations to the file as it stands, one commit as the person. */
  async arrange(ops: StructureOp[], author: StoreAuthor): Promise<Structure> {
    let message = "";
    const raw = await this.writeSetting(
      "structure.json",
      (raw) => {
        const was = normalizeStructure(raw);
        message = describeOps(was, ops);
        return { ok: true, raw: serializeStructure(applyOps(was, ops)) };
      },
      () => commitMessages.structure(message),
      author,
    );
    return normalizeStructure(raw);
  }

  // -- people -------------------------------------------------------------

  /** Everyone who can sign in, as the Users page edits them. */
  async userEntries(): Promise<UserEntry[]> {
    const { users } = await this.settings();
    return users.map(userEntry);
  }

  /** The first person on a deployment nobody can sign in to yet: users.json
   *  gets them with a role that manages Outboard, and outboard.json the
   *  site's address when `siteUrl` is given. Refused once users.json holds
   *  anyone, checked as it is written, so two claims can't both land. */
  async claim(person: { email: string; name: string; handle: string }, siteUrl: string | null): Promise<void> {
    const { config } = await this.settings();
    const role = config.roles.admin?.manage ? "admin" : Object.keys(config.roles).find((id) => config.roles[id]?.manage);
    if (!role) throw new HttpError(409, "No role in outboard.json can manage Outboard, so nobody can be its first admin.");
    const author = { name: person.name, email: person.email };
    await this.writeSetting(
      "users.json",
      (raw) => {
        const there = raw !== null && typeof raw === "object" && Array.isArray((raw as { users?: unknown }).users) ? (raw as { users: unknown[] }).users.length : 0;
        if (there > 0) return { ok: false, error: "This site is already set up. Ask its admin for a sign-in link." };
        return patchUsers(raw, [{ ...person, role }], config);
      },
      commitMessages.settings("people"),
      author,
    );
    if (siteUrl) {
      await this.writeSetting(
        "outboard.json",
        (raw) => {
          const file: Record<string, unknown> = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : { $schema: "outboard/v0.1" };
          const site = file.site !== null && typeof file.site === "object" && !Array.isArray(file.site) ? (file.site as Record<string, unknown>) : {};
          file.site = { ...site, url: siteUrl };
          return { ok: true, raw: file };
        },
        commitMessages.settings("the site’s address"),
        author,
      );
    }
  }

  /** The Users page's list, saved: one commit to users.json as the admin. */
  async saveUsers(list: unknown, author: StoreAuthor): Promise<UserEntry[]> {
    const { config } = await this.settings();
    const raw = await this.writeSetting("users.json", (raw) => patchUsers(raw, list, config), commitMessages.settings("people"), author);
    const users = normalizeUsers(raw, config.agents);
    this.aliases = handleAliases(users, config.agents);
    return users.map(userEntry);
  }

  /** A person's own name or picture: users.json, and the picture under
   *  `avatars/` — the old one goes in the same commit. */
  async saveMe(user: User, change: { name?: string; handle?: string; picture?: { bytes: Uint8Array; type: "webp" | "png" } | null; muted?: NotificationKind[]; theme?: string | null; themeSettings?: Record<string, Record<string, string>> }, author: StoreAuthor): Promise<User> {
    const handle = change.handle !== undefined && change.handle !== user.handle ? change.handle : undefined;
    let avatar: string | null | undefined;
    const also: { name: string; bytes: Uint8Array | null }[] = [];
    if (change.picture === null) avatar = null;
    else if (change.picture) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", change.picture.bytes as Uint8Array<ArrayBuffer>));
      const hash = Array.from(digest.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
      avatar = `${user.handle}-${hash}.${change.picture.type}`;
      also.push({ name: `avatars/${avatar}`, bytes: change.picture.bytes });
    }
    // The same picture again, or no change at all: nothing to commit.
    if (avatar !== undefined && avatar === (user.avatar ?? null)) {
      avatar = undefined;
      also.length = 0;
    }
    const muted = change.muted !== undefined && change.muted.join() !== (user.muted ?? []).join() ? change.muted : undefined;
    const theme = change.theme !== undefined && (change.theme ?? undefined) !== user.theme ? change.theme : undefined;
    const themeSettings = change.themeSettings !== undefined && JSON.stringify(change.themeSettings) !== JSON.stringify(user.themeSettings ?? {}) ? change.themeSettings : undefined;
    if (avatar === undefined && muted === undefined && handle === undefined && theme === undefined && themeSettings === undefined && (change.name === undefined || change.name === user.name)) return user;
    if (avatar !== undefined && user.avatar && user.avatar !== avatar) also.push({ name: `avatars/${user.avatar}`, bytes: null });
    const what = [change.name !== undefined ? "name" : null, handle !== undefined ? "handle" : null, change.picture !== undefined ? "picture" : null, muted !== undefined ? "notifications" : null, theme !== undefined || themeSettings !== undefined ? "theme" : null].filter(Boolean).join(" and ");
    const { config } = await this.settings().catch(() => ({ config: undefined }));
    const agentIds = agentHandles(config?.agents ?? []);
    const raw = await this.writeSetting("users.json", (raw) => {
      const r = patchMe(raw, user.handle, { ...(change.name !== undefined ? { name: change.name } : {}), ...(handle !== undefined ? { handle } : {}), ...(avatar !== undefined ? { avatar } : {}), ...(muted !== undefined ? { muted } : {}), ...(theme !== undefined ? { theme } : {}), ...(themeSettings !== undefined ? { themeSettings } : {}) }, agentIds);
      return r.ok ? { ...r, also } : r;
    }, commitMessages.profile(user.name, what || "profile"), author);
    const users = normalizeUsers(raw, config?.agents ?? []);
    this.aliases = handleAliases(users, config?.agents ?? []);
    return users.find((u) => u.email === user.email) ?? user;
  }

  /** A person's passkeys: one saved, or one removed — users.json, one commit as them. */
  async savePasskey(user: User, change: { add: Passkey } | { remove: string }, author: StoreAuthor): Promise<User> {
    const raw = await this.writeSetting("users.json", (raw) => patchSignIn(raw, user.handle, change), commitMessages.passkey(user.name, "add" in change), author);
    const { config } = await this.settings().catch(() => ({ config: undefined }));
    return normalizeUsers(raw, config?.agents ?? []).find((u) => u.handle === user.handle) ?? user;
  }

  /** Sign someone out everywhere: every session, copied sign-in link
   *  and Claude Code token issued to them before now stops working. */
  async signOutEverywhere(handle: string, name: string, author: StoreAuthor): Promise<void> {
    await this.writeSetting("users.json", (raw) => patchSignIn(raw, handle, { tokensFrom: new Date().toISOString() }), commitMessages.signOut(name), author);
  }

  /** Sign someone out of one session: its id in their `sessionsEnded`
   *  until it would have expired — one commit to users.json as them. */
  async endSession(handle: string, name: string, session: EndedSession, author: StoreAuthor): Promise<void> {
    await this.writeSetting("users.json", (raw) => patchSignIn(raw, handle, { endSession: session }), commitMessages.signOutHere(name), author);
  }

  /** End every key minted for an agent before now: its `tokensFrom` in outboard.json, one commit. */
  async endAgentKeys(id: string, author: StoreAuthor): Promise<void> {
    await this.writeSetting("outboard.json", (raw) => patchAgentKeys(raw, id, new Date().toISOString()), commitMessages.agentKeys(id), author);
  }

  /** A picture from `avatars/`, where users.json is read; null when there is none. */
  async avatar(name: string): Promise<Uint8Array | null> {
    if (!AVATAR_FILE.test(name)) return null;
    const branch = await this.store.currentBranch();
    const here = await this.store.read(branch, this.path("avatars", name));
    if (here !== null) return here;
    const home = await this.store.defaultBranch();
    return home === branch ? null : this.store.read(home, this.path("avatars", name));
  }

  // -- scopes and branches ------------------------------------------------------

  async releaseBranches(): Promise<string[]> {
    return (await this.store.branches(RELEASE_PREFIX)).filter((b) => b !== GENERAL_BRANCH);
  }

  /** Whether general updates draft before they publish: on a hosted store,
   *  where the default branch is the live site. Locally the checked-out
   *  branch is the draft already — nothing is live until it's pushed. */
  get draftsGeneral(): boolean {
    return !this.store.switchTo;
  }

  /** General updates as a release: never published, always open,
   *  on its standing draft branch. Null where general updates don't draft. */
  async general(): Promise<Release | null> {
    if (!this.draftsGeneral) return null;
    const base = await this.store.defaultBranch();
    return { $schema: "outboard-release/v0.1", slug: "main", name: GENERAL_NAME, branch: GENERAL_BRANCH, createdBy: "", createdAt: "", base, pr: null, published: null, publishes: await this.publishesOn(base) };
  }

  /** When general updates published, from `releases/main.json` on
   *  `branch`: the one thing about them a file keeps, oldest first. */
  private async publishesOn(branch: string): Promise<{ by: string; at: string }[]> {
    const raw = parseJson(await this.store.read(branch, this.path("releases", "main.json")).catch(() => null)) as { publishes?: unknown } | null;
    const list = Array.isArray(raw?.publishes) ? raw.publishes : [];
    return list.filter((p): p is { by: string; at: string } => typeof p?.by === "string" && typeof p?.at === "string").sort((a, b) => a.at.localeCompare(b.at));
  }

  /** The branch whose build shows `scope`: a release's own; general
   *  updates' draft while it holds changes; null for the live site itself. */
  async rendersOn(scope: string): Promise<string | null> {
    if (scope !== "main") return this.requireBranch(scope);
    if (!this.draftsGeneral || !(await this.store.branches(RELEASE_PREFIX)).includes(GENERAL_BRANCH)) return null;
    return (await this.store.changes(await this.store.defaultBranch(), GENERAL_BRANCH).catch(() => [])).length > 0 ? GENERAL_BRANCH : null;
  }

  /** Where a scope's changes are made: a release's branch; general updates'
   *  standing draft on a hosted store — made from the live branch when first
   *  needed, and brought up to it while it holds no changes of its own. */
  async workBranch(scope: string): Promise<string> {
    if (scope !== "main" || !this.draftsGeneral) return this.requireBranch(scope);
    // Looking is done outside the lock, and the lock is taken only to make
    // or move the branch: a request cancelled mid-read — a reload, on a
    // Worker — would otherwise hold it, and every page after it would wait
    // the lock out.
    const look = async () => {
      const home = await this.store.defaultBranch();
      if (!(await this.store.branches(RELEASE_PREFIX)).includes(GENERAL_BRANCH)) return { home, todo: "make" as const };
      const [own, behind] = (await Promise.all([this.store.changes(home, GENERAL_BRANCH), this.store.changes(GENERAL_BRANCH, home)])).map((files) => files.length) as [number, number];
      return { home, todo: own === 0 && behind > 0 ? ("bring" as const) : null };
    };
    if ((await look()).todo === null) return GENERAL_BRANCH;
    return serialised(
      `outboard:${this.root}:general`,
      async () => {
        // Again, now that it's this request's turn: the one before may have done it.
        const { home, todo } = await look();
        if (todo === "make") await this.store.createBranch(GENERAL_BRANCH, home);
        else if (todo === "bring") await this.store.merge(home, GENERAL_BRANCH, commitMessages.bringLive(GENERAL_NAME), { name: "Outboard", email: "outboard@outboard.local" });
        return GENERAL_BRANCH;
      },
      JOIN_MS,
    );
  }

  /** The branch a scope's threads live on, or null when the scope is unknown. */
  async branchFor(scope: string): Promise<string | null> {
    if (!isScope(scope)) return null;
    if (scope === "main") return this.store.defaultBranch();
    const branch = `${RELEASE_PREFIX}${scope}`;
    return (await this.releaseBranches()).includes(branch) ? branch : null;
  }

  async requireBranch(scope: string): Promise<string> {
    const branch = await this.branchFor(scope);
    if (branch === null) throw new HttpError(404, `There is no release “${scope}”.`);
    return branch;
  }

  async readRelease(slug: string): Promise<Release | null> {
    const release = await this.storedRelease(slug);
    return release && renameInRelease(release, await this.handleAliases());
  }

  private async storedRelease(slug: string): Promise<Release | null> {
    if (slug === "main") return this.general();
    const branch = `${RELEASE_PREFIX}${slug}`;
    const file = this.path("releases", `${slug}.json`);
    // One small file of a branch whose other files may never be asked for.
    await this.store.prefetchAcross?.([{ branch, path: file }]).catch(() => undefined);
    const raw = parseJson(await this.store.read(branch, file).catch(() => null));
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Partial<Release>;
    return {
      $schema: "outboard-release/v0.1",
      slug,
      name: typeof r.name === "string" ? r.name : slug,
      branch,
      createdBy: typeof r.createdBy === "string" ? r.createdBy : "",
      createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
      ...(typeof r.base === "string" && r.base ? { base: r.base } : {}),
      pr: typeof r.pr === "string" ? r.pr : null,
      published: r.published && typeof r.published === "object" && typeof r.published.by === "string" ? { by: r.published.by, at: String(r.published.at ?? "") } : null,
      ...(r.deleted && typeof r.deleted === "object" && typeof r.deleted.by === "string" ? { deleted: { by: r.deleted.by, at: String(r.deleted.at ?? "") } } : {}),
      ...(isHue(r.hue) ? { hue: r.hue } : {}),
      ...(Array.isArray(r.pages) ? { pages: cleanPages(r.pages) } : {}),
      ...(r.undoes && typeof r.undoes === "object" && Array.isArray(r.undoes.slugs) ? { undoes: { slugs: r.undoes.slugs.filter((x): x is string => typeof x === "string" && isScope(x)), before: r.undoes.before === true } } : {}),
      ...(Array.isArray(r.order) ? { order: cleanPages(r.order) } : {}),
    };
  }

  // -- a release's pages ------------------------------------------------

  /** Where a scope's hand-added pages are kept: a release's own file on its
   *  branch; general updates' beside their threads, on the live branch. */
  private async pagesFile(slug: string): Promise<{ release: Release; branch: string; file: string }> {
    const release = await this.readRelease(slug);
    if (!release || release.deleted) throw new HttpError(404, slug === "main" ? "General updates go live as they’re made here: they have no pages to gather." : `There is no release “${slug}”.`);
    if (release.published) throw new HttpError(409, `“${release.name}” was already published.`);
    const branch = slug === "main" ? await this.store.defaultBranch() : release.branch;
    return { release, branch, file: this.path("releases", `${slug}.json`) };
  }

  /** The pages added to a scope by hand, in the order they were added. */
  async keptPages(slug: string): Promise<string[]> {
    return (await this.pagesKept(slug)).pages;
  }

  /** A scope's hand-added pages and the order its pages were arranged in. */
  private async pagesKept(slug: string): Promise<{ pages: string[]; order: string[] }> {
    if (slug !== "main") {
      const r = await this.readRelease(slug);
      return { pages: r?.pages ?? [], order: r?.order ?? [] };
    }
    if (!this.draftsGeneral) return { pages: [], order: [] };
    const raw = parseJson(await this.store.read(await this.store.defaultBranch(), this.path("releases", "main.json")).catch(() => null)) as { pages?: unknown; order?: unknown } | null;
    return { pages: Array.isArray(raw?.pages) ? cleanPages(raw.pages) : [], order: Array.isArray(raw?.order) ? cleanPages(raw.order) : [] };
  }

  /** Every page in a release (arranged by `order`): those it added, changed or removed
   *  (`changed`, from its diff), those with an open comment, and those
   *  added by hand. Changed
   *  and commented pages by path, then hand-added ones in the order they
   *  were added. `own` is Outboard's base path: its pages are never listed. */
  async pagesInRelease(slug: string, changed: ReadonlyMap<string, ReleasePage["status"]>, own: string): Promise<ReleasePage[]> {
    const [{ pages: kept, order }, { threads }] = await Promise.all([this.pagesKept(slug), this.threads(slug)]);
    const out = new Map<string, ReleasePage>();
    const at = (path: string) => {
      let p = out.get(path);
      if (!p) out.set(path, (p = { path, status: null, kept: false, comments: 0 }));
      return p;
    };
    for (const [path, status] of changed) at(pagePathOf(path) ?? path).status = status;
    for (const t of threads) {
      const path = pagePathOf(t.page.path);
      if (!path || isChat(t) || t.review || (slug === "main" && t.resolved)) continue;
      const p = at(path);
      if (!t.resolved) p.comments++;
    }
    const derived = [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
    for (const path of kept) at(path).kept = true;
    const extra = kept.filter((p) => !derived.some((d) => d.path === p)).map((p) => out.get(p)!);
    // A page only a resolved comment names is no longer the release's: nothing of it changed
    // (or it was taken out again), and listing it would step onto a page that may be gone.
    const held = (p: ReleasePage) => p.status !== null || p.kept || p.comments > 0;
    return arrange([...derived, ...extra], order).filter((p) => held(p) && p.path !== own && !p.path.startsWith(`${own}/`));
  }

  /** Add pages to a release, or take hand-added ones out, in one commit.
   *  Nothing to change commits nothing. A page the release changed or was
   *  commented on stays in it whatever this list says. */
  async keepPages(slug: string, change: { add?: string[]; remove?: string[]; order?: string[] }, author: StoreAuthor): Promise<{ release: Release; pages: string[]; added: string[]; removed: string[] }> {
    const add = cleanPages(change.add ?? []);
    const remove = new Set(cleanPages(change.remove ?? []));
    const nextOrder = change.order ? cleanPages(change.order).slice(0, MAX_PAGES) : null;
    if ((change.add?.length ?? 0) + (change.remove?.length ?? 0) > 0 && add.length + remove.size === 0) throw new HttpError(400, "A page is a path on the site, like /pricing.");
    return serialised(`outboard:${this.root}:releases`, async () => {
      const { release, branch, file } = await this.pagesFile(slug);
      const { pages: before, order: was } = await this.pagesKept(slug);
      const kept = before.filter((p) => !remove.has(p));
      const added = add.filter((p) => !kept.includes(p) && !remove.has(p));
      const pages = [...kept, ...added].slice(0, MAX_PAGES);
      const removed = before.filter((p) => !pages.includes(p));
      // Arranged: the order as sent; a page taken out leaves it.
      const order = (nextOrder ?? was).filter((p) => !removed.includes(p));
      const reordered = order.join("\n") !== was.join("\n");
      if (added.length === 0 && removed.length === 0 && !reordered) return { release, pages: before, added: [], removed: [] };
      const arranged = order.length ? { order } : {};
      const content = slug === "main" ? { $schema: "outboard-release/v0.1", slug: "main", pages, ...arranged, publishes: release.publishes ?? [] } : { ...withoutOrder(release), pages, ...arranged };
      const what = added.length > 0 && removed.length === 0 ? commitMessages.addPages(release.name, added) : removed.length > 0 && added.length === 0 ? commitMessages.removePages(release.name, removed) : added.length + removed.length === 0 ? commitMessages.arrangePages(release.name) : commitMessages.pages(release.name);
      await this.store.commit(branch, [{ path: file, content: toJsonBytes(content) }], what, author);
      return { release: { ...withoutOrder(release), pages, ...arranged }, pages, added, removed };
    });
  }

  async releases(): Promise<Release[]> {
    // Each release's record is on its own branch: read side by side, not
    // one after another.
    const slugs = (await this.releaseBranches()).map((branch) => branch.slice(RELEASE_PREFIX.length)).filter(isScope);
    await this.store.prefetchAcross?.(slugs.map((slug) => ({ branch: `${RELEASE_PREFIX}${slug}`, path: this.path("releases", `${slug}.json`) }))).catch(() => undefined);
    // A deleted release is gone from Outboard; its branch keeps its history.
    const out = (await Promise.all(slugs.map((slug) => this.readRelease(slug)))).filter((release): release is Release => !!release && !release.deleted);
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.slug.localeCompare(b.slug));
  }

  /** Local: the checked-out branch decides (`main` on the default branch, else
   *  the release whose branch is checked out). Hosted: `preferred`, each
   *  person's own choice from a cookie, else the deployment's branch — a
   *  release's preview deployment is in that release. A store that
   *  cannot switch, asked without a choice, keeps the last activated scope. */
  async active(preferred?: string | null, here?: string): Promise<ActiveScope> {
    // A hosted store can't check a branch out: each person's choice rides in a
    // cookie, so two people can work in two releases at once.
    if (!this.store.switchTo && preferred !== undefined) {
      if (preferred === "main") return { scope: "main", release: await this.general() };
      if (preferred && isScope(preferred)) {
        const release = (await this.branchFor(preferred)) ? await this.readRelease(preferred) : null;
        if (release && !release.published && !release.deleted) return { scope: preferred, release };
      }
      return this.deployed(here);
    }
    if (!this.store.switchTo && this.pinnedScope !== null) {
      const release = await this.readRelease(this.pinnedScope);
      if (this.pinnedScope === "main" || (release && !release.deleted)) return { scope: this.pinnedScope, release };
    }
    return this.deployed();
  }

  /** The scope of the branch the store stands on: the checkout, or the
   *  deployment's branch — `here`, the deployment that forwarded the request
   *  to this one, when one did. */
  private async deployed(here?: string): Promise<ActiveScope> {
    const current = here ?? (await this.store.currentBranch());
    if (current.startsWith(RELEASE_PREFIX)) {
      const slug = current.slice(RELEASE_PREFIX.length);
      const release = isScope(slug) ? await this.readRelease(slug) : null;
      // A published release's deployment shows the published site's past, and a
      // deleted one's what never shipped: general feedback, either way.
      if (release && !release.deleted && !(release.published && !this.store.switchTo)) return { scope: slug, release };
    }
    return { scope: "main", release: await this.general() };
  }

  /** Start a release. `base`: the branch it starts from and publishes into
   *  (the default branch). `prepare` writes its first change before it
   *  becomes active (an undo's); should it throw, the release is
   *  deleted again and the error stands. */
  async createRelease(name: string, user: User, opts: { base?: string; undoes?: Release["undoes"]; prepare?: (release: Release) => Promise<void> } = {}): Promise<Release> {
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 80);
    if (clean === "") throw new HttpError(400, "Give the release a name.");
    // Refuse before anything is created when the switch would be refused.
    if (this.store.switchTo && this.store.dirty) {
      const dirty = await this.store.dirty([this.root]);
      if (dirty.length > 0) throw new HttpError(409, new DirtyTreeError(dirty).message.replace("try again", `create “${clean}” again`));
    }
    return serialised(`outboard:${this.root}:releases`, async () => {
      const existing = new Set(await this.releaseBranches());
      const base = slugify(clean);
      let slug = base === "main" || base === "general" ? `${base}-release` : base;
      for (let i = 2; existing.has(`${RELEASE_PREFIX}${slug}`); i++) slug = `${base}-${i}`;
      const branch = `${RELEASE_PREFIX}${slug}`;
      const home = opts.base ?? (await this.store.defaultBranch());
      // Ten can be open before two share a colour.
      const taken = (await this.releases()).filter((r) => !r.published).map((r) => r.hue ?? slugHue(r.slug));
      const release: Release = { $schema: "outboard-release/v0.1", slug, name: clean, branch, createdBy: user.handle, createdAt: new Date().toISOString(), base: home, pr: null, hue: pickHue(slug, taken), ...(opts.undoes ? { undoes: opts.undoes } : {}) };
      const file = this.path("releases", `${slug}.json`);
      await this.store.createBranch(branch, home);
      await this.store.commit(branch, [{ path: file, content: toJsonBytes(release) }], commitMessages.release(clean), userAuthor(user));
      if (opts.prepare) {
        try {
          await opts.prepare(release);
        } catch (error) {
          await this.store.commit(branch, [{ path: file, content: toJsonBytes({ ...release, deleted: { by: user.handle, at: new Date().toISOString() } }) }], commitMessages.deleted(clean), userAuthor(user)).catch(() => undefined);
          throw error;
        }
      }
      await this.switchScope(slug);
      return release;
    });
  }

  /** A hosted store proposes a release's change (a draft pull request), so
   *  the branch has its review on GitHub from the start. After the release's
   *  first commit — GitHub refuses one with no commits — and off the answer's
   *  path. Best effort: Publish merges the branch without one. */
  async propose(release: Release, user: User): Promise<void> {
    if (!this.store.proposals) return;
    try {
      if (await this.store.proposals.find(release.branch)) return;
      await this.store.proposals.open(release.branch, release.base ?? (await this.store.defaultBranch()), release.name, `Opened from Outboard by ${user.name}. Publishing the release in Outboard merges this.`);
    } catch (error) {
      console.warn(`[outboard] couldn’t open a proposed change for “${release.name}”:`, error instanceof Error ? error.message : error);
    }
  }

  /** The branch a release publishes into: the one it was started from. */
  async baseOf(release: Release): Promise<string> {
    // Its head, where the store keeps heads: a listing of one name is a round trip of its own.
    if (release.base && (this.store.head ? (await this.store.head(release.base)) !== null : (await this.store.branches(release.base)).includes(release.base))) return release.base;
    return this.store.defaultBranch();
  }

  /** Publish a release: mark it published on its branch, then merge it into
   *  the default branch — the pull request when there is one. Content and
   *  code ship together because they live on one branch. A conflict undoes
   *  the mark and says so; nothing reaches the live site. Afterwards general
   *  feedback is the active scope again. */
  async publish(slug: string, user: User, onStep: (step: PublishStep) => void = () => {}): Promise<{ release: Release; note?: string; commit: string | null }> {
    if (slug === "main") return this.publishGeneral(user, onStep);
    return serialised(`outboard:${this.root}:releases`, async () => {
      const release = await this.readRelease(slug);
      if (!release) throw new HttpError(404, `There is no release “${slug}”.`);
      if (release.published) throw new HttpError(409, `“${release.name}” was already published.`);
      const home = await this.baseOf(release);
      const file = this.path("releases", `${slug}.json`);
      const marked: Release = { ...release, published: { by: user.handle, at: new Date().toISOString() } };
      onStep("save");
      await this.store.commit(release.branch, [{ path: file, content: toJsonBytes(marked) }], commitMessages.published(release.name), userAuthor(user));
      try {
        onStep("merge");
        const proposal = this.store.proposals ? await this.store.proposals.find(release.branch) : null;
        if (proposal && proposal.state === "open") await this.store.proposals!.merge(proposal.number, commitMessages.publish(release.name));
        else await this.store.merge(release.branch, home, commitMessages.publish(release.name), userAuthor(user));
      } catch (error) {
        await this.store.commit(release.branch, [{ path: file, content: toJsonBytes({ ...release, published: null }) }], `Undo: ${commitMessages.published(release.name)}`, userAuthor(user));
        if (error instanceof StoreConflictError) throw new HttpError(409, await this.bothChanged(release, home, "it can’t publish yet"));
        throw error;
      }
      this.cache.clear();
      // The commit the live site builds next: what a publish's progress waits for.
      const commit = await this.liveCommit(home);
      let note: string | undefined;
      try {
        if (this.store.switchTo) {
          if ((await this.store.currentBranch()) === release.branch) {
            onStep("switch");
            await this.store.switchTo(home);
          }
        } else if (this.pinnedScope === slug) this.pinnedScope = "main";
      } catch (error) {
        note = error instanceof Error ? `Published. ${error.message.replace("try again", "switch to general feedback")}` : undefined;
      }
      return { release: marked, commit, ...(note ? { note } : {}) };
    });
  }

  /** Undo a published release: a new release, “Undo …”, whose
   *  draft takes that publish's changes back off the site and keeps what
   *  published since; `before` rolls the site back to how it was before it
   *  published — every change since goes too, the release's own and the
   *  ones after it. Outboard's own files (threads, releases) stay as they are.
   *  The undo is reviewed and published like any release: nothing reaches
   *  the live site until it is. */
  async undo(slug: string, before: boolean, user: User): Promise<Release> {
    const store = this.store;
    if (!store.findPublish || !store.apply) throw new HttpError(409, "This site’s store can’t undo a publish.");
    const release = slug === "main" ? null : await this.readRelease(slug);
    if (!release || release.deleted) throw new HttpError(404, `There is no release “${slug}”.`);
    if (!release.published) throw new HttpError(409, `“${release.name}” hasn’t been published, so there’s nothing to undo.`);
    const live = await this.baseOf(release);
    const found = await store.findPublish(release.branch, live);
    if (!found) throw new HttpError(409, `Outboard can’t find where “${release.name}” was published, so it can’t undo it here. Its history is in the repository.`);
    const at = release.published.at;
    // What else goes with a roll back: the releases published after it, newest first.
    const later = before ? (await this.releases()).filter((r) => r.slug !== slug && r.published && r.published.at > at && (r.base ?? live) === live).sort((a, b) => b.published!.at.localeCompare(a.published!.at)) : [];
    const name = before ? `Roll back to before “${release.name}”` : `Undo “${release.name}”`;
    const message = before ? commitMessages.rollBack(release.name) : commitMessages.undo(release.name);
    try {
      return await this.createRelease(name, user, {
        base: live,
        undoes: { slugs: [...later.map((r) => r.slug), slug], before },
        prepare: async (draft) => {
          // Undo: back from the publish to just before it, three-way onto
          // today's site. Roll back: from today's site to just before it.
          const from = before ? await store.mergeBase(live, draft.branch) : found.merge;
          await store.apply!(draft.branch, from, found.before, [this.root], message, userAuthor(user));
          const changed = (await store.changes(live, draft.branch)).filter((f) => !ownPath(this.root, f.path));
          if (changed.length === 0) throw new HttpError(409, before ? `The site already matches how it was before “${release.name}” published.` : `“${release.name}”’s changes are already off the site.`);
        },
      });
    } catch (error) {
      if (error instanceof StoreConflictError && !before) throw new HttpError(409, `A change published after “${release.name}” edited the same lines, so it can’t be undone on its own. Roll back to before it instead.`);
      if (error instanceof StoreConflictError) throw new HttpError(409, error.message);
      throw error;
    }
  }

  /** Delete a release: marked deleted on its branch, as Publish marks
   *  one published, and its proposed change closed. It leaves every list and
   *  can't be chosen again; the branch and its history stay in the
   *  repository, so nothing is lost that git doesn't keep. */
  async deleteRelease(slug: string, user: User): Promise<Release> {
    if (slug === "main") throw new HttpError(409, `${GENERAL_NAME} can’t be deleted: they’re where changes outside any release go.`);
    return serialised(`outboard:${this.root}:releases`, async () => {
      const release = await this.readRelease(slug);
      if (!release || release.deleted) throw new HttpError(404, `There is no release “${slug}”.`);
      if (release.published) throw new HttpError(409, `“${release.name}” was already published, so it’s part of the live site.`);
      const marked: Release = { ...release, deleted: { by: user.handle, at: new Date().toISOString() } };
      await this.store.commit(release.branch, [{ path: this.path("releases", `${slug}.json`), content: toJsonBytes(marked) }], commitMessages.deleted(release.name), userAuthor(user));
      try {
        const proposal = this.store.proposals ? await this.store.proposals.find(release.branch) : null;
        if (proposal && proposal.state === "open") await this.store.proposals!.close?.(proposal.number);
      } catch (error) {
        console.warn(`[outboard] couldn’t close the proposed change for “${release.name}”:`, error instanceof Error ? error.message : error);
      }
      this.cache.clear();
      if (this.store.switchTo) {
        if ((await this.store.currentBranch()) === release.branch) await this.store.switchTo(await this.baseOf(release));
      } else if (this.pinnedScope === slug) this.pinnedScope = "main";
      return marked;
    });
  }

  /** When general updates' draft took its first change since it was last
   *  live: its oldest own commit — bringing the live site in isn't
   *  one — after the last discard or move that left it with nothing:
   *  a draft emptied that way never merged, so its earlier commits
   *  stay on the branch, and what was resolved while it held nothing is
   *  live. Null when it has none, or where nothing drafts. Asked only of a
   *  draft that holds a change. */
  async draftSince(): Promise<string | null> {
    if (!this.draftsGeneral) return null;
    const home = await this.store.defaultBranch();
    const bring = commitMessages.bringLive(GENERAL_NAME);
    const own = (await this.store.log(home, GENERAL_BRANCH, { paths: false }).catch(() => [])).filter((c) => c.at && c.subject !== bring);
    let from = 0;
    for (let i = own.length - 1; i >= 0; i--) {
      if (!EMPTIES.test(own[i]!.subject)) continue;
      if (await this.leftEmpty(home, own[i]!.sha)) {
        from = i + 1;
        break;
      }
    }
    return own.slice(from).reduce<string | null>((min, c) => (min === null || c.at < min ? c.at : min), null);
  }

  /** Whether the draft held no change of the site's at commit `sha`:
   *  one compare from where it left the live site. Only an answer is kept,
   *  by sha — a commit's never changes — never the read itself: on a Worker
   *  a read a cancelled request began may never settle, and the
   *  store already joins one in flight for a bounded time. Outboard's own
   *  files are the conversation. */
  private readonly emptyAt = new Map<string, boolean>();
  private async leftEmpty(home: string, sha: string): Promise<boolean> {
    const kept = this.emptyAt.get(sha);
    if (kept !== undefined) return kept;
    const files = await this.store.changes(home, sha).catch(() => null);
    if (files === null) return false;
    const empty = files.every((f) => ownPath(this.root, f.path));
    if (this.emptyAt.size >= 64) this.emptyAt.delete(this.emptyAt.keys().next().value!);
    this.emptyAt.set(sha, empty);
    return empty;
  }

  /** Publish general updates: their draft merged into the live
   *  branch, which stays open for the next change. Then the publish is
   *  recorded in `releases/main.json` beside their threads: the
   *  comments resolved before it leave Resolved, and the pages added by
   *  hand go with it — the next draft starts empty. */
  private async liveCommit(home: string): Promise<string | null> {
    return this.store.head ? this.store.head(home, { fresh: true }).catch(() => null) : null;
  }

  private async publishGeneral(user: User, onStep: (step: PublishStep) => void): Promise<{ release: Release; commit: string | null }> {
    const release = await this.general();
    if (!release) throw new HttpError(409, "General updates go live as they're made here: there is nothing to publish.");
    return serialised(`outboard:${this.root}:releases`, async () => {
      const home = await this.baseOf(release);
      if ((await this.store.changes(home, release.branch).catch(() => [])).length === 0) throw new HttpError(409, `${GENERAL_NAME} has nothing to publish.`);
      try {
        onStep("merge");
        await this.store.merge(release.branch, home, commitMessages.publish(release.name), userAuthor(user));
      } catch (error) {
        if (error instanceof StoreConflictError) throw new HttpError(409, await this.bothChanged(release, home, "they can’t publish yet"));
        throw error;
      }
      this.cache.clear();
      // The merge is what the live site builds: the record below is Outboard's
      // own file, which builds nothing, so it's never what a publish waits for.
      const merged = await this.liveCommit(home);
      const publishes = [...(release.publishes ?? []), { by: user.handle, at: new Date().toISOString() }].slice(-MAX_PUBLISHES);
      try {
        onStep("save");
        await this.store.commit(home, [{ path: this.path("releases", "main.json"), content: toJsonBytes({ $schema: "outboard-release/v0.1", slug: "main", publishes }) }], commitMessages.publishedAgain(release.name), userAuthor(user));
      } catch (error) {
        // Published all the same: its comments stay in Resolved until the next publish records.
        console.warn(`[outboard] couldn’t record that ${GENERAL_NAME} published:`, error instanceof Error ? error.message : error);
        return { release, commit: merged };
      }
      return { release: { ...release, publishes }, commit: merged };
    });
  }

  /** A token for everything the release view's report is read from:
   *  the release's head and its base's, its threads, and its record. The
   *  same token is the same report, so a reopened Review answers 304 without
   *  diffing, indexing or checking anything again; null where the store
   *  can't name a head, and the report is always read. */
  async reportVersion(release: Release): Promise<string | null> {
    if (!this.store.head) return null;
    const base = await this.baseOf(release);
    const [head, home, { version }] = await Promise.all([this.store.head(release.branch), this.store.head(base), this.threads(release.slug)]);
    if (head === null || home === null) return null;
    return `r1:${head}:${home}:${fnv(version)}:${fnv(JSON.stringify(release))}`;
  }

  /** What the live site changed since `release` left it, Outboard's own files
   *  aside: what Bring In Live Changes brings. */
  async liveAhead(release: Release): Promise<string[]> {
    const home = await this.baseOf(release);
    return (await this.store.changes(release.branch, home)).map((f) => f.path).filter((path) => !ownPath(this.root, path));
  }

  /** Bring the live site's changes into a release: its base merged into its
   *  branch, as GitHub's Update branch does, never a rebase — the release's
   *  commits, its previews and its proposed change keep their history.
   *  Lines both changed stop it, with nothing changed. */
  async bringLive(slug: string, author: StoreAuthor): Promise<{ release: Release; files: string[] }> {
    return serialised(`outboard:${this.root}:releases`, async () => {
      const release = await this.readRelease(slug);
      if (!release) throw new HttpError(404, `There is no release “${slug}”.`);
      if (release.published) throw new HttpError(409, `“${release.name}” was already published.`);
      const home = await this.baseOf(release);
      const files = await this.liveAhead(release);
      try {
        await this.store.merge(home, release.branch, commitMessages.bringLive(release.name), author);
      } catch (error) {
        if (error instanceof DirtyTreeError) throw new HttpError(409, error.message);
        if (error instanceof StoreConflictError) throw new HttpError(409, await this.bothChanged(release, home, "it can’t bring them in yet"));
        throw error;
      }
      this.cache.clear();
      return { release, files };
    });
  }

  /** Discard a release's changes to some files, or all of them: each
   *  file put back as it was where the release left the live site — a new
   *  one removed — in one commit, so the history keeps what was dropped.
   *  Outboard's own files (the conversation) are never touched. */
  async discard(slug: string, files: string[] | null, author: StoreAuthor): Promise<{ release: Release; files: string[] }> {
    return serialised(`outboard:${this.root}:releases`, async () => {
      const { release, chosen } = await this.chosenChanges(slug, files);
      await this.putBack(release, chosen, commitMessages.discard(release.name, chosen.length === 1 ? chosen[0]!.path : null), author);
      this.cache.clear();
      return { release, files: chosen.map((f) => f.path) };
    });
  }

  /** Discard one change inside an entry: the value at `part` put
   *  back as the live site had it, the entry's other changes kept, in one
   *  commit. A part the release no longer has stops it, with nothing changed. */
  async discardPart(slug: string, file: string, part: string, author: StoreAuthor): Promise<{ release: Release; files: string[] }> {
    return serialised(`outboard:${this.root}:releases`, async () => {
      const { release, chosen } = await this.chosenChanges(slug, [file]);
      const f = chosen[0]!;
      if (f.status === "deleted") throw new HttpError(409, "That page is removed in this release: discard the whole change instead.");
      const dec = new TextDecoder();
      const base = await this.store.mergeBase(await this.baseOf(release), release.branch);
      const before = f.status === "added" ? null : await this.store.read(base, f.path);
      const after = await this.store.read(release.branch, f.path);
      if (after === null) throw new HttpError(409, "That change isn’t in the release any more.");
      let text: string | null;
      try {
        text = revertPart(before && dec.decode(before), dec.decode(after), part);
      } catch {
        text = null;
      }
      if (text === null) throw new HttpError(409, "That change isn’t in the release any more.");
      try {
        await this.store.commit(release.branch, [{ path: f.path, content: new TextEncoder().encode(text) }], commitMessages.discardPart(release.name, f.path), author);
      } catch (error) {
        if (error instanceof DirtyTreeError) throw new HttpError(409, error.message);
        throw error;
      }
      this.cache.clear();
      return { release, files: [f.path] };
    });
  }

  /** Move a release's changes to some files into another release:
   *  the files as the release has them, committed on the other one, then
   *  put back in this one — two commits, one on each branch. A file the
   *  other release changed too stops it, with nothing moved. */
  async move(slug: string, files: string[], to: string, author: StoreAuthor): Promise<{ release: Release; to: Release; files: string[] }> {
    if (to === slug) throw new HttpError(400, "That change is already in this release.");
    return serialised(`outboard:${this.root}:releases`, async () => {
      const { release, chosen } = await this.chosenChanges(slug, files);
      const target = await this.readRelease(to);
      if (to === "main" && !target) throw new HttpError(409, `${GENERAL_NAME} go live as they’re made here, so a change can’t wait in them. Move it to a release instead.`);
      if (!target || target.deleted || (to !== "main" && (await this.branchFor(to)) === null)) throw new HttpError(404, `There is no release “${to}”.`);
      if (target.published) throw new HttpError(409, `“${target.name}” was already published.`);
      if (to === "main") await this.workBranch("main");
      const theirs = new Set((await this.store.changes(await this.baseOf(target), target.branch)).map((f) => f.path));
      const both = chosen.filter((f) => theirs.has(f.path)).map((f) => f.path);
      if (both.length > 0) throw new HttpError(409, `“${target.name}” changes ${both.join(", ")} too, so moving this would undo its change. Ask Claude in a comment to bring the two together.`);
      const moved: StoreChange[] = await Promise.all(chosen.map(async (f) => ({ path: f.path, content: f.status === "deleted" ? null : await this.store.read(release.branch, f.path) })));
      const one = chosen.length === 1 ? chosen[0]!.path : null;
      try {
        await this.store.commit(target.branch, moved, commitMessages.moveIn(release.name, target.name, one), author);
      } catch (error) {
        if (error instanceof DirtyTreeError) throw new HttpError(409, error.message);
        throw error;
      }
      await this.putBack(release, chosen, commitMessages.moveOut(target.name, one), author);
      this.cache.clear();
      return { release, to: target, files: chosen.map((f) => f.path) };
    });
  }

  /** The release and those of its changed files named (all, for null) — Outboard's own aside. */
  private async chosenChanges(slug: string, files: string[] | null): Promise<{ release: Release; chosen: ChangedFile[] }> {
    const release = await this.readRelease(slug);
    if (!release) throw new HttpError(404, `There is no release “${slug}”.`);
    if (release.published) throw new HttpError(409, `“${release.name}” was already published.`);
    const changed = (await this.store.changes(await this.baseOf(release), release.branch)).filter((f) => !ownPath(this.root, f.path));
    const wanted = files === null ? null : new Set(files);
    const chosen = wanted === null ? changed : changed.filter((f) => wanted.has(f.path));
    if (chosen.length === 0) throw new HttpError(409, wanted === null ? `“${release.name}” has no changes to discard.` : "That change isn’t in the release any more.");
    return { release, chosen };
  }

  /** Files put back as they were where the release left the live site, a new one removed. */
  private async putBack(release: Release, chosen: ChangedFile[], message: string, author: StoreAuthor): Promise<void> {
    const base = await this.store.mergeBase(await this.baseOf(release), release.branch);
    const changes: StoreChange[] = await Promise.all(chosen.map(async (f) => ({ path: f.path, content: f.status === "added" ? null : await this.store.read(base, f.path) })));
    try {
      await this.store.commit(release.branch, changes, message, author);
    } catch (error) {
      if (error instanceof DirtyTreeError) throw new HttpError(409, error.message);
      throw error;
    }
  }

  /** Why the live site's changes and a release's can't meet: the files both
   *  changed, named, and what a person can do about it. */
  private async bothChanged(release: Release, home: string, outcome: string): Promise<string> {
    const own = (path: string) => !ownPath(this.root, path);
    const ours = new Set((await this.store.changes(home, release.branch).catch(() => [])).map((f) => f.path).filter(own));
    const both = (await this.store.changes(release.branch, home).catch(() => [])).map((f) => f.path).filter((p) => own(p) && ours.has(p));
    const named = both.length === 0 ? "the same lines" : both.length <= 3 ? both.join(", ") : `${both.slice(0, 3).join(", ")} and ${both.length - 3} more`;
    return `“${release.name}” and the live site both changed ${named}, so ${outcome}. Change it in the release to match the live site (ask Claude in a comment), then bring in the live site’s changes again.`;
  }

  /** Make `scope` the active one. Local: check its branch out. */
  async switchScope(scope: string): Promise<void> {
    const branch = await this.requireBranch(scope);
    const release = scope === "main" ? null : await this.readRelease(scope);
    if (release?.deleted) throw new HttpError(404, `There is no release “${scope}”.`);
    if (release?.published) throw new HttpError(409, `“${scope}” is published; start a new release for more changes.`);
    if (this.store.switchTo) {
      if ((await this.store.currentBranch()) === branch) return;
      try {
        await this.store.switchTo(branch);
      } catch (error) {
        if (error instanceof DirtyTreeError) throw new HttpError(409, error.message);
        throw error;
      }
    } else this.pinnedScope = scope;
  }

  // -- threads ------------------------------------------------------------------

  threadsDir(scope: string): string {
    return this.path("threads", scope);
  }

  threadPath(scope: string, n: number): string {
    return this.path("threads", scope, `${n}.json`);
  }

  filePath(scope: string, name: string): string {
    return this.path("threads", scope, name);
  }

  async threads(scope: string): Promise<{ threads: Thread[]; version: string }> {
    const aliases = await this.handleAliases();
    const read = await this.storedThreads(scope);
    if (aliases.size === 0) return read;
    return { threads: read.threads.map((t) => renameInThread(t, aliases)), version: `${read.version}:${aliasesKey(aliases)}` };
  }

  /** The scope's threads as written in git, handles and all. */
  private async storedThreads(scope: string): Promise<{ threads: Thread[]; version: string }> {
    const branch = await this.requireBranch(scope);
    const dirVersion = this.store.version ? await this.store.version(branch, this.threadsDir(scope)) : null;
    const version = `${branch}:${dirVersion ?? "none"}`;
    const cached = this.cache.get(scope);
    if (dirVersion !== null && cached && cached.version === version) return { threads: cached.threads, version };
    const dir = this.threadsDir(scope);
    const isThread = (n: string) => /^[1-9][0-9]*\.json$/.test(n);
    const threads: Thread[] = [];
    const ids = (await this.store.ids?.(branch, dir)) ?? null;
    if (ids) {
      // By content id: a new comment re-reads one thread, not the
      // whole inbox, and a cold inbox reads the rest in a few batched round trips.
      const files = [...ids].filter(([path]) => isThread(path.slice(dir.length + 1)));
      const missing = files.filter(([, id]) => !this.parsed.has(id)).map(([path]) => path);
      if (missing.length) await this.store.prefetch?.(branch, missing);
      const fresh = new Map<string, Thread | null>();
      for (let i = 0; i < missing.length; i += 16) {
        await Promise.all(
          missing.slice(i, i + 16).map(async (path) => {
            const t = parseJson(await this.store.read(branch, path));
            fresh.set(ids.get(path)!, t && typeof t === "object" && (t as Thread).id ? (t as Thread) : null);
          }),
        );
      }
      for (const [id, t] of fresh) this.parsed.set(id, t);
      for (const [, id] of files) {
        const t = this.parsed.get(id) ?? fresh.get(id);
        if (t) threads.push(t);
      }
      // A bounded memo: the oldest go first.
      while (this.parsed.size > 20_000) this.parsed.delete(this.parsed.keys().next().value!);
    } else {
      const names = (await this.store.list(branch, dir)).filter(isThread);
      for (const name of names) {
        const t = parseJson(await this.store.read(branch, this.filePath(scope, name)));
        if (t && typeof t === "object" && (t as Thread).id) threads.push(t as Thread);
      }
    }
    threads.sort((a, b) => a.number - b.number);
    if (dirVersion !== null) this.cache.set(scope, { version, threads });
    // Without a store version, hash what was read so ETags still work.
    return { threads, version: dirVersion !== null ? version : `${branch}:${fnv(JSON.stringify(threads))}` };
  }

  async thread(scope: string, n: number): Promise<Thread> {
    const branch = await this.requireBranch(scope);
    const raw = parseJson(await this.store.read(branch, this.threadPath(scope, n)));
    if (!raw || typeof raw !== "object") throw new HttpError(404, `There is no comment #${n} in ${scope === "main" ? "general feedback" : `“${scope}”`}.`);
    return renameInThread(raw as Thread, await this.handleAliases());
  }

  async readFile(scope: string, name: string): Promise<Uint8Array | null> {
    const branch = await this.requireBranch(scope);
    return this.store.read(branch, this.filePath(scope, name));
  }

  /** Read-modify-write one scope at a time, so numbers and replies never collide. */
  withScope<T>(scope: string, fn: () => Promise<T>): Promise<T> {
    return serialised(`outboard:${this.root}:threads:${scope}`, fn);
  }

  async nextNumber(scope: string): Promise<number> {
    const branch = await this.requireBranch(scope);
    return nextNumber(await this.store.list(branch, this.threadsDir(scope)));
  }

  /** `extra`: the thread's own files (attachments); `also`: other files the same commit changes. */
  /** `was`: the thread's file as the writer read it — the write is made
   *  only over that (StoreChangedError else). */
  async writeThread(thread: Thread, extra: { name: string; bytes: Uint8Array | null }[], message: string, author: StoreAuthor, also: StoreChange[] = [], opts: { was?: Uint8Array | null } = {}): Promise<void> {
    const branch = await this.requireBranch(thread.scope);
    const changes: StoreChange[] = [{ path: this.threadPath(thread.scope, thread.number), content: toJsonBytes(thread), ...(opts.was !== undefined ? { was: opts.was } : {}) }, ...also];
    for (const f of extra) changes.push({ path: this.filePath(thread.scope, f.name), content: f.bytes });
    await this.store.commit(branch, changes, message, author);
    this.cache.delete(thread.scope);
    this.onWritten?.(thread);
  }

  /** Several new threads in one commit (QA's findings on a page). */
  async writeThreads(threads: Thread[], message: string, author: StoreAuthor): Promise<void> {
    if (threads.length === 0) return;
    const scope = threads[0]!.scope;
    const branch = await this.requireBranch(scope);
    await this.store.commit(branch, threads.map((t) => ({ path: this.threadPath(t.scope, t.number), content: toJsonBytes(t) })), message, author);
    this.cache.delete(scope);
    for (const t of threads) this.onWritten?.(t);
  }

  async removeThread(thread: Thread, message: string, author: StoreAuthor): Promise<void> {
    const branch = await this.requireBranch(thread.scope);
    const files = new Set<string>([`${thread.number}.json`]);
    if (thread.screenshot) files.add(thread.screenshot);
    for (const c of thread.comments) for (const a of c.attachments ?? []) files.add(a);
    const present = new Set(await this.store.list(branch, this.threadsDir(thread.scope)));
    const changes: StoreChange[] = [...files].filter((f) => present.has(f)).map((f) => ({ path: this.filePath(thread.scope, f), content: null }));
    await this.store.commit(branch, changes, message, author);
    this.cache.delete(thread.scope);
  }

  /** Every scope there is: main, then each release. */
  async scopes(): Promise<string[]> {
    return ["main", ...(await this.releases()).map((r) => r.slug)];
  }
}

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** outboard.json's words as they read now: an agent's instructions,
 *  a task's prompt and the agent it follows name people and agents by
 *  their current handles, so a rename never breaks "mention @voice". Like
 *  a thread, read through the aliases; the file changes on its next save. */
function currentHandles(config: OutboardConfig, aliases: ReadonlyMap<string, string>): OutboardConfig {
  if (aliases.size === 0) return config;
  const agents = config.agents.map((a) => (a.context ? { ...a, context: renameMentions(a.context, aliases) } : a));
  const tasks = config.tasks?.map((t) => ({ ...t, prompt: renameMentions(t.prompt, aliases), ...(t.on?.agent && aliases.has(t.on.agent) ? { on: { ...t.on, agent: aliases.get(t.on.agent)! } } : {}) }));
  const prompts = config.prompts ? Object.fromEntries(Object.entries(config.prompts).map(([k, v]) => [k, typeof v === "string" ? renameMentions(v, aliases) : v])) : undefined;
  return { ...config, agents, ...(tasks ? { tasks } : {}), ...(prompts ? { prompts: prompts as OutboardConfig["prompts"] } : {}) };
}
