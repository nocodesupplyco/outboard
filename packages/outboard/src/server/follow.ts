// An agent keeps following a thread it was asked into. Once a thread
// has mentioned an agent — in its first comment or a reply — a later reply
// that names no agent still reaches it when the reply asks for something:
// more work, a change to what it did, an answer to its question. A reply
// that only thanks someone, talks to a teammate or notes something stays a
// comment. The writer reads the reply when it is set up; a keyword rule
// stands in without one. Either way the answer is only yes or no, and a yes
// queues the agent exactly as a mention would.

import { hasWriter } from "@nocodesupplyco/outboard-models";
import { writerClient } from "@nocodesupplyco/outboard-models/writer";
import { followerOf } from "./threads.js";
import type { AgentConfig, Comment, Thread } from "./types.js";

export { followerOf };

export interface FollowRequest {
  /** The agent's name, as people know it. */
  agent: string;
  /** The thread so far, oldest first, the new reply last. */
  comments: { author: string; agent: boolean; body: string }[];
  /** The agent's last state: `question` when it is waiting on an answer. */
  state: string;
  /** Other people the reply mentions, by handle. */
  mentions: string[];
}

/** Does the reply ask the agent for something? */
export type Follower = (req: FollowRequest) => Promise<boolean>;

export function followRequest(thread: Thread, reply: Comment, agent: AgentConfig, agents: AgentConfig[]): FollowRequest {
  const isAgent = (h: string) => agents.some((a) => a.id === h);
  const upTo = thread.comments.slice(0, thread.comments.findIndex((c) => c.id === reply.id) + 1);
  return {
    agent: agent.name,
    comments: upTo.filter((c) => c.kind !== "system").slice(-12).map((c) => ({ author: isAgent(c.author) ? agents.find((a) => a.id === c.author)!.name : c.author, agent: isAgent(c.author), body: c.body.slice(0, 1500) })),
    state: thread.agent?.state ?? "done",
    mentions: (reply.mentions ?? []).filter((m) => !isAgent(m)),
  };
}

const ASK = /\b(can you|could you|would you|will you|please|pls|try|make|change|move|add|remove|delete|drop|swap|replace|fix|update|tweak|adjust|increase|decrease|reduce|bigger|smaller|wider|narrower|tighter|looser|shorter|longer|more|less|instead|again|another|undo|revert|put|set|let'?s|go ahead|do it)\b/i;
const QUIET = /^\s*(thanks|thank you|thx|ty|great|nice|perfect|love it|looks good|lgtm|awesome|cool|👍|🙏|🎉)[\s!.]*$/i;

/** Without a writer: a reply that reads as a request, an answer to the
 *  agent's question, and not one addressed only to someone else. */
export function keywordFollower(req: FollowRequest): boolean {
  const reply = req.comments.at(-1)?.body ?? "";
  if (QUIET.test(reply)) return false;
  if (req.mentions.length > 0) return false;
  if (req.state === "question") return true;
  return ASK.test(reply) || /\?\s*$/.test(reply);
}

/** One small call to the writer, answered yes or no. */
export function writerFollower(): Follower {
  return async (req) => {
    const client = writerClient();
    if (!client) return keywordFollower(req);
    const text = await client.complete({
      system: [
        `You decide whether ${req.agent}, an AI agent that edits a website, should act on the newest reply in a comment thread it was already asked into. Nobody @mentioned it this time.`,
        `Answer yes when the reply asks for something to be done, changed, tried again or taken further (even implicitly: "a bit tighter", "now the heading too"), or answers a question ${req.agent} asked.`,
        `Answer no when it thanks, approves, chats, notes something for later, or is addressed to another person rather than ${req.agent}.`,
        "Reply with exactly one word: yes or no.",
      ].join("\n"),
      user: [
        req.state === "question" ? `${req.agent}'s last reply asked a question.` : "",
        req.mentions.length ? `The newest reply mentions: ${req.mentions.map((m) => `@${m}`).join(", ")}.` : "",
        "The thread, oldest first; the last is the newest reply:",
        ...req.comments.map((c) => `${c.agent ? `${c.author} (agent)` : c.author}: ${c.body}`),
      ]
        .filter(Boolean)
        .join("\n"),
      maxTokens: 2000,
      effort: "low",
    });
    return /^\W*yes\b/i.test(text.trim());
  };
}

/** Which follower runs in the background: an explicit one, else the writer when it is set up, else none (keywords run inline). */
export function defaultFollower(): Follower | null {
  return hasWriter() ? writerFollower() : null;
}

/** Queue the agent on a reply it follows, as the reply's author asking. */
export function queueFollow(thread: Thread, agent: AgentConfig, reply: Comment, at: string, allow: "anything" | "content"): Thread {
  return { ...thread, agent: { id: agent.id, state: "queued", requestedBy: reply.author, requestedAt: at, updatedAt: at, ...(allow === "content" ? { allow } : {}) } };
}
