// Threads as pure functions (contracts §1). No IO and no node imports:
// the overlay imports this file to derive the same tabs, counts and labels
// the server does.

import type { AgentAllowance, Anchor, AgentConfig, AgentState, Comment, CommentKind, CommentRef, Release, Tab, Tag, Thread, ThreadAgent } from "./types.js";

export const SCOPE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isScope(value: unknown): value is string {
  return typeof value === "string" && SCOPE.test(value);
}

export function parseThreadId(id: unknown): { scope: string; number: number } | null {
  if (typeof id !== "string") return null;
  const m = /^([a-z0-9][a-z0-9-]{0,63})\/([1-9][0-9]{0,8})$/.exec(id);
  if (!m) return null;
  return { scope: m[1]!, number: Number(m[2]) };
}

/** The tab a thread sits in — derived, never stored. */
export function tabOf(thread: Pick<Thread, "resolved" | "agent">): Tab {
  if (thread.resolved) return "resolved";
  if (thread.agent && (thread.agent.state === "queued" || thread.agent.state === "working")) return "queued";
  return "open";
}

export function tabCounts(threads: Pick<Thread, "resolved" | "agent">[]): Record<Tab, number> {
  const counts: Record<Tab, number> = { open: 0, queued: 0, resolved: 0 };
  for (const t of threads) counts[tabOf(t)]++;
  return counts;
}

/** The General updates publish a resolved thread went live with:
 *  the first at or after its resolve. Null while it's open, or resolved
 *  since the last publish — still in the draft. `publishes` oldest first. */
export function publishOf(thread: Pick<Thread, "resolved">, publishes: readonly { by: string; at: string }[] | undefined): { by: string; at: string } | null {
  const at = thread.resolved?.at;
  if (!at || !publishes) return null;
  return publishes.find((p) => p.at >= at) ?? null;
}

/** Whether a resolved General updates thread is live already: it
 *  went with a publish (`publishOf`), or was resolved before the draft
 *  began — or while nothing is in draft. "live" when no publish record
 *  says when; null while it's open or in the draft. */
export function liveOf(thread: Pick<Thread, "resolved">, general: Pick<Release, "publishes" | "draftSince"> | null | undefined): { by: string; at: string } | "live" | null {
  const at = thread.resolved?.at;
  if (!at || !general) return null;
  const published = publishOf(thread, general.publishes);
  if (published) return published;
  if (general.draftSince === null || (general.draftSince !== undefined && at < general.draftSince)) return "live";
  return null;
}

/** A release's comments as its chat counts them: every thread in
 *  the chat's tabs — replies belong to their thread, review items read in
 *  the inbox, and General updates' comments already live sit in Resolved's
 *  history, not the tabs. `general` is the General updates record, null
 *  for any other release. */
export function conversationOf(threads: readonly Pick<Thread, "resolved" | "review">[], general: Pick<Release, "publishes" | "draftSince"> | null | undefined): { total: number; open: number } {
  const current = threads.filter((t) => !t.review && !liveOf(t, general));
  return { total: current.length, open: current.filter((t) => !t.resolved).length };
}

/** The next number in a scope: max + 1 over the names `<n>.json`. */
export function nextNumber(fileNames: string[]): number {
  let max = 0;
  for (const name of fileNames) {
    const m = /^([1-9][0-9]*)\.json$/.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

/** @handles in a body that name a known user or agent, in order, once each.
 *  A mention starts the text or follows whitespace or an opening bracket,
 *  so `ana@example.com` mentions nobody. */
export function parseMentions(body: string, known: Iterable<string>): string[] {
  const names = new Set([...known].map((k) => k.toLowerCase()));
  const found: string[] = [];
  const re = /(^|[\s([{"'“‘])@([a-zA-Z0-9][a-zA-Z0-9-]*)/g;
  for (const m of body.matchAll(re)) {
    const handle = m[2]!.toLowerCase().replace(/-+$/, "");
    if (names.has(handle) && !found.includes(handle)) found.push(handle);
  }
  return found;
}

/** The next comment id on a thread: c1, c2, … never reused. */
export function nextCommentId(comments: Comment[]): string {
  let max = 0;
  for (const c of comments) {
    const m = /^c([0-9]+)$/.exec(c.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `c${max + 1}`;
}

export interface NewThreadInput {
  scope: string;
  number: number;
  page: Thread["page"];
  anchor: Thread["anchor"];
  meta: Thread["meta"];
  body: string;
  author: string;
  at: string;
  /** Lowercase user handles and agent ids that may be mentioned. */
  known: string[];
  agents: AgentConfig[];
  screenshot?: string | null;
  /** The first comment's attached files, by their stored names. */
  attachments?: string[];
  tags?: Tag[];
  request?: Thread["request"];
  /** What the author's role lets a mention ask for (default: anything). */
  allow?: "none" | AgentAllowance;
}

export function createThread(input: NewThreadInput): Thread {
  const mentions = parseMentions(input.body, input.known);
  const comment: Comment = { id: "c1", author: input.author, body: input.body, ...(mentions.length > 0 ? { mentions } : {}), ...(input.attachments?.length ? { attachments: input.attachments } : {}), at: input.at };
  const thread: Thread = {
    $schema: "outboard-thread/v0.1",
    id: `${input.scope}/${input.number}`,
    scope: input.scope,
    number: input.number,
    page: input.page,
    anchor: input.anchor,
    meta: input.meta,
    screenshot: input.screenshot ?? null,
    tags: input.tags ?? [],
    comments: [comment],
    agent: null,
    resolved: null,
    ...(input.request ? { request: input.request } : {}),
  };
  const allow = input.allow ?? "anything";
  const queued = applyMentions(thread, mentions, input.agents, input.author, input.at, allow);
  // A page request is for an agent whether or not it names one, and so is a
  // chat message asking for QA: the site's default agent takes it.
  const first = defaultAgent(input.agents);
  const forAgent = input.request?.kind === "page" || (isChat(thread) && !input.agents.some((a) => a.id === input.author) && qaAsk(input.body) !== null);
  if (forAgent && !queued.agent && first && allow !== "none") {
    return { ...queued, agent: { id: first.id, state: "queued", requestedBy: input.author, requestedAt: input.at, updatedAt: input.at, ...(allow === "content" ? { allow } : {}) } };
  }
  return queued;
}

/** What QA a request asks for, when that is all it asks: "QA this
 *  page", "run QA on /pricing", "proofread all the pages in this release".
 *  `page` is the thread's page, `release` every page its release points at,
 *  a path that page. Null for anything else — a question about QA, or QA
 *  and something more ("QA this page and fix the typos") — which the
 *  agent's model reads, and runs QA from with its run_qa tool. */
export type QaAsk = { page: "this" } | { page: "release" } | { path: string };
export function qaAsk(text: string): QaAsk | null {
  const t = text.replace(/(^|\s)@[a-z0-9-]+/gi, " ").replace(/\s+/g, " ").trim();
  if (!t || t.length > 120) return null;
  if (!/\b(?:qa|proof-?read|spell-?check)\b/i.test(t) && !/\bcheck\b.*\b(?:problems|issues|errors|typos|spelling|broken links?)\b/i.test(t)) return null;
  // More than QA, or a question about it: the model's to read.
  if (/\b(?:fix|fixes|change|rewrite|update|edit|add|remove|delete|make|write|replace|then|why|what|how|explain|tell)\b/i.test(t)) return null;
  if (/\b(?:release|draft|all (?:of )?(?:the |its )?pages|every page|each page|the pages|its pages)\b/i.test(t)) return { page: "release" };
  const path = /(?:^|\s)(\/[a-z0-9._~\-/]*)/i.exec(t)?.[1];
  if (path) return { path: path.length > 1 ? path.replace(/\/+$/, "") : path };
  if (/\bhome ?page\b/i.test(t)) return { path: "/" };
  // Another page by name ("the pricing page"): the model finds which.
  if (/\b(?!this\b|the\b|that\b|a\b|one\b|current\b|whole\b|entire\b)[a-z-]+ page\b/i.test(t)) return null;
  return { page: "this" };
}

/** A message in the release's chat: pinned to nothing, and neither
 *  a new-page request nor a review item. */
export function isChat(thread: Pick<Thread, "anchor" | "request" | "review">): boolean {
  return !thread.anchor && !thread.request && !thread.review;
}

/** What an agent is told about a chat message: it asks for
 *  anything on the release, and a page it asks for is built the way the
 *  new-page flow's request is. */
export function chatGuidance(thread: Pick<Thread, "page" | "task">, branch: string): string {
  // A task's run: saved words, posted by whoever pressed Run now.
  const draft = thread.task?.draft ? (thread.task.event === "draft-published" ? ` It went out because the draft “${thread.task.draft.name}” was just published: it's about that draft's changes, now live.` : ` It went out because the draft “${thread.task.draft.name}” was just started: it's about that draft.`) : "";
  const task = thread.task ? `It runs the saved task “${thread.task.name}”: its words were written once in Settings and sent again now, so nobody is waiting on a reply to a question — decide what you can, and if there's nothing to do or report, say so in one line.${draft} ` : "";
  return `${task}This is a message in the release's chat, pinned to nothing; it was posted from ${thread.page.path}, which may or may not be what it's about. Do what it asks, committing on ${branch}. If it asks for a new page, choose a path no page uses yet (lowercase words joined by hyphens, like /careers) and build it as a new-page request is built: corpus entries and claims first when the site has a corpus, then the page in the site's own code, reusing its components and layout, hero first, then section by section, and run the corpus validator; say the page's path in your reply. If it only asks a question, answer it and change nothing.`;
}

/** A mention of an agent queues it (again). The first agent mentioned wins.
 *  A role whose mentions trigger nothing leaves the mention as a mention. */
function applyMentions(thread: Thread, mentions: string[], agents: AgentConfig[], by: string, at: string, allow: "none" | AgentAllowance = "anything"): Thread {
  if (allow === "none") return thread;
  const agentIds = new Set(agents.map((a) => a.id));
  const agentId = mentions.find((m) => agentIds.has(m));
  if (!agentId) return thread;
  const agent: ThreadAgent = { id: agentId, state: "queued", requestedBy: by, requestedAt: at, updatedAt: at, ...(allow === "content" ? { allow } : {}) };
  return { ...thread, agent };
}

/** The agent this reply may reach: the thread's own, when the reply names no
 *  agent, comes from a person, and the agent isn't already on it. */
export function followerOf<A extends { id: string }>(thread: Thread, reply: Comment, agents: readonly A[]): A | null {
  const current = thread.agent;
  if (!current || current.state === "queued" || current.state === "working") return null;
  const agent = agents.find((a) => a.id === current.id);
  if (!agent) return null;
  if (reply.kind || agents.some((a) => a.id === reply.author)) return null;
  if ((reply.mentions ?? []).some((m) => agents.some((a) => a.id === m))) return null;
  return agent;
}

export interface ReplyInput {
  body: string;
  author: string;
  at: string;
  known: string[];
  agents: AgentConfig[];
  allow?: "none" | AgentAllowance;
  /** Stored names of the files it carries. */
  attachments?: string[];
  /** Something on a page it points at. */
  ref?: CommentRef;
  /** The thread's agent is at work in a run that reads replies as they
   *  come, and the author may ask it for what the run may change: the
   *  reply goes to that run instead of queueing another. */
  heard?: boolean;
}

/** The agent read a reply and found nothing to do. */
export function passReply(thread: Thread, commentId: string): Thread {
  return thread.agent ? { ...thread, agent: { ...thread.agent, passed: commentId } } : thread;
}

/** A person's reply. A reply on a resolved thread reopens it. */
export function addReply(thread: Thread, input: ReplyInput): { thread: Thread; comment: Comment } {
  const mentions = parseMentions(input.body, input.known);
  const comment: Comment = { id: nextCommentId(thread.comments), author: input.author, body: input.body, ...(mentions.length > 0 ? { mentions } : {}), ...(input.attachments?.length ? { attachments: input.attachments } : {}), ...(input.ref ? { ref: input.ref } : {}), at: input.at };
  let next: Thread = { ...thread, comments: [...thread.comments, comment], resolved: null };
  const asked = mentions.find((m) => input.agents.some((a) => a.id === m));
  const working = thread.agent?.state === "working" && !thread.agent.stopped ? thread.agent : null;
  // To the run at work, unless the reply names another agent.
  if (input.heard && working && (!asked || asked === working.id)) next = { ...next, agent: { ...working, said: [...(working.said ?? []), comment.id] } };
  else next = applyMentions(next, mentions, input.agents, input.author, input.at, input.allow);
  return { thread: next, comment };
}

export function setResolved(thread: Thread, resolved: boolean, by: string, at: string): Thread {
  return { ...thread, resolved: resolved ? { by, at } : null };
}

/** Replace the tag list: names kept keep who added them; new names are `by`'s. */
export function setTags(thread: Thread, names: string[], by: string): Thread {
  const old = new Map(thread.tags.map((t) => [t.name, t]));
  const tags: Tag[] = [];
  for (const name of names) {
    if (tags.some((t) => t.name === name)) continue;
    tags.push(old.get(name) ?? { name, by });
  }
  return { ...thread, tags };
}

/** Auto-tags join the list; a person's tags are never replaced. */
export function addAgentTags(thread: Thread, names: string[]): Thread {
  const tags = [...thread.tags];
  for (const name of names) if (!tags.some((t) => t.name === name)) tags.push({ name, by: "agent" });
  return { ...thread, tags };
}

/** A person changes their own comment's words: the first comment or a
 *  reply. Mentions are read again; an agent mentioned for the first time is
 *  queued, as a new comment's mention would be. Its files stay. */
export function editComment(thread: Thread, commentId: string, input: { body: string; at: string; known: string[]; agents: AgentConfig[]; allow?: "none" | AgentAllowance }): Thread {
  const was = thread.comments.find((c) => c.id === commentId);
  if (!was) return thread;
  const mentions = parseMentions(input.body, input.known);
  const { mentions: _old, ...rest } = was;
  const comment: Comment = { ...rest, body: input.body, ...(mentions.length > 0 ? { mentions } : {}), edited: input.at };
  const next: Thread = { ...thread, comments: thread.comments.map((c) => (c.id === commentId ? comment : c)) };
  const added = mentions.filter((m) => !(was.mentions ?? []).includes(m));
  return applyMentions(next, added, input.agents, was.author, input.at, input.allow);
}

export function deleteComment(thread: Thread, commentId: string): Thread | null {
  if (thread.comments[0]?.id === commentId) return null;
  return { ...thread, comments: thread.comments.filter((c) => c.id !== commentId) };
}

/** The agent picks a thread up: `working`. No line is written: the agent's
 *  status row says it is working, and its reply carries its own time. */
export function agentStart(thread: Thread, agent: AgentConfig, at: string, run?: string): Thread {
  const current = thread.agent;
  const { run: _was, stopped: _stopped, said: _said, ...kept } = current ?? ({} as Partial<ThreadAgent>);
  const state: ThreadAgent = current && current.id === agent.id ? { ...(kept as ThreadAgent), state: "working", updatedAt: at } : { id: agent.id, state: "working", requestedBy: current?.requestedBy ?? thread.comments[0]?.author ?? agent.id, requestedAt: current?.requestedAt ?? at, updatedAt: at };
  return { ...thread, agent: run ? { ...state, run } : state };
}

/** Someone stops the agent's request. One that hasn't started is over
 *  at once; one at work is marked, and its run ends at its next turn with
 *  a reply saying so. Null when the agent has nothing under way. */
export function agentStop(thread: Thread, by: string, at: string): Thread | null {
  const a = thread.agent;
  // A mark left on a queued request is an earlier one's: a run's start clears it.
  if (!a || (a.state !== "queued" && a.state !== "working") || (a.state === "working" && a.stopped)) return null;
  return { ...thread, agent: { ...a, ...(a.state === "queued" ? { state: "done" as const, updatedAt: at } : {}), stopped: { by, at } } };
}

/** The site's default agent: the one marked, else the first. */
export function defaultAgent<A extends { default?: boolean }>(agents: readonly A[]): A | undefined {
  return agents.find((a) => a.default) ?? agents[0];
}

export type AgentReplyState = "done" | "question" | "progress";

/** The choices a question may end in, as an agent gave them: two to
 *  four different short strings, or none at all. */
export function replyOptions(given: unknown): string[] | undefined {
  if (!Array.isArray(given)) return undefined;
  const out: string[] = [];
  for (const v of given) {
    const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (t && !out.includes(t)) out.push(t);
  }
  return out.length >= 2 ? out.slice(0, 4) : undefined;
}

export const OPTIONS_HELP = "With `question`, two to four short answers to choose from, each a complete reply in the person's words (\"Keep the current headline\"); the one they pick is posted as their reply. Leave out for an open question.";

/** The agent's comment. `done` and `question` set the state; `progress` keeps it working.
 *  `resolve` on a `done` reply resolves the thread as the agent: the change
 *  was clear to make and checked on the page. */
export function agentReply(thread: Thread, agent: AgentConfig, body: string, state: AgentReplyState, at: string, attachment?: string, resolve = false, options?: string[]): { thread: Thread; comment: Comment } {
  const kind: CommentKind = state === "question" ? "question" : "agent";
  const id = nextCommentId(thread.comments);
  const comment: Comment = { id, author: agent.id, kind, body, ...(attachment ? { attachments: [attachment] } : {}), at, ...(state === "question" && options?.length ? { options } : {}) };
  const nextState: AgentState = state === "progress" ? "working" : state;
  const current = thread.agent;
  const agentState: ThreadAgent = current && current.id === agent.id ? { ...current, state: nextState, updatedAt: at } : { id: agent.id, state: nextState, requestedBy: current?.requestedBy ?? thread.comments[0]?.author ?? agent.id, requestedAt: current?.requestedAt ?? at, updatedAt: at };
  const resolved = resolve && state === "done" ? { by: agent.id, at } : thread.resolved;
  return { thread: { ...thread, comments: [...thread.comments, comment], agent: agentState, resolved }, comment };
}

/** The thread's first comment's author. */
export function threadAuthor(thread: Thread): string | undefined {
  return thread.comments[0]?.author;
}

export function participants(thread: Thread): Set<string> {
  return new Set(thread.comments.filter((c) => c.kind !== "system").map((c) => c.author));
}

export function excerpt(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** Commit subjects a person can read in `git log` (contracts §1 Commits). */
export const commitMessages = {
  comment: (n: number, path: string) => `Comment #${n} on ${path}`,
  task: (n: number, name: string) => `Run “${name}” as #${n}`,
  contentCheck: (n: number) => `Content check: ${n} review item${n === 1 ? "" : "s"}`,
  taskReply: (n: number, name: string) => `Run “${name}” on #${n}`,
  handoff: (n: number, to: string) => `Hand #${n} to @${to}`,
  reply: (n: number) => `Reply on #${n}`,
  picture: (n: number) => `Picture for #${n}`,
  resolve: (n: number) => `Resolve #${n}`,
  stop: (n: number, agentName: string) => `Stop ${agentName} on #${n}`,
  reopen: (n: number) => `Reopen #${n}`,
  tag: (n: number) => `Tag #${n}`,
  deleteThread: (n: number) => `Delete #${n}`,
  deleteReply: (n: number) => `Delete a reply on #${n}`,
  edit: (n: number) => `Edit a comment on #${n}`,
  follow: (n: number, agentName: string) => `${agentName} picks up a reply on #${n}`,
  passed: (n: number, agentName: string) => `${agentName} reads a reply on #${n}: nothing to do`,
  start: (n: number, agentName: string) => `${agentName} started on #${n}`,
  release: (name: string) => `New release “${name}”`,
  publish: (name: string) => `Publish “${name}”`,
  published: (name: string) => `Mark “${name}” published`,
  publishedAgain: (name: string) => `Record that “${name}” published`,
  deleted: (name: string) => `Delete “${name}”`,
  undo: (name: string) => `Undo “${name}”`,
  rollBack: (name: string) => `Roll back to before “${name}”`,
  bringLive: (name: string) => `Bring the live site’s changes into “${name}”`,
  discard: (name: string, file: string | null) => (file ? `Discard the change to ${file} in “${name}”` : `Discard every change in “${name}”`),
  discardPart: (name: string, file: string) => `Discard one change to ${file} in “${name}”`,
  moveIn: (from: string, to: string, file: string | null) => (file ? `Move the change to ${file} from “${from}” into “${to}”` : `Move changes from “${from}” into “${to}”`),
  moveOut: (to: string, file: string | null) => (file ? `Move the change to ${file} into “${to}”` : `Move changes into “${to}”`),
  addPages: (name: string, pages: string[]) => `Add ${pages.length === 1 ? pages[0] : `${pages.length} pages`} to “${name}”`,
  removePages: (name: string, pages: string[]) => `Take ${pages.length === 1 ? pages[0] : `${pages.length} pages`} out of “${name}”`,
  pages: (name: string) => `Change the pages in “${name}”`,
  arrangePages: (name: string) => `Arrange the pages in “${name}”`,
  qa: (count: number, path: string) => `QA: ${count} finding${count === 1 ? "" : "s"} on ${path}`,
  settings: (what: string) => `Settings: change the ${what}`,
  structure: (what: string) => `Content: ${what}`,
  profile: (name: string, what: string) => `Settings: ${name} changes their ${what}`,
  passkey: (name: string, added: boolean) => `Settings: ${name} ${added ? "saves" : "removes"} a passkey`,
  signOut: (name: string) => `Settings: sign ${name} out everywhere`,
  signOutHere: (name: string) => `Sign ${name} out of one session`,
  agentKeys: (id: string) => `Settings: end @${id}’s keys`,
};

/** Sort orders the sidebar offers. */
export function sortThreads(threads: Thread[], order: "newest" | "oldest" | "user"): Thread[] {
  const first = (t: Thread) => t.comments[0]?.at ?? "";
  const copy = [...threads];
  if (order === "user") return copy.sort((a, b) => (threadAuthor(a) ?? "").localeCompare(threadAuthor(b) ?? "") || first(b).localeCompare(first(a)));
  return copy.sort((a, b) => (order === "newest" ? first(b).localeCompare(first(a)) : first(a).localeCompare(first(b))));
}

/** The sidebar's search: a number (`3` or `#3`), a username, or comment text. */
export function matchesSearch(thread: Thread, query: string, names: Record<string, string> = {}): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const num = /^#?([0-9]+)$/.exec(q);
  if (num) return thread.number === Number(num[1]);
  const handleQ = q.replace(/^@/, "");
  return thread.comments.some((c) => c.author.includes(handleQ) || (names[c.author] ?? "").toLowerCase().includes(q) || c.body.toLowerCase().includes(q));
}

/** Pages in the order someone arranged them; the rest after, as they came. */
export function arrange<T extends { path: string }>(pages: T[], order: readonly string[]): T[] {
  if (!order.length) return pages;
  const at = new Map(order.map((p, i) => [p, i]));
  return pages.map((p, i) => ({ p, k: at.get(p.path) ?? order.length + i })).sort((a, b) => a.k - b.k).map((x) => x.p);
}

/** Whether two threads are pinned to the same element: the same
 *  field, the same block, a field inside the pinned block, the same source
 *  position, or else the same selector on the same page. A thread pinned to
 *  no element (a page request, a chat) is on none. Two agent runs on one
 *  element take turns, so the second sees what the first made. */
export function sameElement(a: Pick<Thread, "anchor" | "page">, b: Pick<Thread, "anchor" | "page">): boolean {
  const x = a.anchor;
  const y = b.anchor;
  if (!x || !y) return false;
  const inside = (block: { entry: string; id: string } | undefined, field: { entry: string; path: string } | undefined) => !!block && !!field && block.entry === field.entry && (field.path === block.id || field.path.startsWith(`${block.id}.`));
  if (x.field && y.field) return x.field.entry === y.field.entry && x.field.path === y.field.path;
  if (x.block && y.block) return x.block.entry === y.block.entry && x.block.id === y.block.id;
  if (inside(x.block, y.field) || inside(y.block, x.field)) return true;
  if (x.field || y.field || x.block || y.block) return false;
  const at = (s: Anchor["source"]) => (s ? `${s.file}:${s.line ?? ""}:${s.column ?? ""}` : null);
  if (x.source && y.source) return at(x.source) === at(y.source);
  return a.page.path === b.page.path && x.selector === y.selector;
}
