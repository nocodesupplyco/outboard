// Review items (contracts §1): what an agent puts in front of
// people to look at — a finding, a proposal — as a thread that carries `review`. The item reads in the inbox
// by its type; its comments are the conversation about it; deciding it is
// one of its actions. Pure, so the overlay decides optimistically with the
// same code the server commits with.

import { addReply, createThread, defaultAgent, parseThreadId, setResolved } from "./threads.js";
import type { AgentAllowance, AgentConfig, ReviewAction, ReviewBlock, ReviewItem, Thread } from "./types.js";

/** A review item that can't be posted, said as a sentence. */
export class ReviewError extends Error {}

const TYPE = /^[a-z0-9][a-z0-9-]{0,31}(\.[a-z0-9][a-z0-9-]{0,31}){0,3}$/;
const LIMITS = { title: 200, text: 8000, blocks: 40, items: 40, actions: 6, label: 40, data: 20_000 };

const str = (v: unknown, what: string, max: number, required = true): string => {
  if (v === undefined && !required) return "";
  if (typeof v !== "string" || (required && v.trim() === "")) throw new ReviewError(`${what} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new ReviewError(`${what} is longer than ${max.toLocaleString("en")} characters.`);
  return t;
};

const path = (v: unknown, what: string): string => {
  const p = str(v, what, 500);
  if (!p.startsWith("/") || p.startsWith("//")) throw new ReviewError(`${what} must be a path on the site, like /pricing.`);
  return p;
};

function block(raw: unknown, i: number): ReviewBlock {
  const b = (raw ?? {}) as Record<string, unknown>;
  const at = `blocks[${i}]`;
  switch (b.kind) {
    case "text":
      return { kind: "text", text: str(b.text, `${at}.text`, LIMITS.text) };
    case "quote": {
      const cite = str(b.cite, `${at}.cite`, LIMITS.title, false);
      return { kind: "quote", text: str(b.text, `${at}.text`, LIMITS.text), ...(cite ? { cite } : {}) };
    }
    case "diff": {
      const label = str(b.label, `${at}.label`, LIMITS.title, false);
      if (b.show !== undefined && b.show !== "sides") throw new ReviewError(`${at}.show must be sides, or left out.`);
      return { kind: "diff", ...(label ? { label } : {}), before: str(b.before, `${at}.before`, LIMITS.text, false), after: str(b.after, `${at}.after`, LIMITS.text, false), ...(b.show ? { show: "sides" as const } : {}) };
    }
    case "list": {
      if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > LIMITS.items) throw new ReviewError(`${at}.items must list 1 to ${LIMITS.items} lines.`);
      return { kind: "list", items: b.items.map((x, k) => str(x, `${at}.items[${k}]`, LIMITS.title * 5)) };
    }
    case "facts": {
      if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > LIMITS.items) throw new ReviewError(`${at}.items must list 1 to ${LIMITS.items} facts.`);
      return { kind: "facts", items: b.items.map((x, k) => ({ label: str((x as Record<string, unknown>)?.label, `${at}.items[${k}].label`, LIMITS.label), value: str((x as Record<string, unknown>)?.value, `${at}.items[${k}].value`, LIMITS.title) })) };
    }
    case "changes": {
      const scope = str(b.scope, `${at}.scope`, 64);
      if (b.thread !== undefined && !(Number.isInteger(b.thread) && (b.thread as number) > 0)) throw new ReviewError(`${at}.thread must be a comment number.`);
      return { kind: "changes", scope, ...(b.thread !== undefined ? { thread: b.thread as number } : {}) };
    }
  }
  throw new ReviewError(`${at}.kind must be text, quote, diff, list, facts or changes.`);
}

function action(raw: unknown, i: number): ReviewAction {
  const a = (raw ?? {}) as Record<string, unknown>;
  const at = `actions[${i}]`;
  const label = (required: boolean) => str(a.label, `${at}.label`, LIMITS.label, required);
  switch (a.kind) {
    case "page": {
      const l = label(false);
      return { kind: "page", path: path(a.path, `${at}.path`), ...(l ? { label: l } : {}) };
    }
    case "thread": {
      if (!parseThreadId(a.thread)) throw new ReviewError(`${at}.thread must be a thread id like main/3.`);
      const l = label(false);
      return { kind: "thread", thread: a.thread as string, ...(l ? { label: l } : {}) };
    }
    case "link": {
      const href = str(a.href, `${at}.href`, 2000);
      if (!/^https?:\/\//i.test(href)) throw new ReviewError(`${at}.href must be an http or https address.`);
      return { kind: "link", href, label: label(true) };
    }
    case "agent": {
      const agent = str(a.agent, `${at}.agent`, 64, false);
      return { kind: "agent", label: label(true), ask: str(a.ask, `${at}.ask`, LIMITS.text), ...(agent ? { agent: agent.toLowerCase() } : {}) };
    }
    case "dismiss": {
      const l = label(false);
      return { kind: "dismiss", ...(l ? { label: l } : {}) };
    }
  }
  throw new ReviewError(`${at}.kind must be page, thread, link, agent or dismiss.`);
}

/** A review item from untrusted JSON (an agent's tool call), checked and trimmed. */
export function parseReview(raw: unknown): ReviewItem {
  if (!raw || typeof raw !== "object") throw new ReviewError("A review item is an object.");
  const r = raw as Record<string, unknown>;
  const type = str(r.type, "type", 130);
  if (!TYPE.test(type)) throw new ReviewError("type must be lowercase words joined by dots, like seo.finding.");
  const blocks = r.blocks === undefined ? [] : r.blocks;
  if (!Array.isArray(blocks) || blocks.length > LIMITS.blocks) throw new ReviewError(`blocks must be a list of at most ${LIMITS.blocks}.`);
  const actions = r.actions === undefined ? [] : r.actions;
  if (!Array.isArray(actions) || actions.length > LIMITS.actions) throw new ReviewError(`actions must be a list of at most ${LIMITS.actions}.`);
  const parsed = actions.map(action);
  const labels = parsed.map(labelOf);
  if (new Set(labels).size !== labels.length) throw new ReviewError("Two actions have the same label.");
  let to: string[] | undefined;
  if (r.to !== undefined) {
    if (!Array.isArray(r.to) || r.to.length > 50 || !r.to.every((x) => typeof x === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(x))) throw new ReviewError("to must list handles and role names.");
    to = (r.to as string[]).map((x) => x.toLowerCase());
  }
  let data: Record<string, unknown> | undefined;
  if (r.data !== undefined) {
    if (!r.data || typeof r.data !== "object" || Array.isArray(r.data)) throw new ReviewError("data must be an object.");
    if (JSON.stringify(r.data).length > LIMITS.data) throw new ReviewError(`data is larger than ${LIMITS.data.toLocaleString("en")} characters.`);
    data = r.data as Record<string, unknown>;
  }
  const key = str(r.key, "key", 200, false);
  return { type, title: str(r.title, "title", LIMITS.title), ...(key ? { key } : {}), ...(to && to.length > 0 ? { to } : {}), blocks: blocks.map(block), actions: parsed, ...(data ? { data } : {}) };
}

/** What a button says: an action's own label, else its kind's. */
export function labelOf(a: ReviewAction): string {
  if (a.kind === "page") return a.label ?? "Go to page";
  if (a.kind === "thread") return a.label ?? "Open comment";
  if (a.kind === "dismiss") return a.label ?? "Dismiss";
  return a.label;
}

/** Whether an action decides the item (the rest only go somewhere). */
export function decides(a: ReviewAction): a is Extract<ReviewAction, { kind: "agent" | "dismiss" }> {
  return a.kind === "agent" || a.kind === "dismiss";
}

/** Whether `review` is for this person: addressed to no one in particular, to them, or to their role. */
export function reviewFor(review: ReviewItem, handle: string, role?: string): boolean {
  if (!review.to || review.to.length === 0) return true;
  return review.to.includes(handle.toLowerCase()) || (role !== undefined && review.to.includes(role.toLowerCase()));
}

export interface NewReviewInput {
  scope: string;
  number: number;
  review: ReviewItem;
  /** The agent's own words about it: the thread's first comment. Default: the title. */
  summary?: string;
  /** The page it's about, else the home page. */
  page?: Thread["page"];
  author: string;
  at: string;
}

/** A review item as a new thread: pinned to nothing, its first comment the agent's. */
export function createReview(input: NewReviewInput): Thread {
  const body = input.summary?.trim() || input.review.title;
  const thread = createThread({ scope: input.scope, number: input.number, page: input.page ?? { path: "/" }, anchor: null, meta: {}, body, author: input.author, at: input.at, known: [], agents: [] });
  return { ...thread, comments: thread.comments.map((c) => ({ ...c, kind: "agent" as const })), review: input.review };
}

export interface DecideInput {
  /** The action's label; null undoes a decision and reopens the item. */
  label: string | null;
  by: string;
  at: string;
  known: string[];
  agents: AgentConfig[];
  allow?: "none" | AgentAllowance;
}

/** Take one of an item's deciding actions: `agent` posts its ask as the person, mentioning the agent (which queues it); `dismiss` resolves the item. */
export function decideReview(thread: Thread, input: DecideInput): Thread {
  const review = thread.review;
  if (!review) throw new ReviewError(`#${thread.number} isn’t a review item.`);
  if (input.label === null) {
    const undone = { ...setResolved(thread, false, input.by, input.at), review: { ...review, decided: null } };
    // An ask the agent hasn't picked up yet is taken back with the decision; work it started stands.
    const last = thread.comments.at(-1);
    const asked = review.actions.find((a) => a.kind === "agent" && a.label === review.decided?.label);
    if (asked?.kind === "agent" && thread.agent?.state === "queued" && last && last.author === review.decided?.by && last.body.endsWith(asked.ask)) {
      return { ...undone, comments: thread.comments.slice(0, -1), agent: null };
    }
    return undone;
  }
  if (review.decided) throw new ReviewError(`${review.decided.label} was already chosen for this.`);
  const chosen = review.actions.find((a) => decides(a) && labelOf(a) === input.label);
  if (!chosen || !decides(chosen)) throw new ReviewError(`This item has no action “${input.label}”.`);
  const decided = { by: input.by, at: input.at, label: input.label };
  if (chosen.kind === "dismiss") return { ...setResolved(thread, true, input.by, input.at), review: { ...review, decided } };
  if (input.allow === "none") throw new ReviewError("Your role can comment, but not ask an agent for changes.");
  const agent = input.agents.find((a) => a.id === (chosen.agent ?? defaultAgent(input.agents)?.id));
  if (!agent) throw new ReviewError("There is no agent to ask.");
  const { thread: next } = addReply(thread, { body: `@${agent.id} ${chosen.ask}`, author: input.by, at: input.at, known: input.known, agents: input.agents, ...(input.allow ? { allow: input.allow } : {}) });
  return { ...next, review: { ...review, decided } };
}

/** What an agent is told when a person chose one of an item's `agent` actions. */
export function reviewGuidance(thread: Pick<Thread, "review" | "page">, branch: string): string {
  const r = thread.review!;
  return `This is a review item (${r.type}): “${r.title}”${r.decided ? `, and the person chose “${r.decided.label}”` : ""}. Its first comment and its blocks say what was proposed; the newest comment says what to do. Do that on the site, committing on ${branch}${thread.page.path !== "/" ? `; it is about ${thread.page.path}` : ""}. Say what you changed in plain words when you reply.`;
}

export const reviewMessages = {
  post: (n: number, title: string) => `Review #${n}: ${title.length > 60 ? `${title.slice(0, 59)}…` : title}`,
  update: (n: number) => `Update review #${n}`,
  decide: (n: number, label: string | null) => (label === null ? `Reopen review #${n}` : `${label} · review #${n}`),
};
