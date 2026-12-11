// An agent's quick path: one turn of its model on the block a
// comment was left on. A mention pinned to a part of a page's content is
// put to the writer's quick model before the full agent runs, with that
// block, what sits around it and the request, and nothing else: no files
// to search, no page to look at. In that one turn the model either makes
// the change — the block as edited (new words, a button's intent, a
// badge, a list's items), a block or one line taken out, a block moved
// among its siblings — or hands the request on. Outboard checks what comes
// back against the page's schema and its ids, applies it by
// code, and commits it with the reply as the agent, on the release's
// branch. Anything it can't do in one step, isn't sure of, or gets wrong
// goes to the full agent exactly as before, with nothing written.
//
// A question it can answer from what it is shown — the content, the
// thread — it answers there and then, changing nothing: the reply
// comes in a few seconds, without the full agent's start. That includes a
// question asked in a comment pinned to nothing, which it sees with the
// thread alone.

import { blockOrders, getField, removeField, replaceBlock, type Entry, type GlobalRecord } from "@nocodesupplyco/outboard-data";
import type { Anthropic } from "@nocodesupplyco/outboard-models/writer";
import type { AgentModel } from "./agent.js";
import type { Corpus } from "./content.js";
import { applyMove, applyRemove } from "./entries.js";
import { agentAuthor, type OutboardService } from "./service.js";
import { findLinks } from "./links.js";
import { StoreChangedError } from "./store.js";
import { agentReply, commitMessages, parseThreadId } from "./threads.js";
import type { AgentConfig, QuickChange, Thread } from "./types.js";

/** The quick turn's whole budget: past it, the full agent takes the request. */
export const QUICK_TIMEOUT_MS = 8000;
/** The most of the page the model is shown: the top-level section the comment is in, when it is this small; else the pinned block alone. */
const SECTION_MAX = 12_000;
const NAME_MAX = 60;
const SAID_MAX = 600;

/** What the quick turn asks for: a change as the page shows it, or a block as edited, whole. */
export type Made = Exclude<QuickChange, { kind: "edit" }> | { kind: "edit"; entry: string; id: string; block: Record<string, unknown> };

type PageBlock = { id: string; type: string; blocks?: unknown; items?: unknown } & Record<string, unknown>;

/** The words a block shows first: its title, else its first text. */
function wordsOf(block: unknown, depth = 0): string {
  if (depth > 4 || typeof block !== "object" || block === null) return "";
  const b = block as Record<string, unknown>;
  for (const key of ["title", "label", "alt"]) if (typeof b[key] === "string" && (b[key] as string).trim()) return b[key] as string;
  if (Array.isArray(b.content)) {
    const runs = b.content.map((r) => (typeof r === "object" && r !== null && typeof (r as { t?: unknown }).t === "string" ? (r as { t: string }).t : "")).join("");
    if (runs.trim()) return runs;
  }
  if (typeof b.text === "string" && b.text.trim()) return b.text;
  for (const key of ["blocks", "items"]) if (Array.isArray(b[key])) for (const child of b[key] as unknown[]) {
    const w = wordsOf(child, depth + 1);
    if (w) return w;
  }
  return "";
}

const KIND: Record<string, string> = { section: "section", item: "card", group: "list", text: "text", list: "list", quote: "quote", media: "picture", action: "button", embed: "embed", code: "code block" };

function nameOf(block: PageBlock): string {
  const kind = KIND[block.type] ?? block.type;
  const words = wordsOf(block).replace(/\s+/g, " ").trim();
  return words ? `${kind} “${words.length > NAME_MAX ? `${words.slice(0, NAME_MAX - 1).trimEnd()}…` : words}”` : kind;
}

/** Each block on a page by id, with the list it sits in (its parent's id, `""` for the page's own). */
function blocksOf(entry: Entry | GlobalRecord): { byId: Map<string, PageBlock>; parentOf: Map<string, string>; lists: Record<string, string[]> } {
  const byId = new Map<string, PageBlock>();
  const parentOf = new Map<string, string>();
  const lists = blockOrders(entry);
  if ("kind" in entry && entry.kind === "page") {
    const visit = (parent: string, blocks: readonly PageBlock[]): void => {
      for (const b of blocks) {
        byId.set(b.id, b);
        parentOf.set(b.id, parent);
        if (Array.isArray(b.blocks)) visit(b.id, b.blocks as PageBlock[]);
        if (b.type === "group" && Array.isArray(b.items)) visit(b.id, b.items as PageBlock[]);
      }
    };
    visit("", entry.data.blocks as unknown as PageBlock[]);
  }
  return { byId, parentOf, lists };
}

/** The block a field sits in: the longest prefix of its path that is a block id (ids hold dots). */
function blockOfPath(path: string, byId: Map<string, PageBlock>): string | null {
  const parts = path.split(".");
  for (let n = parts.length; n > 0; n--) {
    const id = parts.slice(0, n).join(".");
    if (byId.has(id)) return id;
  }
  return null;
}

/** The newest person's words in the thread, without the mentions: what the agent is asked now. */
export function requestOf(thread: Thread): string {
  const asked = [...thread.comments].reverse().find((c) => !c.kind);
  return (asked?.body ?? "").replace(/(^|\s)@[a-z0-9-]+/gi, " ").replace(/\s+/g, " ").trim();
}

// ── What the model is asked ──────────────────────────────────────────

export const quickSystem = (agent: AgentConfig, siteName: string): string =>
  [
    `You are ${agent.name}, the agent built into Outboard for the site “${siteName}”. Someone left a comment on a page, or on one part of it, and mentioned you. This is the quick path: you have one turn and one tool call, and you see only what is shown here. Either make the change with one tool, answer a question with \`answer\`, or call hand_off and the full agent (which can read the site's files, look at the page and change its code) takes the request.`,
    agent.context ? `Your role here: ${agent.context}` : "",
    "Make the change only when all of this holds: the request is clear; it is one change (or several to the same block) to the page's content as shown; and you can make it in full with one tool call. Hand off when it asks for anything else: how something looks beyond what a field here says (colours, sizes, spacing, alignment, columns), new sections or pages, pictures, other pages, anything you would need to see the page or other files to get right, or when you are unsure which thing or what words are meant. A wrong change is worse than a slower right one.",
    "“This” and “it” mean the block the comment was left on, or the one line of it the comment points at (`line`), or the card or section it sits in when the request says so. When the comment points at one line and the request doesn't name something bigger, it is about that line: “remove this” on a card's badge removes the badge, not the card.",
    "The content: a page is blocks. `section` (title?, subtitle?, role?, blocks), `group` (items: each an `item`), `item` (a card: title?, attrs?: a record of plain values such as badge, price, period; blocks), `text` (content: runs), `list` (ordered, items: each an array of runs), `quote` (content: runs, attribution: name, role?, org?), `action` (a button or link: label, target, intent: primary-convert | secondary | learn | contact), `media` (alt, intent, assetRef), `code` (text, lang?), `embed`. A run is { \"t\": \"words\" }, with marks [\"em\" | \"strong\" | \"link\"] and, for a link, a target. An attribute whose value is { \"claimRef\": … }, a run with a claimRef, and words like @claim.x cite a fact kept elsewhere: leave those as they are.",
    "Tools: edit_block gives a block back as it should now be, whole; give the innermost block that holds everything the change touches (the text block for its words, the card for its title or badge), not the section around it. Keep its id and type, and the id of every block inside it that stays; a new block inside it needs a new id in the same style, one the page doesn't use. Change only what was asked and copy the rest exactly. remove takes out a block, or one line of it (`field`: a key such as subtitle, or attrs.badge). move puts a block just after one of its siblings, or first (`after`: null). Use the smallest tool that does it: remove or move rather than edit_block for a removal or a move.",
    "answer replies in words and changes nothing. Use it for a question you can answer fully and correctly from what is shown here: what the content says, what was said or done earlier in the thread, what you can do. Hand off a question that needs the site's files, other pages, how the page looks, a link's contents, or anything you would have to guess; never make up what you can't see. An answer is a few short, friendly sentences in plain words, with no ids or code.",
    "`said` is your reply in the thread: one or two short, friendly sentences in plain words saying what changed, to someone who doesn't know the content's format. No ids, no code. If you chose words or made a judgement they didn't spell out, say what to check and set `check` to true: the thread then stays open for them. Leave `check` out when the request was clear and the change is exactly what it asked: the thread is resolved.",
  ]
    .filter(Boolean)
    .join("\n");

const said = { type: "string", description: "Your reply in the thread: what changed, in one or two short plain sentences." } as const;
const check = { type: "boolean", description: "true when someone should look at it: you chose words or made a judgement the request didn't spell out. The thread then stays open; otherwise it is resolved." } as const;
export const quickTools: Anthropic.Tool[] = [
  { name: "edit_block", description: "Put a block back as edited, whole: the same id and type, the ids inside it kept.", input_schema: { type: "object", properties: { id: { type: "string" }, block: { type: "object", description: "The whole block as it should now be." }, said, check }, required: ["id", "block", "said"] } },
  { name: "remove", description: "Take out a block, or one line of it.", input_schema: { type: "object", properties: { id: { type: "string" }, field: { type: "string", description: "Only this key of the block (subtitle, attrs.badge); leave out to take out the whole block." }, said, check }, required: ["id", "said"] } },
  { name: "move", description: "Move a block among its siblings.", input_schema: { type: "object", properties: { id: { type: "string" }, after: { type: ["string", "null"], description: "The sibling's id it should come just after; null to put it first." }, said, check }, required: ["id", "after", "said"] } },
  { name: "answer", description: "Answer a question in the thread, changing nothing.", input_schema: { type: "object", properties: { said: { type: "string", description: "Your answer: a few short, plain sentences." } }, required: ["said"] } },
  { name: "hand_off", description: "Pass the request to the full agent, changing nothing.", input_schema: { type: "object", properties: { why: { type: "string" } }, required: ["why"] } },
];

export interface QuickAsk {
  /** The user message: the request and the content around it. */
  text: string;
  /** The ids the model may name. */
  ids: Set<string>;
}

/** Words that read as a question: the only requests the quick turn takes when it can see no content. */
const QUESTION = /\?\s*$|^(?:what|what's|whats|why|how|where|when|who|which|is|are|was|were|do|does|did|can|could|would|will|should|have|has)\b/i;

/** The pinned content's place on its page, or null for a comment pinned to no content. */
export function pinnedEntry(thread: Thread): string | null {
  return thread.anchor?.area ? null : (thread.anchor?.field?.entry ?? thread.anchor?.block?.entry ?? null);
}

/** What the quick model is asked for a thread, or null when the quick path
 *  has nothing to offer: a new-page request, a review, a marked area,
 *  attached files or a link, a long request. A comment pinned to page
 *  content shows that content; one pinned to none (a message, a comment on
 *  the page as a whole) is asked only when it reads as a question, with
 *  the thread alone. */
export function quickFor(thread: Thread, entry: Entry | GlobalRecord | null): QuickAsk | null {
  const at = thread.anchor?.field ? thread.anchor.field.path : thread.anchor?.block ? thread.anchor.block.id : null;
  if (thread.request || thread.review || thread.anchor?.area) return null;
  const asked = [...thread.comments].reverse().find((c) => !c.kind);
  if (!asked || asked.attachments?.length) return null;
  // A link anywhere people wrote in the thread is the full agent's to read: it opens them before its first turn.
  if (thread.comments.some((c) => !c.kind && findLinks(c.body).length)) return null;
  const request = requestOf(thread);
  if (!request || request.length > 1000) return null;
  const earlier = thread.comments.filter((c) => c.kind !== "system" && c !== asked).slice(-6).map((c) => ({ from: c.kind === "agent" || c.kind === "question" ? "you" : c.author, said: c.body.slice(0, 600) }));
  if (at === null || entry === null) {
    if (at !== null || !QUESTION.test(request)) return null;
    const text = JSON.stringify({ request, page: thread.page.path, ...(thread.page.title ? { pageTitle: thread.page.title } : {}), ...(earlier.length ? { earlierInThread: earlier } : {}), note: "This comment isn't pinned to any of the page's content: you see the thread alone. Answer only what the thread itself holds, or what you can do; hand off anything about the site or the page." }, null, 1);
    return { text, ids: new Set() };
  }
  const { byId, parentOf, lists } = blocksOf(entry);
  const pinned = blockOfPath(at, byId);
  if (!pinned) return null;
  // The pinned block and what it sits in, innermost first, up to the page's own blocks.
  const chain: string[] = [];
  for (let id: string | undefined = pinned; id; id = parentOf.get(id)) chain.push(id);
  const top = byId.get(chain[chain.length - 1]!)!;
  const whole = JSON.stringify(top).length <= SECTION_MAX;
  const shown = whole ? top : byId.get(pinned)!;
  const ids = new Set<string>();
  const collect = (b: PageBlock): void => {
    ids.add(b.id);
    for (const key of ["blocks", "items"] as const) if (Array.isArray(b[key])) for (const c of b[key] as unknown[]) if (typeof c === "object" && c !== null && typeof (c as PageBlock).id === "string" && byId.has((c as PageBlock).id)) collect(c as PageBlock);
  };
  collect(shown);
  // Around it: each block of the chain among its siblings, by id and name, so a move has somewhere to go.
  const around = chain.flatMap((id) => {
    const parent = parentOf.get(id) ?? "";
    const siblings = lists[parent];
    // A bound group's items come from its query: nothing to take out or move by hand.
    if (!siblings) return [];
    for (const s of siblings) ids.add(s);
    return [{ of: parent === "" ? "the page" : `${parent} (${nameOf(byId.get(parent)!)})`, order: siblings.map((s) => ({ id: s, is: nameOf(byId.get(s)!) })) }];
  });
  const key = at.slice(pinned.length + 1);
  const line = key ? getField(entry, at) : undefined;
  const anchor = thread.anchor!;
  const quoted = anchor.quote?.exact ?? anchor.text;
  const text = JSON.stringify(
    {
      request,
      page: thread.page.path,
      commentLeftOn: { block: pinned, is: nameOf(byId.get(pinned)!), ...(key ? { line: key, lineIs: line } : {}), ...(quoted ? { wordsThere: quoted.slice(0, 300) } : {}), ...(anchor.quote ? { selectedWords: anchor.quote.exact.slice(0, 300) } : {}) },
      ...(earlier.length ? { earlierInThread: earlier } : {}),
      around,
      content: shown,
      ...(whole ? {} : { note: "Only the block the comment was left on is shown; the section around it is too long for the quick path." }),
    },
    null,
    1,
  );
  return { text, ids };
}

/** What the model's turn asks for, read and checked against what it was shown; null to hand the request on. */
export function readQuick(ask: QuickAsk, message: Pick<Anthropic.Message, "content" | "stop_reason">, entryId: string | null): { made: Made | null; said: string; check: boolean } | null {
  const calls = message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
  if (calls.length !== 1) return null;
  const { name, input } = calls[0]!;
  const i = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const id = typeof i.id === "string" ? i.id : "";
  const words = typeof i.said === "string" ? i.said.replace(/\s+/g, " ").trim().slice(0, SAID_MAX) : "";
  // An answer changes nothing, and leaves the thread open for what they say next.
  if (name === "answer") return words ? { made: null, said: words, check: true } : null;
  if (name === "hand_off" || entryId === null || !ask.ids.has(id) || !words) return null;
  // Resolved unless it says someone should look, as a full run's reply is.
  const check = i.check === true;
  if (name === "edit_block") return typeof i.block === "object" && i.block !== null && !Array.isArray(i.block) ? { made: { kind: "edit", entry: entryId, id, block: i.block as Record<string, unknown> }, said: words, check } : null;
  if (name === "remove") return i.field === undefined || (typeof i.field === "string" && /^(?:attrs\.)?[A-Za-z][A-Za-z0-9]*$/.test(i.field)) ? { made: { kind: "remove", entry: entryId, id, ...(typeof i.field === "string" ? { field: i.field } : {}) }, said: words, check } : null;
  if (name === "move") return i.after === null || (typeof i.after === "string" && ask.ids.has(i.after) && i.after !== id) ? { made: { kind: "move", entry: entryId, id, after: i.after as string | null }, said: words, check } : null;
  return null;
}

type View = Parameters<typeof applyMove>[0];

/** The file a change makes of the page as it is in `view`. Throws when it can't be made. */
export function applyQuick(view: View, change: Made): { file: string; text: string; message: string } {
  if (change.kind === "remove") return applyRemove(view, change.entry, change.id, change.field);
  if (change.kind === "move") return applyMove(view, change.entry, change.id, change.after ?? null);
  const entry = view.data.find(change.entry);
  if (!entry) throw new Error(`No entry ${change.entry}.`);
  return { ...replaceBlock(entry, change.id, change.block), message: `Edit ${change.entry} · ${change.id}` };
}

/** The change as a page on screen can show it at once, and as the reply
 *  keeps it: of an edit, each plain line of the block whose words
 *  changed and each taken out, by its key — not the block. */
export function shownOf(entry: Entry | GlobalRecord, change: Made): QuickChange {
  if (change.kind !== "edit") return change;
  const before = getField(entry, change.id);
  const set: Record<string, string> = {};
  const drop: string[] = [];
  const plain = (v: unknown): string | null => {
    if (typeof v === "string" || typeof v === "number") return String(v);
    if (Array.isArray(v) && v.every((r) => typeof r === "object" && r !== null && typeof (r as { t?: unknown }).t === "string" && Object.keys(r as object).length === 1)) return v.map((r) => (r as { t: string }).t).join("");
    return null;
  };
  const walk = (was: unknown, now: unknown, path: string): void => {
    if (typeof was !== "object" || was === null || typeof now !== "object" || now === null) return;
    const w = was as Record<string, unknown>;
    const n = now as Record<string, unknown>;
    for (const key of new Set([...Object.keys(w), ...Object.keys(n)])) {
      if (key === "id" || key === "type" || key === "blocks" || key === "items") continue;
      const here = path ? `${path}.${key}` : key;
      if (JSON.stringify(w[key]) === JSON.stringify(n[key])) continue;
      if (key === "attrs") walk(w[key] ?? {}, n[key] ?? {}, here);
      else if (n[key] === undefined) drop.push(here);
      else {
        const words = plain(n[key]);
        if (words !== null && plain(w[key]) !== null) set[here] = words;
      }
    }
  };
  walk(before, change.block, "");
  return { kind: "edit", entry: change.entry, id: change.id, ...(Object.keys(set).length ? { set } : {}), ...(drop.length ? { drop } : {}) };
}

// ── The run ──────────────────────────────────────────────────────────

export interface QuickDeps {
  service: OutboardService;
  corpus: Corpus;
  /** One turn of the writer. */
  model: AgentModel;
  /** The model the quick turn runs on. */
  quickModel: string;
  siteName: string;
  onWrite?: () => void;
}

/** What the quick turn came back with, before anything is written. */
export interface Picked {
  /** Null for an answer: words, and nothing changed. */
  made: Made | null;
  /** The same, as the page shows it. */
  change: QuickChange | null;
  said: string;
  /** Someone should look at it: the thread stays open. */
  check: boolean;
  /** The request it was made for, to see it still stands when it is applied. */
  request: string;
  comments: number;
  steps: { step: string; ms: number; tokens?: number }[];
  began: number;
}

function queuedFor(thread: Thread, agent: AgentConfig): boolean {
  return thread.agent?.id === agent.id && thread.agent.state === "queued" && !thread.resolved;
}

/** Put a thread, as it is or as it is about to be saved, to the
 *  agent's quick model: a new comment's turn runs while its own commit is
 *  written. Reads only; null when the full agent should take it. The
 *  change it returns has been made once already, on the content as read,
 *  so one that can't be made is never shown. Never throws. */
export async function pickFirst(deps: QuickDeps, agent: AgentConfig, thread: Thread): Promise<Picked | null> {
  const began = Date.now();
  try {
    const entryId = pinnedEntry(thread);
    if (deps.corpus.repoPath === null || !queuedFor(thread, agent)) return null;
    // Pinned to no content: nothing to read before asking.
    const view = entryId ? await deps.corpus.on(deps.service.store, await deps.service.workBranch(thread.scope)) : null;
    const entry = view && entryId ? view.data.find(entryId) : null;
    if (entryId && !entry) return null;
    const ask = quickFor(thread, entry ?? null);
    if (!ask) return null;
    const asked = Date.now();
    const turn = deps.model({ system: [{ type: "text", text: quickSystem(agent, deps.siteName) }], messages: [{ role: "user", content: ask.text }], tools: quickTools, effort: "low", model: deps.quickModel });
    const message = await Promise.race([turn, new Promise<null>((resolve) => setTimeout(() => resolve(null), QUICK_TIMEOUT_MS))]);
    // Late: let it finish unheard.
    if (!message) return void turn.catch(() => undefined), null;
    const read = message.stop_reason === "tool_use" ? readQuick(ask, message, entry?.id ?? null) : null;
    if (!read) return null;
    if (read.made && view) applyQuick(view, read.made);
    return {
      made: read.made,
      change: read.made && entry ? shownOf(entry, read.made) : null,
      said: read.said,
      check: read.check,
      request: requestOf(thread),
      comments: thread.comments.length,
      began,
      steps: [
        { step: "read", ms: asked - began },
        { step: "quick turn", ms: Date.now() - asked, ...(typeof message.usage?.output_tokens === "number" ? { tokens: message.usage.output_tokens } : {}) },
      ],
    };
  } catch (error) {
    console.error(`[outboard] ${agent.name}’s quick turn on ${thread.id}:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** Make a picked change: the content and the agent's reply in one commit
 *  as the agent, on the content as it is now. Returns the thread as
 *  written, or null when it no longer applies or can't be made (nothing
 *  written; the full agent takes it). Never throws. */
export async function applyPick(deps: QuickDeps, agent: AgentConfig, threadId: string, picked: Picked): Promise<Thread | null> {
  const parsed = parseThreadId(threadId);
  if (!parsed || deps.corpus.repoPath === null) return null;
  const { scope, number } = parsed;
  const svc = deps.service;
  try {
    const { change } = picked;
    const author = agentAuthor(agent);
    // An answer changes no content: no draft to find.
    const branch = picked.made ? await svc.workBranch(scope) : null;
    const write = async (): Promise<Thread | null> => {
    // Looked at outside the scope's lock, on the content as it is now.
    const made = picked.made;
    const view = made && branch ? await deps.corpus.on(svc.store, branch) : null;
    const edit = made && view ? applyQuick(view, made) : null;
    const read = edit && view ? view.text(edit.file) : null;
    return svc.withScope(scope, async () => {
      const t = await svc.thread(scope, number);
      // Only while it still applies: queued for this agent, and no one has said more since.
      if (!queuedFor(t, agent) || requestOf(t) !== picked.request || t.comments.length !== picked.comments) return null;
      const reply = agentReply(t, agent, picked.said, "done", new Date().toISOString(), undefined, !picked.check);
      const comments = change ? reply.thread.comments.map((c) => (c.id === reply.comment.id ? { ...c, change } : c)) : reply.thread.comments;
      // Its time up to the commit: the commit's own can't be in the file it writes.
      const next: Thread = { ...reply.thread, comments, agent: { ...reply.thread.agent!, timing: { queued: Math.max(0, picked.began - Date.parse(t.agent!.requestedAt)), ms: Date.now() - picked.began, steps: picked.steps } } };
      // An answer: the reply alone.
      if (!edit) {
        await svc.writeThread(next, [], commitMessages.reply(number), author);
        return next;
      }
      // One commit as the agent: the content changed, and its reply.
      const path = `${deps.corpus.repoPath}/${edit.file}`.replace(/^\/+/, "");
      // Over the file as read: another run's change to it since is never undone.
      await svc.writeThread(next, [], `${edit.message} (#${number})`, author, [{ path, content: new TextEncoder().encode(edit.text), was: read === null ? null : new TextEncoder().encode(read) }]);
      return next;
    });
    };
    // Changed meanwhile: made again on the file as it is now, once.
    const written = await write().catch((error) => (error instanceof StoreChangedError ? write() : Promise.reject(error)));
    if (written) deps.onWrite?.();
    return written;
  } catch (error) {
    console.error(`[outboard] ${agent.name}’s quick change on ${threadId}:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** Put a queued mention to the agent's quick model. Returns the thread as
 *  written when it made the change, or null when the full agent should
 *  take it (nothing written). Never throws. */
export async function quickFirst(deps: QuickDeps, agent: AgentConfig, threadId: string): Promise<Thread | null> {
  const parsed = parseThreadId(threadId);
  if (!parsed) return null;
  try {
    const picked = await pickFirst(deps, agent, await deps.service.thread(parsed.scope, parsed.number));
    return picked ? await applyPick(deps, agent, threadId, picked) : null;
  } catch {
    return null;
  }
}
