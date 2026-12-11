// The sidebar's list as a pure function of the threads and the controls:
// search (the server's matchesSearch: `#3`, `@user`, or text), the tag
// filter, the sort, and Open or Resolved — derived from the thread, never
// stored. A thread waiting on an agent stays in Open, its status line saying
// so; the server's tabOf still names it queued for agents and MCP.

import { isChat, liveOf, matchesSearch, sortThreads } from "../server/threads.js";
import type { Release, Thread } from "../server/types.js";

/** The chat's two lists: what's open, agents' work included, and what's resolved. */
export type ListTab = "open" | "resolved";

export function listOf(thread: Pick<Thread, "resolved">): ListTab {
  return thread.resolved ? "resolved" : "open";
}

export type SortOrder = "newest" | "oldest" | "user";

export interface ListControls {
  tab: ListTab;
  query: string;
  sort: SortOrder;
  /** Selected tag names: a thread shows when it carries any of them. */
  tags: string[];
}

function passesTags(thread: Thread, tags: string[]): boolean {
  if (tags.length === 0) return true;
  return thread.tags.some((t) => tags.includes(t.name));
}

/** Threads that pass the search and the tags, before the tab splits them.
 *  Review items read in the inbox, not the chat. */
export function filtered(threads: Thread[], controls: Pick<ListControls, "query" | "tags">, names: Record<string, string> = {}): Thread[] {
  return threads.filter((t) => !t.review && passesTags(t, controls.tags) && matchesSearch(t, controls.query, names));
}

/** What the list shows. */
export function visibleThreads(threads: Thread[], controls: ListControls, names: Record<string, string> = {}): Thread[] {
  const pool = filtered(threads, controls, names).filter((t) => listOf(t) === controls.tab);
  return sortThreads(pool, controls.sort);
}

/** Open comments on each page, as the chat counts them: review items read
 *  in the inbox and chat messages have no page. */
export function openByPage(threads: Thread[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of threads) {
    if (t.resolved || t.review || isChat(t) || !t.page.path) continue;
    const path = normalizePath(t.page.path);
    m.set(path, (m.get(path) ?? 0) + 1);
  }
  return m;
}

type Publish = { by: string; at: string };
type General = Pick<Release, "publishes" | "draftSince"> | null | undefined;

/** General updates' threads split at what's live: the
 *  comments already live leave the lists for the history under Resolved. */
export function splitPublished(threads: Thread[], general: General): { current: Thread[]; published: Thread[] } {
  const current: Thread[] = [];
  const published: Thread[] = [];
  for (const t of threads) (liveOf(t, general) ? published : current).push(t);
  return { current, published };
}

/** The history under Resolved: what passes the search and the tags, by the
 *  publish each went live with — those no publish records, "live", last —
 *  in the list's order. */
export function publishedGroups(threads: Thread[], general: General, controls: Omit<ListControls, "tab">, names: Record<string, string> = {}): { publish: Publish | "live"; threads: Thread[] }[] {
  const groups = new Map<Publish | "live", Thread[]>();
  for (const t of sortThreads(filtered(threads, controls, names), controls.sort)) {
    const p = liveOf(t, general);
    if (p) groups.set(p, [...(groups.get(p) ?? []), t]);
  }
  const order = (p: Publish | "live") => (p === "live" ? Infinity : Date.parse(p.at));
  const out = [...groups].map(([publish, list]) => ({ publish, threads: list })).sort((a, b) => order(a.publish) - order(b.publish));
  return controls.sort === "newest" ? out.reverse() : out;
}

/** The tags worth offering as filters: every tag a thread here carries, in
 *  the configured order first, then any custom ones alphabetically, plus any
 *  still selected so a selection never disappears from under the person. */
export function tagOptions(threads: Thread[], configured: string[], selected: string[] = []): string[] {
  const used = new Set<string>(selected);
  for (const t of threads) for (const tag of t.tags) used.add(tag.name);
  const ordered = configured.filter((t) => used.has(t));
  const extra = [...used].filter((t) => !configured.includes(t)).sort();
  return [...ordered, ...extra];
}

/** `/index.html`, `/about/` and `/about` are one page. */
export function normalizePath(path: string): string {
  let p = path.split(/[?#]/)[0] || "/";
  p = p.replace(/\/index\.html?$/i, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p || "/";
}

/** The deep link a comment's Copy link gives (contracts §4). */
export function threadLink(origin: string, thread: Pick<Thread, "id" | "page">): string {
  return `${origin}${thread.page.path}#outboard=${thread.id}`;
}

/** `#outboard-pin=main/3` → `main/3`: a change's preview, the dock closed at the pin. */
export function parsePinLink(hash: string): string | null {
  const m = /^#outboard-pin=([a-z0-9][a-z0-9-]*\/[1-9][0-9]*)$/.exec(hash);
  return m ? m[1]! : null;
}

/** `#outboard=main/3` → `main/3`. */
export function parseDeepLink(hash: string): string | null {
  const m = /^#outboard=([a-z0-9][a-z0-9-]*\/[1-9][0-9]*)$/.exec(hash);
  return m ? m[1]! : null;
}
