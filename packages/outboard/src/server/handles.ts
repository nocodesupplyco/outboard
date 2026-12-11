// Handles that changed. A person's handle can be edited like their
// name, and an agent's like its name (`formerly` in outboard.json); everything in git keeps the handle it was written with, and reads
// through the person's `formerly` list in users.json, so an old comment, a
// mention in its words, a release someone started or a review item for them
// shows who they are now. Nothing is rewritten in history: a thread file
// takes the new handle only when someone next changes that thread.

import type { Release, Thread } from "./types.js";

/** `@old` in words → `@new`, by the same rule a mention is read by (`parseMentions`). */
export function renameMentions(body: string, aliases: ReadonlyMap<string, string>): string {
  if (aliases.size === 0 || !body.includes("@")) return body;
  return body.replace(/(^|[\s([{"'“‘])@([a-zA-Z0-9][a-zA-Z0-9-]*)/g, (whole, lead: string, word: string) => {
    const handle = word.replace(/-+$/, "");
    const now = aliases.get(handle.toLowerCase());
    return now ? `${lead}@${now}${word.slice(handle.length)}` : whole;
  });
}

/** A thread as it reads now: every handle it names, current. The same object when nothing changed. */
export function renameInThread(thread: Thread, aliases: ReadonlyMap<string, string>): Thread {
  if (aliases.size === 0) return thread;
  const h = (v: string) => aliases.get(v) ?? v;
  let changed = false;
  const comments = thread.comments.map((c) => {
    const author = h(c.author);
    const body = c.kind === "system" ? c.body : renameMentions(c.body, aliases);
    const mentions = c.mentions?.map(h);
    if (author === c.author && body === c.body && (mentions ?? []).every((m, i) => m === c.mentions![i])) return c;
    changed = true;
    return { ...c, author, body, ...(mentions ? { mentions: [...new Set(mentions)] } : {}) };
  });
  const tags = thread.tags.map((t) => (aliases.has(t.by) ? ((changed = true), { ...t, by: h(t.by) }) : t));
  const agent = thread.agent && (aliases.has(thread.agent.requestedBy) || aliases.has(thread.agent.id)) ? ((changed = true), { ...thread.agent, id: h(thread.agent.id), requestedBy: h(thread.agent.requestedBy) }) : thread.agent;
  const resolved = thread.resolved && aliases.has(thread.resolved.by) ? ((changed = true), { ...thread.resolved, by: h(thread.resolved.by) }) : thread.resolved;
  let review = thread.review;
  if (review) {
    const to = review.to?.map(h);
    const decided = review.decided && aliases.has(review.decided.by) ? { ...review.decided, by: h(review.decided.by) } : review.decided;
    // An action that asks an agent by its old handle asks it as it is now.
    const actions = review.actions.some((a) => a.kind === "agent" && a.agent && aliases.has(a.agent)) ? review.actions.map((a) => (a.kind === "agent" && a.agent ? { ...a, agent: h(a.agent) } : a)) : review.actions;
    if (decided !== review.decided || actions !== review.actions || (to ?? []).some((v, i) => v !== review!.to![i])) {
      changed = true;
      review = { ...review, actions, ...(to ? { to } : {}), ...(decided !== undefined ? { decided } : {}) };
    }
  }
  return changed ? { ...thread, comments, tags, agent, resolved, ...(review ? { review } : {}) } : thread;
}

/** A release as it reads now: who started, published or deleted it, current. */
export function renameInRelease(release: Release, aliases: ReadonlyMap<string, string>): Release {
  if (aliases.size === 0) return release;
  const h = (v: string) => aliases.get(v) ?? v;
  const by = <T extends { by: string } | null | undefined>(v: T): T => (v && aliases.has(v.by) ? { ...v, by: h(v.by) } : v);
  const next: Release = { ...release, createdBy: h(release.createdBy) };
  if (release.published) next.published = by(release.published);
  if (release.deleted) next.deleted = by(release.deleted);
  if (release.publishes) next.publishes = release.publishes.map(by);
  return next;
}

/** A short fingerprint of the aliases, for a version string: a rename changes what a thread list reads as. */
export function aliasesKey(aliases: ReadonlyMap<string, string>): string {
  if (aliases.size === 0) return "";
  let h = 0x811c9dc5;
  for (const [a, b] of [...aliases].sort()) for (const ch of `${a}>${b};`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return (h >>> 0).toString(36);
}
