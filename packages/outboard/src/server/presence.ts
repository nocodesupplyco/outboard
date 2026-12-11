// Who is in Outboard right now. Presence is ephemeral — it is never committed:
// a heartbeat every few seconds from each open tab, held in this process's
// memory, forgotten when the beats stop. One process is the local and
// self-hosted case; a serverless deploy needs a shared store behind the same
// interface (docs/outboard/contracts.md §3, "Presence").

export type PresenceState = "viewing" | "commenting" | "editing";

/** Where on the page someone is typing: the field's
 *  `data-outboard-field` (`pages/pricing#b3.text`), a page's element by its
 *  `data-outboard-src` on a site without a corpus, or an entry open in the
 *  content editor (`pages/pricing`). Others outline it and hold back. */
export interface PresenceAt {
  field?: string;
  src?: string;
  entry?: string;
}

export interface PresenceBeat {
  /** A browser tab: one person may have several open. */
  tab: string;
  page: string;
  title?: string;
  scope: string;
  state: PresenceState;
  at?: PresenceAt;
}

export interface Present {
  handle: string;
  name: string;
  page: string;
  title?: string;
  scope: string;
  state: PresenceState;
  /** Where they are typing, when they are. */
  where?: PresenceAt;
  /** Epoch ms of the person's latest beat from any tab. */
  at: number;
}

/** A beat older than this means the tab is gone (beats come every ~10s). */
export const PRESENCE_TTL_MS = 30_000;
const MAX_TABS = 500;

export class PresenceBoard {
  private tabs = new Map<string, Present & { tab: string }>();

  beat(who: { handle: string; name: string }, b: PresenceBeat, now = Date.now()): void {
    const key = `${who.handle}\u0000${b.tab}`;
    this.tabs.delete(key);
    this.tabs.set(key, { handle: who.handle, name: who.name, tab: b.tab, page: b.page, ...(b.title ? { title: b.title } : {}), scope: b.scope, state: b.state, ...(b.at && (b.at.field || b.at.src || b.at.entry) ? { where: b.at } : {}), at: now });
    // A bounded map: the oldest beats go first.
    while (this.tabs.size > MAX_TABS) this.tabs.delete(this.tabs.keys().next().value!);
  }

  leave(handle: string, tab: string): void {
    this.tabs.delete(`${handle}\u0000${tab}`);
  }

  /** One entry per person — their most recent tab — newest first. */
  list(now = Date.now()): Present[] {
    const people = new Map<string, Present>();
    for (const [key, p] of this.tabs) {
      if (now - p.at > PRESENCE_TTL_MS) {
        this.tabs.delete(key);
        continue;
      }
      // The map is in the order the beats came, so of two in the same
      // millisecond the later one is the newer: a tie goes to it.
      const seen = people.get(p.handle);
      if (!seen || p.at >= seen.at) {
        const { tab: _tab, ...rest } = p;
        people.delete(p.handle);
        people.set(p.handle, rest);
      }
    }
    return [...people.values()].reverse().sort((a, b) => b.at - a.at);
  }
}
