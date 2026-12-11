// A task's trigger: something that happens in Outboard, after which
// the task's words go out on their own, as its owner's message. Like a
// schedule nothing is stored about runs: a run carries the event it
// answered (`task.event` on a reply or a thread), so whether a task has
// answered an event is read from the threads themselves.
//
// The events are one table: a new one is an entry here and one call where it
// happens. Events in a thread (an agent finishing, a comment) are answered
// in that thread, as a reply; a draft's events as a message in a chat.

import { parseMentions } from "./threads.js";
import type { Comment, TaskConfig, Thread } from "./types.js";

export type TaskEvent = "agent-done" | "comment" | "draft-created" | "draft-published";

export interface Trigger {
  event: TaskEvent;
  /** "agent-done" only, and needed there: the agent whose finished requests it follows. */
  agent?: string;
}

/** Each event: its words in Settings, and where a run goes. */
export const TRIGGERS: readonly { event: TaskEvent; label: string; where: string; inThread: boolean }[] = [
  { event: "agent-done", label: "An agent finishes a request", where: "A reply in that thread, once the agent has answered", inThread: true },
  { event: "comment", label: "Someone leaves a comment", where: "A reply on the new comment", inThread: true },
  { event: "draft-created", label: "A draft is started", where: "A message in that draft’s chat", inThread: false },
  { event: "draft-published", label: "A draft is published", where: "A message in General updates", inThread: false },
];

const EVENTS = new Set<string>(TRIGGERS.map((t) => t.event));
const HANDLE = /^[a-z0-9][a-z0-9-]*$/;

/** A trigger as outboard.json may hold it, or what's wrong with it. */
export function parseTrigger(raw: unknown): { ok: true; trigger: Trigger } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "A trigger must be an object." };
  const r = raw as Record<string, unknown>;
  if (typeof r.event !== "string" || !EVENTS.has(r.event)) return { ok: false, error: "A trigger needs an event Outboard knows." };
  const event = r.event as TaskEvent;
  const agent = typeof r.agent === "string" ? r.agent.trim().toLowerCase() : "";
  // Named, never "any agent": which agent's work it follows is said out loud.
  if (event === "agent-done" && !agent) return { ok: false, error: "Say which agent's finished requests it follows." };
  if (event === "agent-done" && !HANDLE.test(agent)) return { ok: false, error: "A trigger's agent is an agent's handle." };
  return { ok: true, trigger: { event, ...(event === "agent-done" && agent ? { agent } : {}) } };
}

export function sameTrigger(a: Trigger | undefined, b: Trigger | undefined): boolean {
  return (a?.event ?? null) === (b?.event ?? null) && (a?.agent ?? null) === (b?.agent ?? null);
}

/** "When @claude finishes a request", "When a draft is published". */
export function describeTrigger(t: Trigger): string {
  if (t.event === "agent-done") return `When @${t.agent} finishes a request`;
  return `When ${TRIGGERS.find((x) => x.event === t.event)!.label.replace(/^A /, "a ").replace(/^Someone/, "someone")}`;
}

/** A person's word in a thread: not an agent's (its answer or its question
 *  back), not Outboard's, not a task's. */
const isPersons = (c: Comment) => !c.kind && !c.task;

/** The request an agent has just finished in `thread`, as the trigger sees it:
 *  the last thing a person said (or the thread's first word, from a person or
 *  a task), and the first agent that answered it after. Null while no agent
 *  has finished, or while one is still at work. */
export function finishedRequest(thread: Thread): { from: number; agent: string; at: string } | null {
  if (thread.agent?.state !== "done") return null;
  const cs = thread.comments;
  let from = 0;
  for (let i = cs.length - 1; i >= 0; i--) {
    if (isPersons(cs[i]!)) {
      from = i;
      break;
    }
  }
  const answer = cs.slice(from + 1).find((c) => c.kind === "agent");
  if (!answer) return null;
  // The newest word is an agent's: a person or a task speaking last is still waiting.
  const last = cs[cs.length - 1];
  if (!last || last.kind !== "agent") return null;
  return { from, agent: answer.author, at: answer.at };
}

/** The tasks still to follow up the request an agent just finished in
 *  `thread`, in the order they're listed: each answers a request once, one at
 *  a time (a thread has one agent at work), so "when @claude finishes" may
 *  be a design check, then a voice check, and neither wakes the other. */
export function followUps(thread: Thread, tasks: readonly TaskConfig[]): TaskConfig[] {
  const done = finishedRequest(thread);
  if (!done) return [];
  // A run of a task, answered: that task's own request.
  const startedBy = done.from === 0 && thread.task ? thread.task.id : null;
  const answered = new Set(thread.comments.slice(done.from).flatMap((c) => (c.task ? [c.task.id] : [])));
  if (startedBy) answered.add(startedBy);
  return tasks.filter((t) => t.on?.event === "agent-done" && t.owner && t.on.agent === done.agent && !answered.has(t.id));
}

/** Whether a new comment is one a task answers: made by a person, not
 *  by a task's run, and not answered by this task already. */
export function answers(thread: Thread, task: TaskConfig): boolean {
  if (thread.task) return false;
  const first = thread.comments[0];
  if (!first || first.kind === "agent" || first.task) return false;
  return !thread.comments.some((c) => c.task?.id === task.id);
}

const after = (at: string, since: string | undefined) => !since || Date.parse(at) >= Date.parse(since);

/** Whether a thread's first word is a person's new comment, pinned or in a
 *  chat: not a page request, a review item or a finding. */
function isComment(thread: Thread): boolean {
  return !thread.review && !thread.request && !thread.qa;
}

/** The tasks a thread owes a reply, in the order they're listed, each with
 *  the event it answers. Nothing while an agent is queued, at work or
 *  waiting on a person's answer: a thread has one agent at a time, so they
 *  take turns, the next once the last has finished. An event from before a
 *  task's trigger was set is not one it answers. */
export function dueInThread(thread: Thread, tasks: readonly TaskConfig[]): { task: TaskConfig; event: TaskEvent }[] {
  if (thread.agent && thread.agent.state !== "done") return [];
  const due: { task: TaskConfig; event: TaskEvent }[] = [];
  const done = finishedRequest(thread);
  if (done) for (const task of followUps(thread, tasks)) if (after(done.at, task.since)) due.push({ task, event: "agent-done" });
  const first = thread.comments[0];
  if (isComment(thread) && first) {
    for (const task of tasks) {
      if (task.on?.event !== "comment" || !task.owner || !after(first.at, task.since) || !answers(thread, task)) continue;
      if (!due.some((d) => d.task.id === task.id)) due.push({ task, event: "comment" });
    }
  }
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  return due.sort((a, b) => order.get(a.task.id)! - order.get(b.task.id)!);
}

/** Whether a write could make a thread owe a task a reply: cheap, before
 *  settings are read. */
export function mayBeDue(thread: Thread): boolean {
  if (thread.agent && thread.agent.state !== "done") return false;
  const last = thread.comments[thread.comments.length - 1];
  // A person's or a task's word last, with no agent asked: nothing finished,
  // and a new comment is its first word.
  return !!last && (last.kind === "agent" || thread.comments.length === 1);
}

// -- handing off ------------------------------------------------------
// An agent that mentions another agent in its finished reply hands it the
// thread: that agent goes next, for the same person, bounded by what they
// may change. A few times for each word a person or a task says, so two
// agents can't pass work between them for ever.

/** Handoffs after one word from a person or a task. */
export const MAX_HANDOFFS = 3;

/** For an agent's instructions: how to hand off. */
export const HANDOFF_WORDS = "To hand part of a request to another agent, when your role says to or the work needs someone else's skill, mention it (@its-handle) in your reply with state done, saying what you want it to do: it picks up the thread after you, for the same person. Mention another agent only to hand it work.";

/** The agent a thread's newest reply hands it to, or null: that reply is a
 *  finished one that mentions another agent, and fewer than MAX_HANDOFFS
 *  have gone since a person or a task last spoke. */
export function handoffTo(thread: Thread, agentIds: readonly string[]): string | null {
  if (thread.agent?.state !== "done") return null;
  const cs = thread.comments;
  const last = cs[cs.length - 1];
  if (!last || last.kind !== "agent") return null;
  const to = parseMentions(last.body, agentIds).find((m) => m !== last.author);
  if (!to) return null;
  let replies = 0;
  for (let i = cs.length - 1; i >= 0 && (cs[i]!.kind === "agent" || cs[i]!.kind === "system"); i--) if (cs[i]!.kind === "agent") replies++;
  // The first reply answered the person; each after it is a handoff's.
  return replies - 1 < MAX_HANDOFFS ? to : null;
}

/** Where a task's reply in a thread stands, for the agent that answers it:
 *  the newest word a person or task said is the task's. Or the thread was
 *  handed to it by another agent's reply. */
export function followUpGuidance(thread: Pick<Thread, "comments" | "agent">): string {
  const newest = thread.comments[thread.comments.length - 1];
  if (newest?.kind === "agent" && thread.agent && newest.author !== thread.agent.id) {
    return `@${newest.author} handed this thread to you in its last reply: do what it asks of you there. The request it was working is above, and was asked by @${thread.agent.requestedBy}. `;
  }
  const asked = [...thread.comments].reverse().find((c) => c.kind !== "agent" && c.kind !== "system");
  if (!asked?.task) return "";
  const what = asked.task.event ? TRIGGERS.find((t) => t.event === asked.task!.event) : undefined;
  const why = what ? ` It went out on its own (${what.label.toLowerCase()}).` : "";
  return `The newest comment is the saved task “${asked.task.name}”, posted on its own: its words were written once in Settings.${why} Check what it asks of the work and words above in this thread; nobody is waiting on a reply to a question, so decide what you can. Change something only when the task asks for it, and if all is well, say so in one line. `;
}
