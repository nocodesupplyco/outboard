// The HTTP client (contracts §3): JSON in and out, the session cookie,
// errors as `{ error }` turned into an ApiError whose message is the
// server's own sentence, and the thread list fetched with its ETag.

import type { SkillsView } from "../server/types.js";
import type { Run } from "./editor/model.js";
import type { NotificationKind, PublicUser, Preview, Release, ReleasePage, RoleConfig, Thread, ThreadMeta, Anchor, CommentRef, SiteSettings } from "../server/types.js";
import type { Theme } from "../server/theme.js";
import type { UiConfig } from "../server/ui.js";
import type { Schedule } from "../server/schedule.js";
import type { Trigger } from "../server/triggers.js";

/** A saved passkey as its person sees it: never the key. */
export interface PasskeyInfo {
  id: string;
  name: string;
  added: string;
}

export interface Session {
  user: PublicUser & { email: string; can: RoleConfig; passkeys?: PasskeyInfo[]; muted?: NotificationKind[]; theme?: string; themeSettings?: Record<string, Record<string, string>> };
  users: PublicUser[];
  agents: { id: string; name: string; runtime?: "builtin" | "session"; avatar?: string }[];
  tags: string[];
  roles: Record<string, RoleConfig>;
  site: SiteSettings;
  /** What the QA sheet says a check looks for: outboard.json's `prompts.qaDescription`, else Outboard's. */
  qaDescription?: string;
  scope: string;
  release: Release | null;
  releases: Release[];
  /** The site has an Outboard Data corpus: content can be edited, not only commented on. */
  corpus: boolean;
  /** Edit mode offers suggested rewrites: the person edits, and the writer is set up. */
  rewrites?: boolean;
  /** The release view offers a summary: the person edits or publishes, and the writer is set up. */
  summaries?: boolean;
  /** For an admin: Outboard can email someone their sign-in link (a mailer is set up). */
  mail?: boolean;
  /** The store is hosted (no checkout): each person picks their own release, and a release's pages render on its preview. */
  hosted: boolean;
  /** The live site's origin, where visitors see it; null where none is known (a checkout with no site address). */
  live?: string | null;
  /** The active release's preview build, on a hosted site whose host reports builds. */
  preview: Preview | null;
  /** How many of the site's files the active release (general updates' draft too) changed: 0 while it is the live site; null where nothing drafts. */
  changed: number | null;
  /** The site's base tokens from outboard.json. */
  theme?: Theme;
  /** How the site's developers shape Outboard (outboard.json's `ui`): `content`, the Content panel's sections. */
  ui?: UiConfig;
  /** The site's own code in outboard/mods/, built: its version, for `<base>/mods.js?v=`. */
  extension?: string;
}

/** What a publish answers: `commit`, the live branch's head after it — what the live site builds next. */
export interface PublishAnswer {
  release: Release;
  active: string;
  note?: string;
  commit?: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface NewThread {
  page: Thread["page"];
  anchor: Anchor | null;
  meta: ThreadMeta;
  body: string;
  screenshot?: string;
  /** Files it carries, base64. */
  files?: { name: string; data: string }[];
  scope?: string;
  request?: { kind: "page" };
  about?: "settings";
}

export type Api = ReturnType<typeof createApi>;

import type { PresenceAt, Present } from "../server/presence.js";
import type { AgentConfig, ContentIndex, EditableSettings, UserEntry, EntryDoc, EntryView, LiveChanges, PromptId, PublishedBuild, PublishStep, SearchHit, TaskConfig } from "../server/types.js";
import type { ReleaseChanges } from "../server/types.js";
import type { Structure, StructureOp } from "../server/structure.js";
import type { ReleaseReport } from "./release.js";
import type { QaReport } from "./qa.js";

/** The session the loader asked for while the overlay downloaded: the first ask takes it. */
function takeEarlySession(): Promise<Response> | undefined {
  const w = window as Window & { __outboardSession?: Promise<Response> };
  const early = w.__outboardSession;
  delete w.__outboardSession;
  return early;
}

/** The active scope's comments, asked for by the loader beside the session: the first poll takes them. */
function takeEarlyThreads(): Promise<Response> | undefined {
  const w = window as Window & { __outboardThreads?: Promise<Response> };
  const early = w.__outboardThreads;
  delete w.__outboardThreads;
  return early;
}

export function createApi(base: string) {
  async function call<T>(method: string, path: string, body?: unknown, early?: Promise<Response>): Promise<T> {
    let res: Response;
    try {
      res = await (early ?? fetch(`${base}${path}`, {
        method,
        credentials: "same-origin",
        headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
    } catch {
      throw new ApiError(0, "Can’t reach the Outboard server. Check your connection and try again.");
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const message = data && typeof data === "object" && "error" in data && typeof (data as { error: unknown }).error === "string" ? (data as { error: string }).error : `The server answered ${res.status}.`;
      throw new ApiError(res.status, message);
    }
    return data as T;
  }

  /** A comment with files: the same JSON, sent so its upload reports progress. */
  function upload<T>(path: string, body: unknown, onProgress: (fraction: number) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${base}${path}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader("Content-Type", "application/json");
      xhr.setRequestHeader("Accept", "application/json");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onerror = () => reject(new ApiError(0, "Can’t reach the Outboard server. Check your connection and try again."));
      xhr.onload = () => {
        let data: unknown = null;
        try {
          data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          /* not JSON */
        }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
        const message = data && typeof data === "object" && "error" in data && typeof (data as { error: unknown }).error === "string" ? (data as { error: string }).error : xhr.status === 413 ? "Those files are too large to send together." : `The server answered ${xhr.status}.`;
        reject(new ApiError(xhr.status, message));
      };
      xhr.send(JSON.stringify(body));
    });
  }

  const t = (scope: string, n: number) => `/api/threads/${encodeURIComponent(scope)}/${n}`;

  return {
    base,
    session: () => call<Session>("GET", "/api/session", undefined, takeEarlySession()),
    /** A token for Claude Code to act as me, and the command that adds it. */
    connect: () => call<{ url: string; token: string; command: string }>("POST", "/api/connect", {}),
    /** An agent's key, an admin's: minted on asking, for the active scope, 90 days. */
    agentKey: (id: string) => call<{ url: string; token: string; command: string; expires: string }>("POST", `/api/agents/${encodeURIComponent(id)}/token`, {}),
    /** Settings: the agents and prompts, and a change to them. */
    settings: () => call<EditableSettings>("GET", "/api/settings"),
    /** People: everyone who can sign in (an admin's), a change to them, and my own name and picture. */
    users: () => call<{ users: UserEntry[] }>("GET", "/api/users"),
    saveUsers: (users: UserEntry[]) => call<{ users: UserEntry[] }>("PUT", "/api/users", { users }),
    saveMe: (change: { name?: string; handle?: string; avatar?: string | null; muted?: NotificationKind[]; theme?: string | null; themeSettings?: Record<string, Record<string, string>> }) => call<{ user: Session["user"] }>("PUT", "/api/me", change),
    passkeyOptions: () => call<{ publicKey: { challenge: string; user: { id: string; name: string; displayName: string }; excludeCredentials: { type: string; id: string }[]; [k: string]: unknown } }>("POST", "/api/passkeys/options", {}),
    savePasskey: (body: { name: string; credential: Record<string, unknown> }) => call<{ passkeys: PasskeyInfo[] }>("POST", "/api/passkeys", body),
    removePasskey: (id: string) => call<{ passkeys: PasskeyInfo[] }>("DELETE", `/api/passkeys/${encodeURIComponent(id)}`),
    signInLink: (handle: string) => call<{ link: string; expires: string }>("POST", `/api/users/${encodeURIComponent(handle)}/link`, {}),
    emailSignInLink: (handle: string) => call<{ sent: string; expires: string }>("POST", `/api/users/${encodeURIComponent(handle)}/link`, { send: true }),
    signOutEverywhere: (handle: string) => call<{ ok: true }>("POST", `/api/users/${encodeURIComponent(handle)}/signout`, {}),
    saveSettings: (patch: { agents?: (AgentConfig & { was?: string })[]; prompts?: Partial<Record<PromptId, string | null>>; theme?: Theme | null; tasks?: (Omit<TaskConfig, "schedule" | "on"> & { schedule?: Schedule | null; on?: Trigger | null })[]; siteSettings?: Record<string, unknown> }) => call<EditableSettings>("PUT", "/api/settings", patch),
    /** Skills: the site's instructions and skills on the active draft, and an admin's change to them. */
    skills: () => call<SkillsView>("GET", "/api/skills"),
    saveInstructions: (text: string) => call<SkillsView>("PUT", "/api/skills/instructions", { text }),
    saveSkill: (id: string | null, skill: { name?: string; description: string; body: string }) => (id ? call<SkillsView>("PUT", `/api/skills/${encodeURIComponent(id)}`, skill) : call<SkillsView & { id: string }>("POST", "/api/skills", skill)),
    deleteSkill: (id: string) => call<SkillsView>("DELETE", `/api/skills/${encodeURIComponent(id)}`),
    /** Run a task now: its words posted to the active release's chat, as you. */
    runTask: (id: string, input: { page: Thread["page"]; meta: ThreadMeta }) => call<Thread>("POST", `/api/tasks/${encodeURIComponent(id)}/run`, input),
    index: () => call<ContentIndex>("GET", "/api/index"),
    /** Arrange the Content panel: folders made by hand and dragged orders, for everyone. */
    arrange: (ops: StructureOp[]) => call<{ structure: Structure }>("PUT", "/api/structure", { ops }),
    /** A share picture for a page: added to the site's own files, and its address there. */
    pageImage: (body: { page: string; type: string; data: string }) => call<{ url: string }>("POST", "/api/page-image", body),
    entry: (id: string) => call<EntryView>("GET", `/api/entries?id=${encodeURIComponent(id)}`),
    saveEntry: (id: string, version: string, doc: EntryDoc) => call<EntryView>("PUT", `/api/entries?id=${encodeURIComponent(id)}`, { version, doc }),
    setField: (entry: string, path: string, value: string) => call<{ ok: true; version: string }>("PATCH", "/api/fields", { entry, path, value }),
    /** Plain fields as written: a button's link and style, for its bar in Edit mode. */
    fields: (entry: string, paths: string[]) => call<{ values: Record<string, string | null> }>("GET", `/api/fields?entry=${encodeURIComponent(entry)}${paths.map((p) => `&path=${encodeURIComponent(p)}`).join("")}`),
    /** Several plain fields of one entry, one commit: a button's label, link and style. */
    setFields: (entry: string, fields: { path: string; value: string }[]) => call<{ ok: true; version: string }>("PATCH", "/api/fields", { entry, fields }),
    /** What Edit mode can reorder on a page: every list of blocks by its parent's id (`""`: the page's own), and which parents are groups. */
    orders: (entry: string) => call<{ lists: Record<string, string[]>; groups: string[] }>("GET", `/api/moves?entry=${encodeURIComponent(entry)}`),
    /** Move a block to just after `after` (null: first) among its siblings. */
    moveItem: (entry: string, id: string, after: string | null) => call<{ ok: true; order: string[]; version: string }>("PATCH", "/api/moves", { entry, id, after }),
    /** A field with formatting, from the page: as the page showed it, and as it was left. */
    setRuns: (entry: string, path: string, shown: Run[], runs: Run[]) => call<{ ok: true; version: string }>("PATCH", "/api/fields", { entry, path, shown, runs }),
    /** A picture replaced everywhere its asset shows. */
    addAsset: (body: { type: string; data: string; width?: number; height?: number; alt?: string; hint?: string }) => call<{ id: string }>("POST", "/api/assets", body),
    replaceAsset: (id: string, body: { version: string; type: string; data: string; width?: number; height?: number }) => call<EntryView>("PUT", `/api/assets?id=${encodeURIComponent(id)}`, body),
    /** Other ways to say the words being edited, from the writer's quick model; nothing is saved. */
    rewrites: (body: { text: string; kind: "plain" | "inline" | "label"; ask?: string; within?: string; page?: string; context?: string; shown?: string[] }) => call<{ options: string[] }>("POST", "/api/rewrites", body),
    /** A site without a corpus: one element's words, in its page's own file. */
    setText: (body: { page: string; before: string; after: string; src?: string; tag?: string }) => call<{ ok: true; file: string; line: number }>("PATCH", "/api/text", body),
    search: (q: string) => call<{ q: string; hits: SearchHit[] }>("GET", `/api/search?q=${encodeURIComponent(q)}`),
    presence: (beat: { tab: string; page: string; title?: string; scope: string; state: "viewing" | "commenting" | "editing"; at?: PresenceAt } | { tab: string; leaving: true }) => call<{ people: Present[] }>("POST", "/api/presence", beat),
    /** `null` when nothing changed since `etag`. */
    async threads(scope: string, etag: string | null): Promise<{ threads: Thread[]; etag: string | null } | null> {
      // What the loader asked for, when it answered for this scope; anything
      // else about it and the comments are asked for as ever.
      const early = takeEarlyThreads();
      if (early && etag === null) {
        try {
          const first = await early;
          const data = first.ok ? ((await first.json()) as { scope?: string; threads: Thread[] }) : null;
          if (data?.scope === scope && Array.isArray(data.threads)) return { threads: data.threads, etag: first.headers.get("ETag") };
        } catch {
          /* asked for again below */
        }
      }
      let res: Response;
      try {
        res = await fetch(`${base}/api/threads?scope=${encodeURIComponent(scope)}`, { credentials: "same-origin", headers: etag ? { "If-None-Match": etag, Accept: "application/json" } : { Accept: "application/json" } });
      } catch {
        throw new ApiError(0, "Can’t reach the Outboard server.");
      }
      if (res.status === 304) return null;
      if (!res.ok) {
        let message = `The server answered ${res.status}.`;
        try {
          message = ((await res.json()) as { error?: string }).error ?? message;
        } catch {
          /* keep */
        }
        throw new ApiError(res.status, message);
      }
      const data = (await res.json()) as { threads: Thread[] };
      return { threads: data.threads, etag: res.headers.get("ETag") };
    },
    /** The release view's report; null when unchanged since `etag`. */
    async releaseReport(slug: string, etag: string | null): Promise<{ report: ReleaseReport; etag: string | null } | null> {
      let res: Response;
      try {
        res = await fetch(`${base}/api/releases/${encodeURIComponent(slug)}/changes`, { credentials: "same-origin", headers: etag ? { "If-None-Match": etag, Accept: "application/json" } : { Accept: "application/json" } });
      } catch {
        throw new ApiError(0, "Can’t reach the Outboard server. Check your connection and try again.");
      }
      if (res.status === 304) return null;
      if (!res.ok) {
        let message = `The server answered ${res.status}.`;
        try {
          message = ((await res.json()) as { error?: string }).error ?? message;
        } catch {
          /* keep */
        }
        throw new ApiError(res.status, message);
      }
      return { report: (await res.json()) as ReleaseReport, etag: res.headers.get("ETag") };
    },
    /** The release's content changes since the build `from`; null when unchanged since `etag`. */
    async live(from: string, etag: string | null): Promise<{ live: LiveChanges; etag: string | null } | null> {
      const res = await fetch(`${base}/api/live?from=${encodeURIComponent(from)}`, { credentials: "same-origin", headers: etag ? { "If-None-Match": etag, Accept: "application/json" } : { Accept: "application/json" } });
      if (res.status === 304) return null;
      if (!res.ok) throw new ApiError(res.status, `The server answered ${res.status}.`);
      return { live: (await res.json()) as LiveChanges, etag: res.headers.get("ETag") };
    },
    createThread: (input: NewThread, onProgress?: (fraction: number) => void) => (input.files?.length && onProgress ? upload<Thread>("/api/threads", input, onProgress) : call<Thread>("POST", "/api/threads", input)),
    reply: (scope: string, n: number, body: string, files?: { name: string; data: string }[], onProgress?: (fraction: number) => void, ref?: CommentRef) =>
      files?.length && onProgress ? upload<Thread>(`${t(scope, n)}/comments`, { body, files, ...(ref ? { ref } : {}) }, onProgress) : call<Thread>("POST", `${t(scope, n)}/comments`, { body, ...(ref ? { ref } : {}) }),
    patch: (scope: string, n: number, change: { resolved?: boolean; tags?: string[] }) => call<Thread>("PATCH", t(scope, n), change),
    /** A review item's action, by label; null undoes it. */
    decide: (scope: string, n: number, action: string | null) => call<Thread>("POST", `${t(scope, n)}/review`, { action }),
    deleteThread: (scope: string, n: number) => call<{ ok: true }>("DELETE", t(scope, n)),
    editComment: (scope: string, n: number, id: string, body: string) => call<Thread>("PATCH", `${t(scope, n)}/comments/${id}`, { body }),
    deleteComment: (scope: string, n: number, id: string) => call<Thread | { ok: true; deleted: true }>("DELETE", `${t(scope, n)}/comments/${id}`),
    createRelease: (name: string) => call<Release>("POST", "/api/releases", { name }),
    /** The release in a few sentences, written now by the writer. */
    releaseSummary: (slug: string) => call<{ summary: string }>("POST", `/api/releases/${encodeURIComponent(slug)}/summary`, {}),
    releaseChanges: <T extends number | undefined = undefined>(slug: string, thread?: T) =>
      call<T extends number ? ReleaseChanges : ReleaseReport>("GET", `/api/releases/${encodeURIComponent(slug)}/changes${thread !== undefined ? `?thread=${thread}` : ""}`),
    /** Every page in a release — changed, commented on, added by hand — and how many changes no one page shows. */
    releasePages: (slug: string) => call<{ pages: ReleasePage[]; sitewide: number }>("GET", `/api/releases/${encodeURIComponent(slug)}/changes?pages=1`),
    /** Add pages to a release by hand, or take them out. */
    keepPages: (slug: string, change: { add?: string[]; remove?: string[]; order?: string[] }) => call<{ pages: string[]; added: string[]; removed: string[] }>("POST", `/api/releases/${encodeURIComponent(slug)}/pages`, change),
    qa: (what: { path: string } | { release: true }) => call<QaReport>("POST", "/api/qa", what),
    /** Publish, told each step as the server takes it: the answer once it's done, the commit the live site builds next with it. */
    async publish(slug: string, onStep: (step: PublishStep) => void = () => {}): Promise<PublishAnswer> {
      let res: Response;
      try {
        res = await fetch(`${base}/api/releases/${encodeURIComponent(slug)}/publish`, { method: "POST", credentials: "same-origin", headers: { Accept: "application/x-ndjson", "Content-Type": "application/json" }, body: "{}" });
      } catch {
        throw new ApiError(0, "Can’t reach the Outboard server. Check your connection and try again.");
      }
      // Refused before it began (a role, a sign-in): one JSON answer.
      if (!res.ok || !res.body || !(res.headers.get("content-type") ?? "").includes("ndjson")) {
        const data = (await res.json().catch(() => null)) as { error?: string } | PublishAnswer | null;
        if (!res.ok) throw new ApiError(res.status, data && "error" in data && typeof data.error === "string" ? data.error : `The server answered ${res.status}.`);
        return data as PublishAnswer;
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = "";
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (value) rest += value;
        const lines = rest.split("\n");
        rest = done ? "" : lines.pop()!;
        for (const l of lines) {
          if (!l.trim()) continue;
          const m = JSON.parse(l) as { step?: PublishStep; done?: PublishAnswer; status?: number; error?: string };
          if (m.step) onStep(m.step);
          else if (m.done) return m.done;
          else if (m.error) throw new ApiError(m.status ?? 500, m.error);
        }
        if (done) break;
      }
      throw new ApiError(0, "The connection closed before the publish answered. Reload to see whether it went through.");
    },
    /** Where a publish is on its way to the live site. */
    published: (commit: string) => call<PublishedBuild>("GET", `/api/published?commit=${encodeURIComponent(commit)}`),
    /** Start an undo of a published release, or a roll back to before it. */
    undoRelease: (slug: string, before: boolean) => call<Release>("POST", `/api/releases/${encodeURIComponent(slug)}/undo`, { before }),
    deleteRelease: (slug: string) => call<{ release: Release; active: string }>("DELETE", `/api/releases/${encodeURIComponent(slug)}`),
    bringLive: (slug: string) => call<{ release: Release; files: string[] }>("POST", `/api/releases/${encodeURIComponent(slug)}/update`, {}),
    move: (slug: string, files: string[], to: string) => call<{ release: Release; to: Release; files: string[] }>("POST", `/api/releases/${encodeURIComponent(slug)}/move`, { files, to }),
    /** No `files`: every change in the release. */
    discard: (slug: string, files?: string[], part?: string) => call<{ release: Release; files: string[] }>("POST", `/api/releases/${encodeURIComponent(slug)}/discard`, files ? { files, ...(part ? { part } : {}) } : {}),
    activate: (slug: string, path: string) => call<{ active: string; go: string | null }>("POST", `/api/releases/${encodeURIComponent(slug)}/activate`, { path }),
    /** `then`: where to go to finish, when this session was handed over from another deployment. */
    signOut: (next: string) => call<{ ok: true; then?: string }>("POST", "/api/auth/signout", { next }),
    fileUrl: (scope: string, name: string) => `${base}/api/files/${encodeURIComponent(scope)}/${encodeURIComponent(name)}`,
  };
}
