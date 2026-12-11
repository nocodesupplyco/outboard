// Notifications are derived from threads (contracts §3), never stored:
// comments that mention me; agent questions and results on threads I
// started or am in; replies to threads I started; review items addressed to
// me or my role. Read state lives in the browser. Pure, so the
// overlay can derive the same list.

import type { Notification, Thread } from "./types.js";
import { reviewFor } from "./review.js";
import { excerpt, parseMentions, participants, threadAuthor } from "./threads.js";

export function deriveNotifications(threads: Thread[], me: string, agentIds: Iterable<string>, opts: { since?: string; limit?: number; role?: string } = {}): Notification[] {
  const agents = new Set(agentIds);
  const items: Notification[] = [];
  for (const thread of threads) {
    const startedByMe = threadAuthor(thread) === me;
    const inThread = participants(thread).has(me);
    const lastAgentComment = [...thread.comments].reverse().find((c) => c.kind === "agent");
    for (const c of thread.comments) {
      if (c.author === me || c.kind === "system") continue;
      let kind: Notification["kind"] | null = null;
      if (thread.review && c === thread.comments[0]) kind = reviewFor(thread.review, me, opts.role) ? "review" : null;
      // An agent's @ of a person reaches them as a person's does: read from its words, as its reply records none.
      else if (c.mentions?.includes(me) || ((c.kind === "agent" || c.kind === "question") && !c.mentions && parseMentions(c.body, [me]).length > 0)) kind = "mention";
      else if (c.kind === "question" && (startedByMe || inThread)) kind = "question";
      else if (c.kind === "agent" && (startedByMe || inThread)) kind = thread.agent?.state === "done" && c === lastAgentComment ? "done" : "reply";
      else if (startedByMe && c !== thread.comments[0] && !agents.has(c.author)) kind = "reply";
      if (kind === null) continue;
      if (opts.since && c.at <= opts.since) continue;
      items.push({ id: `${thread.id}#${c.id}`, kind, thread: thread.id, by: c.author, at: c.at, excerpt: excerpt(c.body) });
    }
  }
  items.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  return items.slice(0, opts.limit ?? 50);
}
