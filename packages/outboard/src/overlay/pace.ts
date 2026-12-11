// How often the overlay asks after the threads (actions.ts): faster while an
// agent has someone's request, so its start and its reply show within a
// second of being saved.

import type { Thread } from "../server/types.js";

/** While an agent has someone's request — waiting, at work, or reading a
 *  reply that was just sent — the threads are asked after every second, so
 *  its start, its change on the page and its reply show within a second of
 *  being saved, not up to five later. Only for a few minutes after the
 *  request's last word: a request left waiting (an agent that works over
 *  MCP, say) settles back to the usual pace. */
const FAST_FOR_MS = 3 * 60_000;
export function agentAwaited(threads: readonly Thread[], me: string | null, now = Date.now()): boolean {
  return threads.some((t) => {
    if (t.resolved) return false;
    const a = t.agent;
    if (a && (a.state === "queued" || a.state === "working") && now - Date.parse(a.updatedAt) < FAST_FOR_MS) return true;
    // A reply of one's own the agent may still be reading, sent or sending.
    const last = t.comments.at(-1);
    return !!a && !!me && !!last && last.author === me && !last.kind && now - Date.parse(last.at) < 60_000;
  });
}
