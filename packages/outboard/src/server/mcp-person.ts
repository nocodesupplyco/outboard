// A person's tools over MCP (contracts §5): Claude Code acting
// for someone signed in to Outboard. Every tool is requests to Outboard's own
// HTTP API, made in process as that person, so a tool does exactly what the
// overlay would — the same role checks, the same commits by them, the same
// agent kicks and records — and fails in the route's own words.

import { roleOf } from "./config.js";
import { attachedFiles, pageUrl, text, ToolError, type Content, type Toolset, type ToolResult } from "./mcp.js";
import type { OutboardService } from "./service.js";
import { sniffImage } from "./screenshots.js";
import { excerpt, isScope, parseThreadId } from "./threads.js";
import type { Release, Thread, User } from "./types.js";

export interface PersonDeps {
  service: OutboardService;
  user: User;
  /** One request to Outboard's HTTP API as the person: `path` under the base
   *  path (`/api/threads`). `scope` rides as their release for that request
   *  on a hosted store. */
  api(method: string, path: string, body?: unknown, scope?: string): Promise<Response>;
  /** Where page paths resolve. */
  siteUrl(): Promise<string>;
}

const THREAD = { type: "string", description: "A thread id, `<scope>/<n>`: `main/3` in general feedback, `spring-launch/2` in a release." };
const THREADS = { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100, description: "Thread ids, `<scope>/<n>`." };
const SCOPE = { type: "string", description: "A release's slug, or `main` for general feedback." };

export const PERSON_TOOLS = [
  {
    name: "list_threads",
    title: "List threads",
    description:
      "Comments on the site, newest activity first: id, page, who started it, an excerpt, replies, the last reply, tags, and the agent's state. Without `scope`: general feedback and every release still in draft. Narrow by status (default open), page, tag, words, or `mine` (threads you started, replied in or are mentioned in).",
    inputSchema: {
      type: "object",
      properties: {
        scope: SCOPE,
        status: { type: "string", enum: ["open", "resolved", "all"] },
        page: { type: "string", description: "A page path, e.g. `/pricing`, or a prefix ending in `*`, e.g. `/blog/*`." },
        tag: { type: "string" },
        query: { type: "string", description: "Words to find in the comments or the page's path and title." },
        mine: { type: "boolean" },
        limit: { type: "number", description: "Default 50, at most 200." },
        offset: { type: "number" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_thread",
    title: "Get thread",
    description: "One thread in full: every comment, the page and its URL, the element it's pinned to (selector, source file and line, corpus entry and field), the branch to commit a change on, and the screenshot as an image.",
    inputSchema: { type: "object", properties: { thread: THREAD }, required: ["thread"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "comment",
    title: "Comment",
    description: "Start a thread on a page, as you. Mention an agent (`@claude`) to ask it for a change.",
    inputSchema: {
      type: "object",
      properties: {
        page: { type: "string", description: "The page's path, e.g. `/pricing`." },
        body: { type: "string", description: "Markdown." },
        scope: { ...SCOPE, description: "A release's slug, or `main` (default) for general feedback." },
        selector: { type: "string", description: "A CSS selector to pin the comment to an element. Default: the page." },
      },
      required: ["page", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "reply",
    title: "Reply",
    description: "Reply on a thread, as you. A reply to a resolved thread reopens it; a mention of an agent asks it.",
    inputSchema: { type: "object", properties: { thread: THREAD, body: { type: "string", description: "Markdown." } }, required: ["thread", "body"], additionalProperties: false },
  },
  {
    name: "resolve",
    title: "Resolve",
    description: "Resolve threads whose request is done or answered. One commit per thread.",
    inputSchema: { type: "object", properties: { threads: THREADS }, required: ["threads"], additionalProperties: false },
  },
  {
    name: "reopen",
    title: "Reopen",
    description: "Reopen resolved threads. One commit per thread.",
    inputSchema: { type: "object", properties: { threads: THREADS }, required: ["threads"], additionalProperties: false },
  },
  {
    name: "tag",
    title: "Tag",
    description: "Add and remove tags on threads. One commit per thread that changed.",
    inputSchema: {
      type: "object",
      properties: { threads: THREADS, add: { type: "array", items: { type: "string" } }, remove: { type: "array", items: { type: "string" } } },
      required: ["threads"],
      additionalProperties: false,
    },
  },
  {
    name: "find_content",
    title: "Find content",
    description:
      "Find the words on the site to change: with `query`, the pages and content entries whose text matches, each with a snippet; without, every page and entry. An item with an entry `id` (`pages/pricing`, `posts/launch`, `globals/footer`, `claim.price-team`) can be read and edited with read_content and edit_content.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words to find (two characters or more)." }, scope: { ...SCOPE, description: "A release's slug, or `main` for general updates. Default: general updates." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_content",
    title: "Read content",
    description:
      "One content entry as it stands in the draft: a page as Markdown (`title`, `description`, `body`), a Markdown or JSON entry as its `fields` (path, label, value, whether it can be edited, and how: its `kind` (number, boolean, date, choice with `options`, list with `items`, entry reference with `collection`); `missing` for one the collection declares but the entry lacks) and `body`, a claim's `statement` and `value`, a picture's `alt`. Its `version` goes back with edit_content.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "The entry's id, from find_content." }, scope: { ...SCOPE, description: "A release's slug, or `main` for general updates. Default: general updates." } }, required: ["id"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "edit_content",
    title: "Edit content",
    description:
      "Change an entry's words, as you, in one commit on the draft. Read it first and send its `version`; give only what changes. A page: `title`, `description`, `body` (the whole Markdown body as read_content gave it, block markers kept). A Markdown or JSON entry: `fields` by path (a list's value is its whole list of strings; a switch `true` or `false`; a date YYYY-MM-DD; a declared field the entry lacks is added), and `body`. A claim: `statement`, `value` (every sentence citing it carries the new figure). A picture: `alt`. The content check runs on publish; a change that doesn't fit the content model is refused with why.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        version: { type: "string", description: "The `version` read_content returned." },
        scope: { ...SCOPE, description: "A release's slug, or `main` for general updates. Default: general updates." },
        title: { type: "string" },
        description: { type: "string" },
        body: { type: "string", description: "Markdown." },
        fields: { type: "array", items: { type: "object", properties: { path: { type: "string" }, value: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "A string; a list field's items as an array of strings." } }, required: ["path", "value"], additionalProperties: false } },
        statement: { type: "string" },
        value: { type: "string" },
        alt: { type: "string" },
      },
      required: ["id", "version"],
      additionalProperties: false,
    },
  },
  {
    name: "list_releases",
    title: "List releases",
    description: "The site's releases: slug, name, draft or published, who started it, its proposed change and preview, and its open threads.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_release",
    title: "Create release",
    description: "Start a release: a draft of the site, on its own branch, that publishes as one. Locally, Outboard checks its branch out.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "e.g. “Spring launch”." } }, required: ["name"], additionalProperties: false },
  },
  {
    name: "release_changes",
    title: "Release changes",
    description: "What a release changes, in plain words (content first, then code), its conversation, and the content check a publish has to pass.",
    inputSchema: { type: "object", properties: { release: { type: "string", description: "The release's slug." } }, required: ["release"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "release_pages",
    title: "Release pages",
    description: "The pages in a release — those it changed, those commented on in it, and those added by hand — each with what the release did to it and its open comments. `add` puts pages in the release before anything changes on them (they show at the top of Pages and on the canvas); `remove` takes hand-added pages out again. A page the release changed or was commented on stays in it.",
    inputSchema: {
      type: "object",
      properties: {
        release: { type: "string", description: "The release's slug, or `main` for general updates on a hosted site." },
        add: { type: "array", items: { type: "string" }, maxItems: 50, description: "Page paths to add, e.g. `/pricing`." },
        remove: { type: "array", items: { type: "string" }, maxItems: 50, description: "Hand-added page paths to take out." },
      },
      required: ["release"],
      additionalProperties: false,
    },
  },
  {
    name: "publish",
    title: "Publish",
    description: "Publish a release to the live site, after its content check passes. Only when the person you work for asks for it.",
    inputSchema: { type: "object", properties: { release: { type: "string", description: "The release's slug." } }, required: ["release"], additionalProperties: false },
  },
  {
    name: "qa_page",
    title: "QA a page",
    description: "Check a page (links, images, headings, alt text, spelling), or with `release: true` every page a release changed. Each finding is filed as a comment.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "The page's path, e.g. `/pricing`." }, scope: SCOPE, release: { type: "boolean", description: "Every page the release `scope` changed." } },
      additionalProperties: false,
    },
  },
] as const;

interface ThreadRow {
  id: string;
  page: string;
  title?: string;
  open: boolean;
  by: string;
  at: string;
  excerpt: string;
  replies: number;
  last?: { by: string; at: string; excerpt: string };
  tags: string[];
  agent?: string;
  asked?: number;
  qa?: string;
  request?: "page";
}

const lastActivity = (t: Thread) => [t.comments.at(-1)?.at ?? "", t.resolved?.at ?? ""].sort().at(-1)!;

function row(t: Thread): ThreadRow {
  const first = t.comments[0];
  const last = t.comments.length > 1 ? t.comments.at(-1) : undefined;
  return {
    id: t.id,
    page: t.page.path,
    ...(t.page.title ? { title: t.page.title } : {}),
    open: !t.resolved,
    by: first?.author ?? "",
    at: first?.at ?? "",
    excerpt: excerpt(first?.body ?? ""),
    replies: Math.max(0, t.comments.length - 1),
    ...(last ? { last: { by: last.author, at: last.at, excerpt: excerpt(last.body) } } : {}),
    tags: t.tags.map((x) => x.name),
    ...(t.agent ? { agent: `${t.agent.id}: ${t.agent.state}` } : {}),
    ...(t.qa ? { qa: t.qa.check } : {}),
    ...(t.request ? { request: t.request.kind } : {}),
  };
}

const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

type EntryField = { path: string; value: string; editable: boolean; kind?: string; items?: string[] };
type EntryDocLike = { kind: string; fields?: EntryField[]; [key: string]: unknown };

/** The entry's document with the tool's changes in it: only what was given, and only what its kind holds. */
function editedDoc(doc: EntryDocLike, args: Record<string, unknown>): EntryDocLike {
  const given = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : undefined);
  const allowed: Record<string, string[]> = { page: ["title", "description", "body"], markdown: ["fields", "body"], json: ["fields"], claim: ["statement", "value"], asset: ["alt"] };
  const keys = allowed[doc.kind] ?? [];
  const asked = ["title", "description", "body", "fields", "statement", "value", "alt"].filter((k) => args[k] !== undefined);
  const wrong = asked.filter((k) => !keys.includes(k));
  if (wrong.length) throw new ToolError(`A ${doc.kind === "json" ? "JSON entry" : doc.kind === "markdown" ? "Markdown entry" : doc.kind} takes ${keys.map((k) => `\`${k}\``).join(", ")}, not ${wrong.map((k) => `\`${k}\``).join(", ")}.`);
  if (asked.length === 0) throw new ToolError(`Give what changes: ${keys.map((k) => `\`${k}\``).join(", ")}.`);
  const next: EntryDocLike = { ...doc };
  for (const k of ["title", "description", "body", "statement", "value", "alt"]) if (given(k) !== undefined && keys.includes(k)) next[k] = given(k);
  if (Array.isArray(args.fields)) {
    const fields = (doc.fields ?? []).map((f) => ({ ...f }));
    for (const change of args.fields as { path?: unknown; value?: unknown }[]) {
      const field = fields.find((f) => f.path === change.path);
      if (!field) throw new ToolError(`There is no field \`${String(change.path)}\`; read_content lists them.`);
      if (!field.editable) throw new ToolError(`\`${field.path}\` can’t be edited: it is machinery, or cites a claim.`);
      // A list takes its items; every other field a string, a switch "true" or "false".
      if (field.kind === "list" && Array.isArray(change.value) && change.value.every((v) => typeof v === "string")) {
        field.items = change.value as string[];
        field.value = field.items.join(", ");
        continue;
      }
      if (typeof change.value !== "string") throw new ToolError(`\`${field.path}\` takes ${field.kind === "list" ? "a list of strings" : "a string"}.`);
      field.value = change.value;
      if (field.kind === "list") delete field.items;
    }
    next.fields = fields;
  }
  return next;
}

export function personToolset(deps: PersonDeps): Toolset {
  const { service, user } = deps;

  /** A route's JSON, or its refusal as the tool's error. */
  async function api<T>(method: string, path: string, body?: unknown, scope?: string): Promise<T> {
    const res = await deps.api(method, path, body, scope);
    const raw = await res.text();
    let data: unknown = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const d = (data ?? {}) as { error?: unknown; check?: unknown };
      const why = typeof d.error === "string" ? d.error : `Outboard answered ${res.status}.`;
      throw new ToolError(d.check ? `${why}\n\n${JSON.stringify(d.check, null, 2)}` : why);
    }
    return data as T;
  }

  const scopeArg = (v: unknown, fallback?: string): string => {
    if (v === undefined && fallback !== undefined) return fallback;
    if (!isScope(v)) throw new ToolError("`scope` must be a release's slug or `main`.");
    return v;
  };
  const threadsOf = async (scope: string) => (await api<{ threads: Thread[] }>("GET", `/api/threads?scope=${encodeURIComponent(scope)}`)).threads;
  const releases = async () => (await api<{ active: string; releases: Release[] }>("GET", "/api/releases"));
  /** The draft content tools work on: locally only the checked-out one, which is what the routes read. */
  const contentScope = async (v: unknown): Promise<string> => {
    const scope = scopeArg(v, "main");
    if (v !== undefined && service.store.switchTo) {
      const { active } = await releases();
      if (active !== scope) throw new ToolError(`Here content is read and saved on the checked-out draft, ${active === "main" ? "the published site’s branch" : `“${active}”`}. Switch to ${scope === "main" ? "general feedback" : `“${scope}”`} first, or leave out \`scope\`.`);
    }
    return scope;
  };
  const threadPath = (id: { scope: string; number: number }) => `/api/threads/${encodeURIComponent(id.scope)}/${id.number}`;

  /** Each id parsed and found, scope by scope; a bad or missing one is said, not thrown. */
  async function many(raw: unknown, each: (thread: Thread) => Promise<string>): Promise<ToolResult> {
    const ids = strings(raw);
    if (ids.length === 0) throw new ToolError("`threads` must list thread ids like `main/3`.");
    if (ids.length > 100) throw new ToolError("At most 100 threads at once.");
    const lists = new Map<string, Thread[]>();
    const lines: string[] = [];
    let failed = 0;
    for (const id of ids) {
      const parsed = parseThreadId(id);
      try {
        if (!parsed) throw new ToolError(`“${id}” isn’t a thread id like main/3.`);
        if (!lists.has(parsed.scope)) lists.set(parsed.scope, await threadsOf(parsed.scope));
        const thread = lists.get(parsed.scope)!.find((t) => t.number === parsed.number);
        if (!thread) throw new ToolError(`${id}: there is no such thread.`);
        lines.push(await each(thread));
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        failed++;
        lines.push(error.message.startsWith(`${id}:`) || !parsed ? error.message : `${id}: ${error.message}`);
      }
    }
    return { content: [text(lines.join("\n"))], ...(failed === ids.length ? { isError: true } : {}) };
  }

  async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    switch (name) {
      case "list_threads": {
        const scopes = args.scope !== undefined ? [scopeArg(args.scope)] : ["main", ...(await releases()).releases.filter((r) => !r.published).map((r) => r.slug)];
        const status = args.status ?? "open";
        if (status !== "open" && status !== "resolved" && status !== "all") throw new ToolError("`status` must be open, resolved or all.");
        const page = typeof args.page === "string" ? args.page : null;
        const tag = typeof args.tag === "string" ? args.tag.toLowerCase() : null;
        const query = typeof args.query === "string" ? args.query.toLowerCase().trim() : "";
        const limit = Math.min(200, Math.max(1, Math.floor(typeof args.limit === "number" ? args.limit : 50)));
        const offset = Math.max(0, Math.floor(typeof args.offset === "number" ? args.offset : 0));
        const all: Thread[] = [];
        for (const scope of scopes) all.push(...(await threadsOf(scope)));
        const found = all
          .filter((t) => (status === "all" ? true : status === "open" ? !t.resolved : !!t.resolved))
          .filter((t) => (page === null ? true : page.endsWith("*") ? t.page.path.startsWith(page.slice(0, -1)) : t.page.path === page))
          .filter((t) => (tag === null ? true : t.tags.some((x) => x.name === tag)))
          .filter((t) => (query === "" ? true : [t.page.path, t.page.title ?? "", ...t.comments.map((c) => c.body)].some((s) => s.toLowerCase().includes(query))))
          .filter((t) => (args.mine === true ? t.comments.some((c) => c.author === user.handle || c.mentions?.includes(user.handle)) : true))
          // Newest activity first; at the same moment, the newer thread.
          .sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)) || (a.scope === b.scope ? b.number - a.number : a.scope.localeCompare(b.scope)));
        const shown = found.slice(offset, offset + limit);
        return { content: [text({ total: found.length, ...(found.length > shown.length ? { offset, shown: shown.length } : {}), threads: shown.map(row) })] };
      }
      case "get_thread": {
        const parsed = parseThreadId(args.thread);
        if (!parsed) throw new ToolError("`thread` must be a thread id like `main/3`.");
        const thread = await service.thread(parsed.scope, parsed.number);
        const branch = await service.workBranch(parsed.scope);
        const { $schema: _, ...rest } = thread;
        const attached = await attachedFiles(service, thread);
        const content: Content[] = [text({ ...rest, branch, pageUrl: pageUrl(thread, await deps.siteUrl()), ...(attached.files.length ? { files: attached.files } : {}) })];
        if (thread.screenshot) {
          const bytes = await service.readFile(thread.scope, thread.screenshot);
          const type = bytes ? sniffImage(bytes) : null;
          if (bytes && type) content.push({ type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: type });
        }
        return { content: [...content, ...attached.content] };
      }
      case "comment": {
        const path = typeof args.page === "string" ? args.page.split(/[?#]/)[0]! : "";
        if (!path.startsWith("/")) throw new ToolError("`page` must be a path like /pricing.");
        const scope = scopeArg(args.scope, "main");
        const selector = typeof args.selector === "string" && args.selector.trim() ? args.selector.trim() : null;
        const thread = await api<Thread>("POST", "/api/threads", { page: { path }, anchor: selector ? { selector, offset: { x: 0.5, y: 0.5 } } : null, meta: {}, body: args.body, scope }, scope);
        return { content: [text(`Started ${thread.id} on ${path}.${thread.agent ? ` ${thread.agent.id} has the request.` : ""}`)] };
      }
      case "reply": {
        const parsed = parseThreadId(args.thread);
        if (!parsed) throw new ToolError("`thread` must be a thread id like `main/3`.");
        const thread = await api<Thread>("POST", `${threadPath(parsed)}/comments`, { body: args.body }, parsed.scope);
        return { content: [text(`Replied on ${thread.id}.${thread.agent?.state === "queued" ? ` ${thread.agent.id} has the request.` : ""}`)] };
      }
      case "resolve":
      case "reopen": {
        const resolved = name === "resolve";
        return many(args.threads, async (t) => {
          if (!!t.resolved === resolved) return `${t.id}: already ${resolved ? "resolved" : "open"}.`;
          await api("PATCH", threadPath(t), { resolved }, t.scope);
          return `${t.id}: ${resolved ? "resolved" : "reopened"}.`;
        });
      }
      case "tag": {
        const add = strings(args.add).map((s) => s.toLowerCase().trim());
        const remove = new Set(strings(args.remove).map((s) => s.toLowerCase().trim()));
        if (add.length === 0 && remove.size === 0) throw new ToolError("Give tags to `add` or `remove`.");
        return many(args.threads, async (t) => {
          const names = [...t.tags.map((x) => x.name), ...add].filter((n, i, all) => !remove.has(n) && all.indexOf(n) === i);
          if (JSON.stringify(names) === JSON.stringify(t.tags.map((x) => x.name))) return `${t.id}: unchanged.`;
          const next = await api<Thread>("PATCH", threadPath(t), { tags: names }, t.scope);
          return `${t.id}: ${next.tags.map((x) => x.name).join(", ") || "no tags"}.`;
        });
      }
      case "list_releases": {
        const { active, releases: list } = await releases();
        const rows = [];
        for (const r of list) {
          const open = r.published ? undefined : (await threadsOf(r.slug).catch(() => [])).filter((t) => !t.resolved).length;
          const preview = !r.published && service.store.preview ? await service.store.preview(r.branch).catch(() => null) : null;
          rows.push({
            slug: r.slug,
            name: r.name,
            status: r.published ? "published" : "draft",
            branch: r.branch,
            startedBy: r.createdBy,
            startedAt: r.createdAt,
            ...(r.published ? { publishedBy: r.published.by, publishedAt: r.published.at } : {}),
            ...(r.pr ? { proposedChange: r.pr } : {}),
            ...(preview?.url ? { preview: preview.url, previewIsCurrent: preview.current } : {}),
            ...(open !== undefined ? { openThreads: open } : {}),
          });
        }
        return { content: [text({ active, releases: rows })] };
      }
      case "create_release": {
        const release = await api<Release>("POST", "/api/releases", { name: args.name });
        const local = service.store.switchTo ? " Its branch is checked out now." : "";
        return { content: [text(`Started “${release.name}” (${release.slug}) on ${release.branch}.${local}${release.pr ? ` Proposed change: ${release.pr}` : ""}`)] };
      }
      case "release_changes": {
        const slug = scopeArg(args.release);
        return { content: [text(await api("GET", `/api/releases/${encodeURIComponent(slug)}/changes`))] };
      }
      case "release_pages": {
        const slug = scopeArg(args.release);
        const paths = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
        const add = paths(args.add);
        const remove = paths(args.remove);
        let note = "";
        if (add.length + remove.length > 0) {
          const done = await api<{ added: string[]; removed: string[] }>("POST", `/api/releases/${encodeURIComponent(slug)}/pages`, { add, remove }, slug);
          note = [done.added.length ? `Added ${done.added.join(", ")}.` : "", done.removed.length ? `Took out ${done.removed.join(", ")}.` : "", done.added.length + done.removed.length === 0 ? "Nothing changed: those pages were already as asked." : ""].filter(Boolean).join(" ");
        }
        const list = await api<{ pages: unknown[]; sitewide: number }>("GET", `/api/releases/${encodeURIComponent(slug)}/changes?pages=1`);
        return { content: [...(note ? [text(note)] : []), text(list)] };
      }
      case "publish": {
        const slug = scopeArg(args.release);
        const done = await api<{ release: Release; note?: string }>("POST", `/api/releases/${encodeURIComponent(slug)}/publish`, {}, slug);
        return { content: [text(`Published “${done.release.name}”.${done.note ? ` ${done.note}` : ""}`)] };
      }
      case "find_content": {
        const scope = await contentScope(args.scope);
        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (query.length === 1) throw new ToolError("`query` needs two characters or more.");
        if (query) {
          const { hits } = await api<{ hits: { kind: string; id: string; title: string; path?: string; snippet: string }[] }>("GET", `/api/search?q=${encodeURIComponent(query)}`, undefined, scope);
          return { content: [text({ hits: hits.map(({ kind, id, title, path, snippet }) => ({ kind, id, title, ...(path ? { path } : {}), snippet })) })] };
        }
        const index = await api<{ pages: unknown[]; corpus: null | { items: unknown[] } }>("GET", "/api/index", undefined, scope);
        return { content: [text({ pages: index.pages, entries: index.corpus?.items ?? [], ...(index.corpus ? {} : { note: "This site has no content entries, so its words live in its pages' own files: comment on the page and mention an agent to change them." }) })] };
      }
      case "read_content": {
        const scope = await contentScope(args.scope);
        if (typeof args.id !== "string" || !args.id) throw new ToolError("Give the entry's `id`, from find_content.");
        return { content: [text(await api("GET", `/api/entries?id=${encodeURIComponent(args.id)}`, undefined, scope))] };
      }
      case "edit_content": {
        const scope = await contentScope(args.scope);
        if (typeof args.id !== "string" || !args.id || typeof args.version !== "string") throw new ToolError("Give the entry's `id` and the `version` read_content returned.");
        const id = args.id;
        const view = await api<{ version: string; readOnly?: string; doc: EntryDocLike }>("GET", `/api/entries?id=${encodeURIComponent(id)}`, undefined, scope);
        if (view.readOnly) throw new ToolError(view.readOnly);
        const doc = editedDoc(view.doc, args);
        const saved = await api<{ version: string }>("PUT", `/api/entries?id=${encodeURIComponent(id)}`, { version: args.version, doc }, scope);
        const where = scope === "main" ? (service.store.switchTo ? "the checked-out draft" : "general updates") : `the draft “${scope}”`;
        return { content: [text(`Saved ${id} as a commit by ${user.name} on ${where}. Its version is now ${saved.version}.`)] };
      }
      case "qa_page": {
        const scope = args.scope === undefined ? undefined : scopeArg(args.scope);
        if (scope !== undefined && service.store.switchTo) {
          // Locally the dev server renders the checkout, so that is what QA reads.
          const { active } = await releases();
          if (active !== scope) throw new ToolError(`Here QA reads the pages the dev server renders, which are ${active === "main" ? "the published site’s" : `the draft “${active}”’s`}. Switch to ${scope === "main" ? "general feedback" : `“${scope}”`} first, or leave out \`scope\`.`);
        }
        if (args.release !== true && typeof args.path !== "string") throw new ToolError("Give a page `path`, or `release: true` with the release's `scope`.");
        const result = await api<{ checked: unknown[]; filed: number; skipped: string[] }>("POST", "/api/qa", args.release === true ? { release: true } : { path: args.path }, scope);
        return { content: [text(result)] };
      }
    }
    throw new ToolError(`Unknown tool ${name}`);
  }

  return {
    tools: PERSON_TOOLS,
    prompts: [],
    async instructions() {
      const { config } = await service.settings();
      const role = roleOf(config, user);
      const can = [role.edit ? "edit and start releases" : null, role.publish ? "publish" : null, role.manage ? "manage Outboard" : null].filter(Boolean);
      const asks = role.agent === "none" ? "Their mentions of an agent stay mentions." : role.agent === "content" ? "A mention of an agent asks it for content changes only." : "A mention of an agent asks it for any change.";
      const agents = config.agents.map((a) => `@${a.id}`).join(", ");
      return [
        `Outboard for ${config.site.name}. You act for ${user.name} (@${user.handle}), as them: everything you do here is a commit by them, the same one Outboard makes when they do it on the site. Their role, ${role.label}, lets them comment${can.length ? `, ${can.join(", ")}` : ""}. ${asks}`,
        `Threads are \`<scope>/<n>\`: \`main\` is general feedback on the live site, any other scope a release — a draft of the site on its own branch. Write replies in plain words for the people who left the comments. Resolve a thread when what it asks is done or answered, never only to tidy up. Agents here: ${agents}.`,
        role.edit
          ? `To change the site's words, find them with find_content, read the entry with read_content and save with edit_content: each save is a commit by ${user.name} on the draft. For anything beyond words (a design, a layout, code), comment on the page and mention an agent. A developer working in the repository can also commit on the branch get_thread names. Publish only when ${user.name} asks you to.`
          : `${user.name}'s role can comment but not edit, so ask for changes in a comment, mentioning an agent.`,
      ].join("\n\n");
    },
    prompt: async () => null,
    call,
  };
}
