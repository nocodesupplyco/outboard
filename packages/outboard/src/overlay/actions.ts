// Everything the overlay does to the server and the store: loading, the
// ETag poll (every 5s while the tab is visible, every second while an
// agent has a request, at once after our own mutations), posting,
// replying, resolving, tagging, deleting, releases, notifications' read
// state, deep links and copy link.

import { showChanges, takeShown } from "./quick.js";
import { agentAwaited } from "./pace.js";
import { decideReview } from "../server/review.js";
import { addReply, createThread, liveOf, parseMentions } from "../server/threads.js";
import { NOTIFICATION_KINDS, type AgentAllowance, type AgentConfig, type Comment, type CommentRef, type EntryDoc, type NotificationKind, type TaskConfig, type Thread } from "../server/types.js";
import { ApiError, createApi, type Api, type Session } from "./api.js";
import type { PresenceAt, Present } from "../server/presence.js";
import { tileId, type CanvasPage } from "./canvas-layout.js";
import { releaseList } from "./release-list.js";
import { gathers } from "./release-pages.js";
import { clampSize, deviceOf, freshPreview, previewForComment, type Device, type Preview } from "./device.js";
import { activeInside, coarseNow, isCompact } from "./layers.js";
import { listOf, normalizePath, parseDeepLink, parsePinLink, threadLink } from "./list.js";
import { page, pageMeta, pageName, pagePath, samePage, setProblemsBase, topPage } from "./page.js";
import { onlyRearranged, showSaved } from "./inplace.js";
import { releaseHue } from "./format.js";
import { carryPrefs, saveHead, saveOpened, saveRead, savePrefs, saveSeen, type LastHead, type Prefs, type SavedView } from "./prefs.js";
import { adopt, encode, progress, release, standIns, type PendingFile } from "./files.js";
import { FIRST_VISIT, rememberMode, rememberSession, rememberUnsaved, store, type Draft, type FlashTone, type Mode, type PageRef, type View } from "./store.js";

/** The pill's panels: a panel's handle, Outboard's five or a site's own. */
export type Panel = string;
/** The panel a view belongs to, by its handle; a release's review and Past releases belong to none. */
export function panelOf(view: View): Panel | null {
  return panelFor(view)?.id ?? null;
}
import { panelById, panelFor } from "./panel-registry.js";
import { deriveNotifications } from "../server/notifications.js";
import { resumePublishing } from "./publishing.js";

let api: Api;
let base = "/outboard";
let etag: string | null = null;
let mainEtag: string | null = null;
let timer = 0;
let polling = false;

export function apiBase(): string {
  return base;
}
export function getApi(): Api {
  return api;
}

const POLL_MS = 5000;
/** A presence beat every other poll; the server forgets a tab after 30s. */
const BEAT_EVERY = 2;
let ticks = 0;
const TAB = (() => {
  try {
    const saved = sessionStorage.getItem("outboard-tab");
    if (saved) return saved;
    const id = Math.random().toString(36).slice(2, 12);
    sessionStorage.setItem("outboard-tab", id);
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 12);
  }
})();

/** Where this tab is typing: sent with every beat, and a change beats at once. */
let typing: PresenceAt | null = null;
/** Beats this often while someone else shares the page or the entry, so their outline follows within a few seconds. */
const CLOSE_MS = 2500;
let closeTimer = 0;

/** Say where this tab is typing now (null: nowhere); others see it on their next beat. */
export function typingAt(at: PresenceAt | null): void {
  if (JSON.stringify(at) === JSON.stringify(typing)) return;
  typing = at;
  void beat();
}

/** Someone else on this page and release, or in the entry this tab has open: beats keep the closer pace. */
export function sharesWith(people: readonly Present[], me: string | null, scope: string, page = location.pathname, at: PresenceAt | null = typing): boolean {
  return people.some((p) => p.handle !== me && ((p.page === page && p.scope === scope) || (!!at?.entry && p.scope === scope && (p.where?.entry === at.entry || !!p.where?.field?.startsWith(`${at.entry}#`)))));
}

/** Tell the server where this tab is and what it's doing; learn who else is here. */
export async function beat(): Promise<void> {
  const s = store.get();
  if (!s.session) return;
  clearTimeout(closeTimer);
  try {
    const { people } = await api.presence({ tab: TAB, page: location.pathname, title: pageName(document), scope: s.scope, state: s.mode === "idle" ? "viewing" : s.mode, ...(typing ? { at: typing } : {}) });
    store.set({ present: people });
    if (!document.hidden && sharesWith(people, s.session.user.handle, store.get().scope)) closeTimer = window.setTimeout(() => void beat(), CLOSE_MS);
  } catch {
    /* presence is a courtesy: a missed beat changes nothing */
  }
}

function leave(): void {
  // keepalive lets the request outlive the page; JSON keeps the CSRF rule.
  void fetch(`${base}/api/presence`, { method: "POST", keepalive: true, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tab: TAB, leaving: true }) }).catch(() => {});
}

export async function init(b: string): Promise<void> {
  base = b;
  setProblemsBase(b);
  api = createApi(b);
  try {
    const session = await api.session();
    // The text size is the signed-in person's: the last person's was drawn until now.
    const prefs = store.get().prefs;
    const textSize = prefs.textSizes[session.user.handle] ?? 1;
    if (textSize !== prefs.textSize) savePrefs({ ...prefs, textSize });
    store.set({ session, scope: session.scope, sidebarOpen: prefs.sidebarOpen, prefs: textSize === prefs.textSize ? prefs : { ...prefs, textSize } });
    if (session.hosted)
      void servedCommit().then((c) => {
        builtFrom = c;
        void syncLive();
      });
  } catch (e) {
    // Signed out (the session cookie no longer signs in): nothing of Outboard
    // shows, as for any visitor; the answer cleared the cookie the loader
    // reads, so the next page doesn't load the overlay at all.
    if (e instanceof ApiError && e.status === 401) {
      rememberSession(null);
      document.querySelector("outboard-app")?.remove();
      return;
    }
    store.set({ error: e instanceof Error ? e.message : "Couldn’t load comments." });
    return;
  }
  restoreView();
  resumePublishing();
  await Promise.all([poll(), beat()]);
  void followRelease(false);
  window.addEventListener("pagehide", leave);
  if (FIRST_VISIT) markAllRead();
  handleHash();
  window.addEventListener("hashchange", handleHash);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void Promise.all([poll(), beat()]);
  });
  schedule();
}

const FAST_MS = 1000;
let lastFull = 0;
let scheduled: "fast" | "slow" | null = null;

/** At the faster pace at once when a request has just been made (a send, a poll that found one). */
function hurry(): void {
  const s = store.get();
  if (scheduled === "slow" && !document.hidden && agentAwaited(s.threads, s.session?.user.handle ?? null)) schedule();
}

function schedule(): void {
  clearTimeout(timer);
  const s = store.get();
  const fast = !document.hidden && agentAwaited(s.threads, s.session?.user.handle ?? null);
  scheduled = fast ? "fast" : "slow";
  timer = window.setTimeout(
    async () => {
      payReload();
      if (!document.hidden) {
        // The rest keeps its five-second pace.
        const full = Date.now() - lastFull >= POLL_MS - 100;
        if (full) {
          lastFull = Date.now();
          await Promise.all([poll(), ++ticks % BEAT_EVERY === 0 ? beat() : null, awaitingLive ? checkLive() : null, ticks % FOLLOW_EVERY === 0 ? followRelease(true) : null, syncLive()]);
        } else await Promise.all([poll(), syncLive()]);
      }
      schedule();
    },
    fast ? FAST_MS : POLL_MS,
  );
}

/** Fetch what changed. Overlapping calls fold into one. */
export async function poll(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    const scope = store.get().scope;
    const res = await api.threads(scope, etag);
    if (res) {
      etag = res.etag;
      const before = store.get();
      if (before.loaded && before.session) {
        // A polite word for what others added since the last look (voiceover.md).
        const known = new Map(before.threads.map((t) => [t.id, t.comments.length]));
        const me = before.session.user.handle;
        for (const t of res.threads) {
          const had = known.get(t.id);
          const fresh = t.comments.slice(had ?? 0).filter((c) => c.author !== me && c.kind !== "system");
          if (fresh.length === 0) continue;
          announce(had === undefined ? `New comment #${t.number} from ${displayName(fresh[0]!.author)}.` : `${displayName(fresh[fresh.length - 1]!.author)} replied on #${t.number}.`);
        }
        const was = new Map(before.threads.map((t) => [t.id, t.agent?.state]));
        const done = res.threads.find((t) => t.agent?.state === "done" && (was.get(t.id) === "queued" || was.get(t.id) === "working") && showsHere(t));
        // Reopen the thread after the reload only when it is about this page.
        if (done) void agentDone(samePage(done.page.path, pagePath()) ? done.id : null);
      }
      if (before.loaded) showChanges(res.threads);
      store.set((s) => ({ threads: kept(s.threads, withSending(res.threads)), loaded: true, error: null }));
    } else if (!store.get().loaded) store.set({ loaded: true });
    if (scope !== "main") {
      const m = await api.threads("main", mainEtag).catch(() => null);
      if (m) {
        mainEtag = m.etag;
        store.set((s) => ({ mainThreads: kept(s.mainThreads, m.threads.map(overlay)) }));
      }
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) store.set({ error: "Your session ended. Sign in again to comment." });
  } finally {
    polling = false;
    hurry();
  }
}

// ------------------------------------------------------------- Claude's change, live

// On a hosted site this page is a build of one commit. When an agent
// finishes a request on this page, or the person saves a change of their
// own (an entry, a claim, words in Edit mode), the page reloads once
// the deployment serves a newer commit (its build of that change), opening
// the agent's thread again; a page elsewhere is newest next time it's
// opened anyway. Never while the person is typing: it waits until they're done.
let builtFrom: string | null = null;
let awaitingLive: { id: string | null; until: number; reload: boolean } | null = null;
const LIVE_WAIT_MS = 10 * 60_000;

/** This deployment renders its content on request: a change of words shows on a reload, with no build. */
let onRequest = false;

async function servedCommit(): Promise<string | null> {
  try {
    const res = await fetch(`${base}/api/build`, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const body = (await res.json()) as { commit?: string | null; onRequest?: boolean };
    onRequest = body.onRequest === true;
    return body.commit ?? null;
  } catch {
    return null;
  }
}

/** The commit whose content the page shows: one rendered on request says so; else its build's. */
function contentFrom(): string | null {
  return page().doc.querySelector('meta[name="outboard-content"]')?.getAttribute("content") || builtFrom;
}

/** The thread's change is in what this page renders: its scope's own build. Any page of it, since a change made for one page (a claim, a component, styles) can show on another. */
function showsHere(t: Thread): boolean {
  const s = store.get();
  return !!s.session?.hosted && builtFrom !== null && t.scope === s.session.scope && !previewElsewhere();
}

async function watchLive(id: string | null, agent = false, reload = true, quiet = false): Promise<void> {
  // A wait already needing a reload keeps needing one.
  awaitingLive = { id, until: Date.now() + LIVE_WAIT_MS, reload: reload || !!awaitingLive?.reload };
  store.set({ building: true });
  // A release's preview says when a build is on its way.
  const session = await api.session().catch(() => null);
  if (session) store.set({ session });
  if (reload && !quiet && session?.preview?.state === "building") flash(agent ? `Building ${firstAgentName()}’s change. This page reloads when it’s live.` : "Building your change. This page reloads when it’s live.", "info");
}

/** A change the person saved: on a hosted site whose build this page is,
 *  wait for the build that has it — reloading into it unless the
 *  page already shows the change (`shown`) — and hold Publish until then. */
export function awaitBuild(shown = false): void {
  const s = store.get();
  if (!s.session?.hosted || builtFrom === null || previewElsewhere()) return;
  // Rendered on request: what the page can't swap in shows on a reload, not a build.
  if (onRequest) {
    void syncLive();
    return;
  }
  void watchLive(null, false, !shown);
}

// ------------------------------------------------------------- the release, before its build

// Every content change since this page's build — the person's, a
// teammate's, Claude's — shown in place for everyone signed in, with the
// swaps a save makes on its own page, checked on every poll. What
// can't be shown word for word (an entry added or removed, blocks added or
// moved, code) reloads into its build once that is live, never while
// someone types.
let liveEtag: string | null = null;
let liveFrom: string | null = null;
let syncing: Promise<boolean> | null = null;
let waitedFor: string | null = null;
const GONE = "gone";
/** Something changed since the build that the page can't show until the build has it. */
let missing = false;
/** What the page shows of each entry changed since the build, as last swapped in. */
const shown = new Map<string, EntryDoc | null>();

/** A save the person showed on the page themselves: what it shows now. */
export function noteShown(id: string, doc: EntryDoc): void {
  shown.set(id, doc);
}

/** Show the release's newest content; true when the page shows all of it. */
function syncLive(): Promise<boolean> {
  const s = store.get();
  const from = contentFrom();
  if (!s.session?.hosted || builtFrom === null || from === null || previewElsewhere() || document.hidden) return Promise.resolve(true);
  syncing ??= showLive(from).finally(() => (syncing = null));
  return syncing;
}

async function showLive(from: string): Promise<boolean> {
  if (from !== liveFrom) {
    liveFrom = from;
    liveEtag = null;
    missing = false;
    needsBuild = false;
    // A page rendered again on request shows its own content: nothing swapped over it yet.
    if (onRequest) shown.clear();
  } else if (liveEtag === GONE) return true;
  try {
    const res = await api.live(from, liveEtag);
    if (res) {
      liveEtag = res.etag;
      let changed = false;
      const moved: string[] = [];
      if (res.live.code) missing = needsBuild = true;
      for (const e of res.live.entries) {
        const before = shown.has(e.id) ? shown.get(e.id)! : e.before;
        // An agent's quick change the page already shows: blocks
        // taken out or moved, nothing reworded, so there is nothing to reload for.
        const onPage = () => !!before && !!e.after && onlyRearranged(before, e.after) && takeShown(e.id);
        if (e.build) {
          if (onPage()) shown.set(e.id, e.after);
          else if (!shown.has(e.id) || JSON.stringify(shown.get(e.id)) !== JSON.stringify(e.after)) missing = true;
          continue;
        }
        if (JSON.stringify(before) === JSON.stringify(e.after)) continue;
        changed = true;
        moved.push(e.id);
        if (!before || !e.after || !(onPage() || showSaved(e.id, before, e.after))) missing = true;
        shown.set(e.id, e.after);
      }
      if (changed) announce("This page shows the newest changes.");
      // An entry open in the content editor follows a teammate's save while nothing is typed in it.
      if (moved.length) window.dispatchEvent(new CustomEvent<string[]>("outboard-entries", { detail: moved }));
    }
  } catch (e) {
    // A build the draft can't be compared with: nothing to show over it until the page is another build.
    if (e instanceof ApiError && e.status === 404) liveEtag = GONE;
    return true;
  }
  // Content the page can't swap in, on a page rendered on request:
  // a reload shows it now.
  if (missing && onRequest && !needsBuild) {
    reloadSoon(null, from);
    return false;
  }
  // What only a build can show: the page goes to it once it is live —
  // once per build, so a wait that ran out isn't started again over the same page.
  if (missing && !awaitingLive?.reload && waitedFor !== from) {
    waitedFor = from;
    void watchLive(null, false, true, true);
  }
  return !missing;
}

/** Claude finished a request in the release on screen: its content shows at once, and the page goes to the build only for what can't — or, rendered on request, reloads. */
async function agentDone(id: string | null): Promise<void> {
  if (await syncLive()) {
    if (showsHereNow() && !onRequest) void watchLive(null, true, false);
  } else if (onRequest && !needsBuild) reloadSoon(id, liveFrom);
  else void watchLive(id, true);
}

// ------------------------------------------------------------- rendered on request

/** Something since the build that only code can show: the page waits for its build. */
let needsBuild = false;
/** A reload owed, once the person isn't in the middle of something. */
let owedReload: { id: string | null } | null = null;
/** The content a reload was last made from, kept across the reload: a page
 *  that comes back with the same content (the branch couldn't be read) isn't
 *  reloaded again. */
const RELOADED_KEY = "outboard:reloaded-from";
function reloadedFrom(): string | null {
  try {
    return sessionStorage.getItem(RELOADED_KEY);
  } catch {
    return null;
  }
}

function reloadSoon(id: string | null, from: string | null): void {
  const key = from === null ? null : `${pagePath()} ${from}`;
  if (key !== null && reloadedFrom() === key) return;
  owedReload = { id: id ?? owedReload?.id ?? null };
  try {
    if (key !== null) sessionStorage.setItem(RELOADED_KEY, key);
  } catch {
    /* no storage: a page that can't show it is reloaded each time it's asked */
  }
  payReload();
}

function payReload(): void {
  if (!owedReload || busy()) return;
  const { id } = owedReload;
  owedReload = null;
  reloadPage(id);
}

function showsHereNow(): boolean {
  const s = store.get();
  return !!s.session?.hosted && builtFrom !== null && !previewElsewhere();
}

/** Whether the person is in the middle of something a reload would lose. */
function busy(): boolean {
  const s = store.get();
  const field = activeInside();
  return !!s.publishing || !!s.draft?.text.trim() || s.mode === "editing" || Object.keys(s.unsaved).length > 0 || !!s.modal || (!!field && "value" in field && String((field as HTMLInputElement).value).trim() !== "");
}

async function checkLive(): Promise<void> {
  const w = awaitingLive;
  if (!w) return;
  const commit = await servedCommit();
  if (commit && commit !== builtFrom) {
    if (!w.reload) {
      // The page already shows it: the build only catches up.
      awaitingLive = null;
      builtFrom = commit;
      store.set({ building: false });
      return;
    }
    if (busy()) return;
    awaitingLive = null;
    builtFrom = commit;
    store.set({ building: false });
    reloadPage(w.id);
  } else if (Date.now() > w.until) {
    awaitingLive = null;
    store.set({ building: false });
  }
}

/** Load the page again, a thread open when there is one. Split mode reloads only the site beside the sidebar. */
function reloadPage(id: string | null): void {
  const ctx = page();
  if (ctx.framed) {
    ctx.win.location.reload();
    return;
  }
  if (id) history.replaceState(history.state, "", `${window.location.pathname}${window.location.search}#outboard=${id}`);
  window.location.reload();
}

// ------------------------------------------------------------- the release, where it renders

// Picking a release loads the site as that release. On a hosted site that is
// the release's preview build; until it has one (a new release, a first
// change still building) the page stays where it is, and goes there by
// itself once the build is ready — never while the person is typing.
const FOLLOW_EVERY = 3;
let following = false;

/** Re-read the session while a hosted release's build is pending, then go to it when it's ready. */
async function followRelease(refresh: boolean): Promise<void> {
  const s = store.get();
  if (!s.session?.hosted || !s.session.release || following) return;
  // Its label and Publish follow changes made elsewhere too, every 15s.
  if (refresh) await refreshSession().catch(() => undefined);
  if (busy()) return;
  const session = store.get().session!;
  const changed = releaseState(session) !== "live";
  // General updates with nothing in draft are the live site: show that, not a stale draft build.
  const toSite = store.get().scope === "main" && !changed && !!session.site.url && originOf(session.site.url) !== window.location.origin;
  // Its preview only once that build is ready: going while it builds would land on the build before the change.
  if (!toSite && !((releaseState(session) === "draft" || releaseState(session) === "failed") && previewElsewhere())) return;
  following = true;
  showIn(store.get().scope, pagePath());
}

/** A publish just went live: from the draft's preview, straight back to
 *  the live site that now has it, not at the next look. */
export async function followPublished(): Promise<void> {
  await refreshSession().catch(() => undefined);
  await followRelease(false);
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export type ReleaseState = "live" | "draft" | "building" | "failed";

/** What the dock says of where you are: Live on the live site and on a
 *  release that has changed nothing yet, Building while its newest change
 *  builds (or its first build is under way), Draft otherwise. */
export function releaseState(session: Session | null): ReleaseState {
  // General updates draft too, on a hosted site: a release like any other here.
  if (!session?.release || session.release.published) return "live";
  if (session.changed === 0) return "live";
  const p = session.preview;
  // Its newest build failed: said, never left reading as building.
  if (session.hosted && p?.state === "failed") return "failed";
  if (session.hosted && p && (p.state === "building" || !p.current || !p.url)) return "building";
  return "draft";
}

/** Changes shown before the server has them, by thread id. */
const pending = new Map<string, Partial<Thread>>();
/** Comments edited and shown at once, by thread and comment id, until the save lands. */
const editsOnTheWay = new Map<string, Map<string, Comment>>();

// ------------------------------------------------------------- shown before it's saved

// A new comment, a reply, a resolve or a tag shows the moment it's made;
// the commit behind it follows in the background. What's still on its way
// is laid over every answer from the server until the server has it, so a
// poll never takes it away; a failure takes it back and says so.

/** New threads not yet saved, by their stand-in id (`<scope>/sending-<n>`). */
const sendingThreads = new Map<string, Thread>();
/** Each new thread's save: the thread as the server numbered it. Kept, so a late action on the stand-in still finds it. */
const settling = new Map<string, Promise<Thread>>();
/** Replies not yet saved, by thread id. */
const sendingReplies = new Map<string, Comment[]>();
let sendSeq = 0;

/** Whether a thread or a comment is still on its way to the server. */
export function isSending(id: string): boolean {
  return sendingThreads.has(id) || [...sendingReplies.values()].some((list) => list.some((c) => c.id === id));
}

/** The thread as the server knows it: a new one's save, awaited. */
function settled(thread: Thread): Promise<Thread> {
  return settling.get(thread.id) ?? Promise.resolve(thread);
}

/** The saved comment `saved` is the one shown as `sent`: same words, saved no earlier (a minute's grace for clocks that disagree). */
const isSaved = (saved: Comment, sent: Comment) => saved.author === sent.author && saved.body === sent.body && Date.parse(saved.at) >= Date.parse(sent.at) - 60_000;

/** One thread with its replies and changes still on their way laid over it. */
function overlay(t: Thread): Thread {
  let next = t;
  const extra = sendingReplies.get(t.id)?.filter((c) => !t.comments.some((k) => isSaved(k, c)));
  if (extra?.length) next = { ...next, comments: [...next.comments, ...extra], resolved: null };
  const edits = editsOnTheWay.get(t.id);
  if (edits?.size) next = { ...next, comments: next.comments.map((c) => edits.get(c.id) ?? c) };
  const shown = pending.get(t.id);
  return shown ? { ...next, ...shown } : next;
}

/** `next`, keeping each thread from `before` that didn't change, so a card
 *  or a pin whose thread is the same object doesn't draw again. */
function kept(before: Thread[], next: Thread[]): Thread[] {
  const had = new Map(before.map((t) => [t.id, t]));
  return next.map((t) => {
    const was = had.get(t.id);
    return was && JSON.stringify(was) === JSON.stringify(t) ? was : t;
  });
}

/** What the server answered, with everything still on its way laid over it. */
function withSending(threads: Thread[]): Thread[] {
  let list = threads.map(overlay);
  for (const t of sendingThreads.values()) {
    // A poll that lands after the commit but before the answer already has
    // it: the stand-in stays (it may be open) until the answer swaps them.
    const first = t.comments[0]!;
    list = list.filter((k) => !(k.scope === t.scope && k.page.path === t.page.path && !!k.comments[0] && isSaved(k.comments[0], first)));
    list.push(overlay({ ...t, comments: [first] }));
  }
  return list;
}

/** What `createThread` and `addReply` need of the session to show a comment as the server will save it. */
function writerOf(): { me: string; known: string[]; agents: AgentConfig[]; allow: "none" | AgentAllowance } | null {
  const session = store.get().session;
  if (!session) return null;
  const known = [...session.users.map((p) => p.handle), ...session.agents.map((a) => a.id)];
  const agents = session.agents.map((a) => ({ id: a.id, name: a.name, context: "", skills: [] }) as AgentConfig);
  return { me: session.user.handle, known, agents, allow: session.user.can?.agent ?? "anything" };
}

function upsert(thread: Thread): void {
  // An agent's quick change shows on the page with its reply.
  showChanges([thread]);
  store.set((s) => {
    // General feedback's thread, open from the inbox while a release is active.
    if (thread.scope !== s.scope && s.mainThreads.some((t) => t.id === thread.id)) return { mainThreads: s.mainThreads.map((t) => (t.id === thread.id ? thread : t)) };
    const list = s.threads.some((t) => t.id === thread.id) ? s.threads.map((t) => (t.id === thread.id ? thread : t)) : [...s.threads, thread];
    return { threads: list };
  });
  hurry();
}

function refreshSoon(): void {
  etag = null;
  void poll();
}

/** A handle changed: comments read with the new one as soon as the
 *  next list arrives, and someone renaming themselves keeps their text size. */
export function handleChanged(from: string, to: string): void {
  const prefs = store.get().prefs;
  const size = prefs.textSizes[from];
  if (size !== undefined && prefs.textSizes[to] === undefined) setPrefs({ textSizes: { ...prefs.textSizes, [to]: size } });
  etag = null;
  mainEtag = null;
  void poll();
}

export function announce(text: string): void {
  // Clear first so the same sentence twice is still read.
  store.set({ announce: "" });
  requestAnimationFrame(() => store.set({ announce: text }));
}

// ------------------------------------------------------------- view

/** The prefs reach storage at most every quarter second: dragging the dock's
 *  edge sets them on every pointer move, and the store is what draws.
 *  Leaving the page, or hiding it, writes what's waiting. */
let prefsWrite: ReturnType<typeof setTimeout> | null = null;
function flushPrefs(): void {
  if (prefsWrite === null) return;
  clearTimeout(prefsWrite);
  prefsWrite = null;
  savePrefs(store.get().prefs);
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPrefs);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushPrefs());
}

export function setPrefs(patch: Partial<Prefs>): void {
  const prefs = { ...store.get().prefs, ...patch };
  store.set({ prefs });
  prefsWrite ??= setTimeout(flushPrefs, 250);
}

/** The desktop text size, kept for whoever is signed in. */
export function pickTextSize(size: number): void {
  const s = store.get();
  const handle = s.session?.user.handle;
  setPrefs({ textSize: size, ...(handle ? { textSizes: { ...s.prefs.textSizes, [handle]: size } } : {}) });
}

/** A Settings page to open: its section, and an item in it. */
export type SettingsTo = { sub?: "agents" | "tasks" | "skills" | "users" | "profile" | "mcp" | "theme" | "notifications" | "site"; id?: string };

/** Open Settings, here rather than in its own chunk, so a menu can open it before it loads. */
export function openSettings(to: SettingsTo = {}): void {
  store.set({ view: { kind: "settings", ...to }, popover: null, palette: null });
  setSidebar(true);
}

export function setSidebar(open: boolean): void {
  store.set({ sidebarOpen: open, popover: null, ...(open ? {} : { palette: null }) });
  setPrefs({ sidebarOpen: open });
}

/** A pill tool: open its panel, or close the dock's panel when it is the one showing. */
export function togglePanel(panel: Panel): void {
  const s = store.get();
  const def = panelById(panel);
  if (!def) return;
  const showing = panelOf(s.view) === panel;
  if (s.sidebarOpen && showing) {
    setSidebar(false);
    return;
  }
  store.set({ view: def.open(s.view, showing), popover: null, palette: null, ...def.opening });
  setSidebar(true);
  def.onOpen?.();
}

export function setMode(mode: Mode): void {
  // A pick under way ends with any change of mode; stopping goes back to the mode it began in.
  const picking = store.get().picking;
  if (picking) {
    store.set({ picking: null });
    if (mode === "idle") mode = picking.back;
  }
  store.set({ mode, popover: null, ...(mode !== "idle" ? { modeChoice: mode } : {}) });
  rememberMode(mode);
  if (mode === "commenting") announce("Commenting. Click anything on the page to leave a comment. Press Escape to stop.");
  if (mode === "editing") announce("Editing. Click text on the page to change it; Return saves, Escape stops.");
  void beat();
}

let draftSeq = 0;

// ------------------------------------------------------------- picking from a box

let refSeq = 0;

/** Pick something on the page for the message in `box` ("chat" or a thread's
 *  id): Comment mode's own pointer, outline, ⌥ pen and area drag, and what
 *  they would pin goes to the box instead, with its picture. Pressed again,
 *  it stops. Neither the mode menu's choice nor the tab's mode changes. */
export function startPicking(box: string): void {
  const s = store.get();
  if (s.picking?.box === box) return stopPicking();
  // A comment being written keeps its words and pin, folded away.
  if (s.draft?.open) store.set({ draft: { ...s.draft, open: false } });
  store.set({ picking: { box, back: s.picking?.back ?? s.mode }, mode: "commenting", popover: null, palette: null });
  announce(`${compactHere() ? "Tap" : "Click"} something on the page to add it to your message. Press Escape to stop.`);
}

export function stopPicking(): void {
  const p = store.get().picking;
  if (p) store.set({ picking: null, mode: p.back });
}

/** What was picked lands in its box, and the mode goes back; its picture follows when it's taken. */
export function takePick(ref: Omit<PageRef, "id" | "thumb">): void {
  const p = store.get().picking;
  if (!p) return;
  const id = ++refSeq;
  store.set((s) => ({ picking: null, mode: p.back, picked: { ...s.picked, [p.box]: { ...ref, id, thumb: null } } }));
  announce(`${ref.label} is added to your message.`);
  void ref.shot.then((thumb) => {
    if (thumb) store.set((s) => (s.picked[p.box]?.id === id ? { picked: { ...s.picked, [p.box]: { ...s.picked[p.box]!, thumb } } } : {}));
  });
}

/** Take a box's pick out of it (its ✕, or sending it); null when it has none. */
export function dropPick(box: string): PageRef | null {
  const ref = store.get().picked[box] ?? null;
  if (ref)
    store.set((s) => {
      const picked = { ...s.picked };
      delete picked[box];
      return { picked };
    });
  return ref;
}

/** A pick back in its box after its message failed, unless another has taken its place. */
export function putPick(box: string, ref: PageRef): void {
  store.set((s) => (s.picked[box] ? {} : { picked: { ...s.picked, [box]: ref } }));
}

/** A data URL's picture as a file for a reply, named as a screenshot. */
function shotFile(url: string | null, id: number): PendingFile | null {
  const m = url ? /^data:(image\/(?:webp|png));base64,(.*)$/.exec(url) : null;
  if (!m) return null;
  const bin = atob(m[2]!);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: m[1] });
  return { id: `ref${id}`, name: `Screenshot.${m[1] === "image/png" ? "png" : "webp"}`, type: m[1]!, size: blob.size, blob, url: url!, picture: true };
}

/** A pick's picture: taken already, or a moment more for it, never forever. */
function shotOf(ref: PageRef): Promise<string | null> {
  return ref.thumb ? Promise.resolve(ref.thumb) : Promise.race([ref.shot, new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
}

const refOf = (ref: PageRef): CommentRef => ({ page: ref.page, anchor: ref.anchor });

/** Put a message in the chat's box, unsent: the chat opens on it, and the person reads, edits and sends it. */
export function draftMessage(text: string): void {
  store.set({ chatDraft: { text, nonce: ++draftSeq }, view: { kind: "list" }, query: "", tagFilter: [], popover: null, palette: null });
  setSidebar(true);
  announce("A message is drafted in the chat. Send it when it reads right.");
}

/** Open a thread in the panel; `atSize`, from a link or a notification, also shows its page at the size the comment was made at. */
export function openThread(id: string, atSize = false): void {
  const s = store.get();
  const thread = s.threads.find((t) => t.id === id);
  // A published General updates comment opens with the history shown, so Back lands beside it.
  const general = s.session?.scope === "main" ? s.session.release : null;
  store.set({ view: { kind: "thread", id }, selected: id, sidebarOpen: true, ...(thread ? { tab: listOf(thread) } : {}), ...(thread && liveOf(thread, general) ? { showPublished: true } : {}) });
  setPrefs({ sidebarOpen: true });
  if (thread && thread.anchor && samePage(thread.page.path, pagePath())) {
    if (atSize && atItsSize(thread, `${thread.page.path}#outboard=${thread.id}`)) return;
    pulse(id);
  }
}

// ------------------------------------------------------------- device preview

/** Whether this browser is compact: a phone, which previews a desktop. */
function compactHere(): boolean {
  return isCompact({ w: window.innerWidth, h: window.innerHeight });
}

/** The view menu: the page as a phone or a desktop shows it — this device's own kind is no preview at all. */
export function showDevice(device: Device): void {
  const s = store.get();
  if (s.canvas) store.set({ canvas: null, draft: null });
  const native: Device = compactHere() ? "phone" : "desktop";
  setPreview(device === native ? null : s.preview?.device === device ? s.preview : freshPreview(device));
}

// ------------------------------------------------------------- the view, kept

// The view picked — a preview at its size, or the canvas — is remembered
// with the layout, which a release switch carries to the release's address,
// so switching releases (or reloading) keeps it.

function viewNow(): SavedView {
  const s = store.get();
  if (s.canvas) return "canvas";
  return s.preview ? { device: s.preview.device, width: s.preview.width, height: s.preview.height } : null;
}

let viewTimer = 0;
function rememberView(): void {
  clearTimeout(viewTimer);
  // Settled, not every frame of a drag.
  viewTimer = window.setTimeout(() => {
    const v = viewNow();
    if (JSON.stringify(v) !== JSON.stringify(store.get().prefs.view)) setPrefs({ view: v });
  }, 250);
}

/** Save the view now, ahead of a navigation: the page that loads next reads it, and the timer above would not have run. */
function saveView(): void {
  clearTimeout(viewTimer);
  const v = viewNow();
  if (JSON.stringify(v) !== JSON.stringify(store.get().prefs.view)) setPrefs({ view: v });
}

function restoreView(): void {
  const v = store.get().prefs.view;
  let last = { preview: store.get().preview, canvas: store.get().canvas };
  store.subscribe(() => {
    const s = store.get();
    if (s.preview === last.preview && s.canvas === last.canvas) return;
    last = { preview: s.preview, canvas: s.canvas };
    rememberView();
  });
  if (!v) return;
  if (v === "canvas") {
    const s = store.get();
    if (gathers(s)) openCanvas([], s.session!.release!.name, true);
    else
      void api
        .index()
        .then((idx) => openCanvas(idx.pages.map((p) => ({ path: p.id, title: p.title })), "All pages"))
        .catch(() => undefined);
    return;
  }
  const native: Device = compactHere() ? "phone" : "desktop";
  if (v.device !== native) setPreview({ device: v.device, ...clampSize(v) });
}

// ------------------------------------------------------------- the canvas

/** Lay pages out side by side, each a desktop at its full length: the active release's (`release`, kept up to date as pages are added), or these. */
export function openCanvas(pages: CanvasPage[], label: string, release = false): void {
  if (pages.length === 0 && !release) return;
  // A touch device holds one desktop page at a time, a screen tall: its
  // browser keeps a framed page at its full size, so a row of them, or one
  // at its whole length, closes the tab. There the canvas is the Desktop
  // preview, and the dock's arrows step through the release's pages.
  if (coarseNow()) {
    const now = store.get().preview;
    if (now?.device !== "desktop") setPreview(freshPreview("desktop"));
    announce(release ? `${label}, one page at a time. The arrows beside Review step through its pages.` : "This page as a desktop.");
    return;
  }
  // A preview opened from the canvas isn't where the canvas came from: that one is.
  const behind = store.get().behind;
  const from = behind ? (behind.from ?? null) : store.get().preview;
  // Read before the preview's frame goes: the page being looked at is the frame's.
  const here = normalizePath(pagePath());
  if (store.get().preview) setPreview(null);
  // On a phone the open sheet would cover the row: the canvas takes the screen.
  store.set({ canvas: { pages, label, release, active: null, focus: null, from, here }, mode: "idle", draft: null, ...(compactHere() ? { sidebarOpen: false, popover: null } : {}) });
  const what = release ? label : `${pages.length} page${pages.length === 1 ? "" : "s"}`;
  announce(coarseNow() ? `Canvas: ${what}. Drag to move around, pinch to zoom, and tap a page to open it.` : `Canvas: ${what}. Drag or scroll to move around, pinch or hold Control to zoom, and click a page to work in it. Escape closes it.`);
}

export function closeCanvas(): void {
  const c = store.get().canvas;
  if (!c) return;
  store.set({ canvas: null, draft: null });
  // Opened from a device preview, it goes back to it: the canvas is that preview, widened to every page.
  if (c.from) setPreview({ device: c.from.device, width: c.from.width, height: c.from.height });
}

/**
 * Open a page from a touch device's canvas, where a tile is the page's
 * picture: the page itself, live, as a desktop a screen tall — the Desktop
 * preview — with the canvas kept behind it for its Back.
 */
export function openFromCanvas(href: string): void {
  const c = store.get().canvas;
  if (!c) return;
  store.set({ canvas: null, draft: null, behind: { ...c, active: null, focus: null } });
  setPreview({ ...(c.from?.device === "desktop" ? c.from : freshPreview("desktop")), src: href });
}

/** Back from a page opened from the canvas, to the canvas, on that page. */
export function backToCanvas(): void {
  const c = store.get().behind;
  if (!c) return;
  const here = normalizePath(pagePath());
  // The canvas takes the screen: the page under it stays the one it was, whichever the frame showed.
  leaveStay = true;
  store.set({ preview: null, behind: null, canvas: { ...c, here }, mode: "idle", draft: null });
}

/** Work in a tile's page — or in none (null). */
export function activateTile(id: string | null): void {
  const c = store.get().canvas;
  if (!c || c.active === id) return;
  store.set({ canvas: { ...c, active: id }, draft: null });
}

/**
 * Bring a page's tile into view and work in it. `href` is a path, perhaps
 * with a comment's deep link (`#outboard=…`), shown once the page is up. False
 * when the canvas holds no such page.
 */
export function focusTile(href: string): boolean {
  const c = store.get().canvas;
  if (!c) return false;
  const [path, hash = ""] = href.split("#");
  const s = store.get();
  const pages = c.release ? releaseList(s.releasePages, s.threads) : c.pages;
  const page = pages.find((p) => samePage(p.path, path || "/"));
  if (!page) return false;
  const thread = parseDeepLink(`#${hash}`) ?? undefined;
  // A touch device's canvas holds pictures: a comment opens on its page, not here.
  if (thread && coarseNow()) return false;
  // Every tile is a desktop: a phone's comment opens on its page's desktop.
  const id = tileId(page.path);
  store.set({ canvas: { ...c, active: id, focus: { id, nonce: Date.now(), ...(thread ? { thread } : {}) } } });
  return true;
}

/** Where the frame goes when a preview closes on the way to a comment elsewhere (app.tsx reads it). */
let leaveTo: string | null = null;
/** The frame is closing for the canvas: the top page keeps its place whatever the frame showed. */
let leaveStay = false;
export function takeLeaveStay(): boolean {
  const stay = leaveStay;
  leaveStay = false;
  return stay;
}
export function takeLeaveTo(): string | null {
  const href = leaveTo;
  leaveTo = null;
  return href;
}

export function setPreview(next: Preview | null, href?: string): void {
  const was = store.get().preview;
  if (!next && was && href) leaveTo = href;
  // Closed any other way than its Back, the canvas behind it is let go of.
  store.set(next ? { preview: next } : { preview: null, behind: null });
  if (next && !was) announce(next.device === "phone" ? `Showing the page as a phone, ${next.width} by ${next.height}. Drag the frame's edges to resize it.` : `Showing the page as a desktop, ${next.width} by ${next.height}. Pinch to zoom; drag to move around.`);
  if (!next && was) announce(`Showing the page at this window's size.`);
}

/**
 * A comment opens at the size it was made at: one made on a phone, opened
 * on a desktop, shows in the phone preview at that phone's size, and the
 * other way round. True when that moved the page (it opens on `href`).
 */
function atItsSize(thread: Thread, href: string): boolean {
  const s = store.get();
  // On the canvas, both sizes are there: the tile it was made on. A touch device's
  // canvas holds pictures, not pages: it closes, and the comment opens as it does without one.
  if (s.canvas && !coarseNow()) return focusTile(href);
  if (s.canvas) {
    store.set({ canvas: null, draft: null });
    saveView();
  }
  const next = previewForComment(thread.meta.viewport, compactHere(), store.get().preview);
  if (next === undefined) return false;
  const framed = page().framed;
  if (next) {
    // Not yet framed: the frame opens on the comment. Already framed (split): it moves there.
    setPreview(framed ? next : { ...next, src: href });
    if (framed) navigateTo(href);
    else store.set({ selected: thread.id });
    return true;
  }
  // Back to this browser's own size: the frame closes onto the comment.
  setPreview(null, href);
  return true;
}

/** Back from a thread: to the notification it was opened from, else the chat.
 *  Closing it lets go of its pin, so its card in the list isn't left filled. */
export function backToList(): void {
  const v = store.get().view;
  store.set({ view: v.kind === "thread" && v.from ? { kind: "alert", id: v.from } : ({ kind: "list" } satisfies View), selected: null });
}

export function pulse(id: string): void {
  store.set({ pulse: { id, nonce: Date.now() }, selected: id });
}

/** A card was clicked: go to its page and pin. Another page is a navigation with the deep link. */
export function goToThread(thread: Thread): void {
  const href = `${thread.page.path}#outboard=${thread.id}`;
  if (thread.anchor && atItsSize(thread, href)) return;
  if (!samePage(thread.page.path, pagePath())) {
    navigateTo(href);
    return;
  }
  pulse(thread.id);
}

/** Go to a page from a list of them (Content). On a phone the dock
 *  closes first, so the page arrives to be looked at — as a change's Preview
 *  does; beside a desktop's site the dock stays where it was. */
export function openPage(href: string): void {
  if (compactHere()) {
    store.set({ sidebarOpen: false });
    setPrefs({ sidebarOpen: false });
  }
  navigateTo(href);
}

export function navigateTo(href: string): void {
  // On the canvas, a page is a tile: go to it rather than away. A page it doesn't hold closes it.
  if (store.get().canvas) {
    if (focusTile(href)) return;
    closeCanvas();
    // The page that loads next must not read "canvas" and open it again.
    saveView();
    window.location.href = href;
    return;
  }
  const ctx = page();
  if (ctx.framed) {
    // The site lives in the frame: navigate it, and the top URL follows on load.
    ctx.win.location.href = href;
  } else window.location.href = href;
}

// ------------------------------------------------------------- deep links

/** Leave the URL clean, so a reload does not reopen what a link opened. */
function cleanHash(): void {
  try {
    history.replaceState(history.state, "", window.location.pathname + window.location.search);
    if (page().framed) page().win.history.replaceState(page().win.history.state, "", page().win.location.pathname + page().win.location.search);
  } catch {
    /* sandboxed */
  }
}

export function handleHash(): void {
  // A change's preview: the page with the dock closed, at the comment's pin.
  const pin = parsePinLink(window.location.hash) ?? (page().framed ? parsePinLink(page().win.location.hash) : null);
  if (pin) {
    cleanHash();
    store.set({ sidebarOpen: false });
    const t = store.get().threads.find((x) => x.id === pin);
    if (t?.anchor && samePage(t.page.path, pagePath())) pulse(pin);
    return;
  }
  const id = parseDeepLink(window.location.hash) ?? (page().framed ? parseDeepLink(page().win.location.hash) : null);
  if (!id) return;
  const s = store.get();
  const thread = s.threads.find((t) => t.id === id);
  cleanHash();
  if (!thread) {
    const scope = id.split("/")[0]!;
    store.set({ elsewhere: scope !== s.scope ? id : null, sidebarOpen: true, view: { kind: "list" } });
    if (scope === s.scope) announce(`Comment #${id.split("/")[1]} is gone. It may have been deleted.`);
    return;
  }
  openThread(id, true);
}

export async function copyLink(thread: Thread): Promise<void> {
  thread = await settled(thread);
  const url = threadLink(window.location.origin, thread);
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = url;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch {
      /* nothing more to try */
    }
    ta.remove();
  }
  announce(`Link to #${thread.number} copied.`);
  flash(`Link to #${thread.number} copied`);
}

/** A problem that must be read: it stays until dismissed or replaced. */
export function notify(text: string): void {
  store.set({ notice: text });
  announce(text);
}

export function setUnsaved(id: string, value: { version: string; doc: EntryDoc; base?: EntryDoc } | null): void {
  const unsaved = { ...store.get().unsaved };
  if (value) unsaved[id] = value;
  else delete unsaved[id];
  store.set({ unsaved });
  rememberUnsaved(unsaved);
}

/** A confirmation for an action with no other visible result: it shows in the dock and runs out on its own (notice.tsx).
 *  Its check says something went through; a hint is `info` and a failure `problem`, so neither reads as done. */
export function flash(text: string, tone: FlashTone = "done"): void {
  store.set((s) => ({ flash: { text, id: s.flash.id + 1, tone } }));
}

// ------------------------------------------------------------- mutations

export function updateDraft(patch: Partial<Draft>): void {
  const d = store.get().draft;
  if (d) store.set({ draft: { ...d, ...patch } });
}

/** The new comment's X, a tap outside it, Escape: the draft and its files go. */
export function discardDraft(): void {
  const d = store.get().draft;
  if (!d) return;
  release(d.files);
  store.set({ draft: null });
}

/** Files on their way: encoded (photos shrunk), then sent with their comment, progress shown on the stand-ins. */
async function withFiles<T>(keys: string[], files: PendingFile[], send: (files: { name: string; data: string }[] | undefined, onProgress: (fraction: number) => void) => Promise<T>): Promise<T> {
  if (files.length === 0) return send(undefined, () => {});
  try {
    const encoded = await encode(files);
    return await send(encoded, (f) => progress(keys, Math.min(0.98, f)));
  } finally {
    progress(keys, 1);
  }
}

/** Show a new thread at once, numbered as the server will most likely
 *  number it, and save it in the background. Resolves with the
 *  thread as saved; a failure takes it away and rejects with the reason. */
function postThread(input: Pick<Thread, "page" | "anchor" | "meta" | "task"> & { body: string; attachments?: string[] }, save: (scope: string) => Promise<Thread>, w: NonNullable<ReturnType<typeof writerOf>>, noun: "Comment" | "Message"): Promise<Thread> {
  const s = store.get();
  const scope = s.scope;
  const temp = `${scope}/sending-${++sendSeq}`;
  const number = Math.max(0, ...s.threads.filter((t) => t.scope === scope).map((t) => t.number)) + 1;
  const shown: Thread = { ...createThread({ scope, number, ...input, author: w.me, at: new Date().toISOString(), known: w.known, agents: w.agents, allow: w.allow }), ...(input.task ? { task: input.task } : {}), id: temp };
  sendingThreads.set(temp, shown);
  store.set((st) => ({ threads: [...st.threads, shown], selected: temp, tab: listOf(shown), view: { kind: "list" } }));
  announce(`${noun} posted${shown.agent ? `. ${agentName(shown.agent.id)} is queued` : ""}.`);

  const saving = save(scope);
  settling.set(temp, saving);
  return saving.then(
    (thread) => {
      sendingThreads.delete(temp);
      // What was done to the stand-in meanwhile follows it to its number.
      const replies = sendingReplies.get(temp);
      if (replies) sendingReplies.set(thread.id, [...(sendingReplies.get(thread.id) ?? []), ...replies]);
      sendingReplies.delete(temp);
      const change = pending.get(temp);
      if (change) pending.set(thread.id, change);
      pending.delete(temp);
      const real = overlay(thread);
      // An agent's quick change shows on the page with its reply.
      showChanges([thread]);
      store.set((st) => {
        const opened = st.opened[temp] !== undefined ? { ...st.opened, [thread.id]: st.opened[temp]! } : st.opened;
        return {
          threads: [...st.threads.filter((t) => t.id !== temp && t.id !== thread.id), real!],
          selected: st.selected === temp ? thread.id : st.selected,
          view: st.view.kind === "thread" && st.view.id === temp ? { kind: "thread", id: thread.id } : st.view,
          opened,
        };
      });
      if (thread.number !== number) announce(`${noun} saved as #${thread.number}.`);
      refreshSoon();
      return thread;
    },
    (e) => {
      sendingThreads.delete(temp);
      sendingReplies.delete(temp);
      pending.delete(temp);
      store.set((st) => ({
        threads: st.threads.filter((t) => t.id !== temp),
        selected: st.selected === temp ? null : st.selected,
        view: st.view.kind === "thread" && st.view.id === temp ? { kind: "list" } : st.view,
      }));
      throw e;
    },
  );
}

/** Post the draft: it shows in the list and on the page at once and saves
 *  in the background. A failure takes it away and brings the draft back
 *  with the reason. */
export function postDraft(): void {
  const d = store.get().draft;
  const w = writerOf();
  if (!d || (d.text.trim() === "" && d.files.length === 0) || !w) return;
  const body = d.text.trim();
  const keys = standIns(d.files);
  store.set({ draft: null });
  postThread(
    { page: d.page, anchor: d.anchor, meta: d.meta, body, attachments: keys },
    async (scope) => {
      // The screenshot started at the click; give it a moment more, never forever.
      const shot = await Promise.race([d.shot, new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
      const thread = await withFiles(keys, d.files, (files, onProgress) => api.createThread({ page: d.page, anchor: d.anchor, meta: d.meta, body, ...(shot ? { screenshot: shot } : {}), ...(files ? { files } : {}), scope }, onProgress));
      adopt(keys, thread.comments[0]?.attachments);
      return thread;
    },
    w,
    "Comment",
  ).catch((e) => {
    const why = e instanceof Error ? e.message : "Couldn’t post the comment.";
    // The words come back to the draft, unless another one has started.
    store.set((st) => (st.draft ? { notice: `Comment not posted: ${why}` } : { draft: { ...d, open: true, error: why } }));
    announce(`Comment not posted. ${why}`);
  });
}

/** Post to the release's chat: a thread pinned to nothing, on the
 *  active release, remembering the page it was posted from. It shows at
 *  once; a failure rejects, and the chat's box takes its words back. */
export function postMessage(text: string, attached: PendingFile[] = [], ref: PageRef | null = null): Promise<Thread> {
  const w = writerOf();
  if (!w) return Promise.reject(new Error("Sign in to post."));
  const body = text.trim();
  // With something picked on the page it is a comment pinned there, as Comment mode would make it.
  const { page: at, meta } = ref ?? pageMeta();
  const anchor = ref?.anchor ?? null;
  const keys = standIns(attached);
  return postThread(
    { page: at, anchor, meta, body, attachments: keys },
    async (scope) => {
      const shot = ref ? await shotOf(ref) : null;
      const thread = await withFiles(keys, attached, (files, onProgress) => api.createThread({ page: at, anchor, meta, body, ...(shot ? { screenshot: shot } : {}), ...(files ? { files } : {}), scope }, onProgress));
      adopt(keys, thread.comments[0]?.attachments);
      return thread;
    },
    w,
    ref ? "Comment" : "Message",
  );
}

/** Run a task now: its words go to the release's chat as a message
 *  from you that mentions its agent — shown at once, saved in the background,
 *  and worked like any message that asks an agent. */
export function runTask(task: TaskConfig): Promise<Thread> {
  const w = writerOf();
  if (!w) return Promise.reject(new Error("Sign in to run a task."));
  const { page: at, meta } = pageMeta();
  return postThread({ page: at, anchor: null, meta, body: `@${task.agent} ${task.prompt}`, task: { id: task.id, name: task.name } }, () => api.runTask(task.id, { page: at, meta }), w, "Message");
}

export function agentName(id: string): string {
  return store.get().session?.agents.find((a) => a.id === id)?.name ?? id;
}

/** The site's first agent, for copy that names who to ask. */
export function firstAgentName(): string {
  return store.get().session?.agents[0]?.name ?? "the agent";
}

export function displayName(handle: string): string {
  const s = store.get().session;
  return s?.agents.find((a) => a.id === handle)?.name ?? s?.users.find((u) => u.handle === handle)?.name ?? handle;
}

export function isAgent(handle: string): boolean {
  return !!store.get().session?.agents.some((a) => a.id === handle);
}

/** A reply shows in the thread at once and saves in the background; a failure takes it back and throws. */
export async function reply(thread: Thread, body: string, attached: PendingFile[] = [], picked: PageRef | null = null): Promise<void> {
  const text = body.trim();
  const w = writerOf();
  const current = store.get().threads.find((t) => t.id === thread.id) ?? thread;
  // What the reply points at, and its picture as the reply's last file: shown at once when it's taken already.
  const ref = picked ? refOf(picked) : undefined;
  const now = picked ? shotFile(picked.thumb, picked.id) : null;
  const shown = now ? [...attached, now] : attached;
  const keys = standIns(shown);
  let temp: Comment | null = null;
  if (w) {
    const added = addReply(current, { body: text, author: w.me, at: new Date().toISOString(), known: w.known, agents: w.agents, allow: w.allow, attachments: keys, ...(ref ? { ref } : {}) });
    temp = { ...added.comment, id: `sending-${++sendSeq}` };
    sendingReplies.set(thread.id, [...(sendingReplies.get(thread.id) ?? []), temp]);
    upsert({ ...added.thread, comments: [...current.comments, temp] });
    announce(`Reply posted on #${thread.number}.`);
  }
  const drop = () => {
    // The stand-in may have been saved meanwhile: its replies moved to its number.
    for (const [id, list] of sendingReplies) {
      const left = list.filter((c) => c !== temp);
      if (left.length === list.length) continue;
      if (left.length) sendingReplies.set(id, left);
      else sendingReplies.delete(id);
    }
  };
  try {
    const target = await settled(thread);
    const later = picked && !now ? shotFile(await shotOf(picked), picked.id) : null;
    const next = await withFiles(keys, later ? [...shown, later] : shown, (files, onProgress) => api.reply(target.scope, target.number, text, files, onProgress, ref));
    // The saved reply: the newest of mine with these words.
    if (keys.length) adopt(keys, [...next.comments].reverse().find((c) => c.author === w?.me && c.body === text)?.attachments);
    drop();
    upsert(overlay(next));
    if (!w) announce(`Reply posted on #${target.number}.`);
  } catch (e) {
    drop();
    if (temp) store.set((st) => ({ threads: st.threads.map((t) => (t.comments.includes(temp!) ? { ...t, comments: t.comments.filter((c) => c !== temp) } : t)) }));
    throw e;
  } finally {
    refreshSoon();
  }
}

/** A change shown at once, while the commit behind it takes its seconds:
 *  a poll that answers first keeps it, and a failure puts the
 *  thread back as it was. */
async function patchNow(thread: Thread, shown: Partial<Thread>, body: { resolved?: boolean; tags?: string[]; agent?: "stop" }): Promise<Thread> {
  pending.set(thread.id, shown);
  upsert({ ...thread, ...shown });
  let target = thread;
  try {
    target = await settled(thread);
    const next = await api.patch(target.scope, target.number, body);
    pending.delete(thread.id);
    pending.delete(target.id);
    upsert(overlay(next));
    return next;
  } catch (e) {
    pending.delete(thread.id);
    pending.delete(target.id);
    upsert(target);
    throw e;
  } finally {
    refreshSoon();
  }
}

/** Whether the person may stop what the thread's agent is doing: a
 *  request waiting or at work, not stopped already, and a role that may
 *  ask an agent (the server holds the same line). */
export function canStop(thread: Thread): boolean {
  const a = thread.agent;
  if (!a || thread.resolved || a.stopped || (a.state !== "queued" && a.state !== "working")) return false;
  return store.get().session?.user.can?.agent !== "none";
}

/** Stop the thread's agent: shown at once, as the server will record it.
 *  A request not yet started is over; a run at work ends at its next turn. */
export async function stopAgent(thread: Thread): Promise<void> {
  const a = thread.agent;
  if (!a || !canStop(thread)) return;
  const at = new Date().toISOString();
  const stopped = { by: store.get().session?.user.handle ?? "", at };
  announce(`Stopping ${agentName(a.id)} on #${thread.number}.`);
  await patchNow(thread, { agent: { ...a, ...(a.state === "queued" ? { state: "done" as const, updatedAt: at } : {}), stopped } }, { agent: "stop" });
}

export async function setResolved(thread: Thread, resolved: boolean): Promise<void> {
  const me = store.get().session?.user.handle ?? "";
  const shown = { ...thread, resolved: resolved ? { by: me, at: new Date().toISOString() } : null };
  // Inside the thread, the list behind it follows the thread to its new tab.
  const v = store.get().view;
  if (v.kind === "thread" && v.id === thread.id) store.set({ tab: listOf(shown) });
  announce(resolved ? `#${thread.number} resolved.` : `#${thread.number} reopened.`);
  try {
    await patchNow(thread, { resolved: shown.resolved }, { resolved });
  } catch (e) {
    if (v.kind === "thread" && v.id === thread.id) store.set({ tab: listOf(thread) });
    throw e;
  }
}

export async function setTags(thread: Thread, tags: string[]): Promise<void> {
  const me = store.get().session?.user.handle ?? "";
  await patchNow(thread, { tags: tags.map((name) => thread.tags.find((t) => t.name === name) ?? { name, by: me }) }, { tags });
}

export async function deleteThread(thread: Thread): Promise<void> {
  const target = await settled(thread);
  await api.deleteThread(target.scope, target.number);
  thread = target;
  store.set((s) => ({ threads: s.threads.filter((t) => t.id !== thread.id), view: s.view.kind === "thread" && s.view.id === thread.id ? { kind: "list" } : s.view, selected: s.selected === thread.id ? null : s.selected }));
  announce(`#${thread.number} deleted.`);
  refreshSoon();
}

/** Start or stop editing a comment in place. */
export function setEditing(thread: Thread | null, commentId?: string): void {
  store.set({ editing: thread && commentId ? `${thread.id}/${commentId}` : null });
}

/** A comment's new words, shown at once: a poll that answers first
 *  keeps them, and a failure puts the old words back. */
export async function editComment(thread: Thread, commentId: string, body: string): Promise<void> {
  const text = body.trim();
  const was = thread.comments.find((c) => c.id === commentId);
  store.set({ editing: null });
  if (!was || text === "" || text === was.body) return;
  const w = writerOf();
  const mentions = w ? parseMentions(text, w.known) : was.mentions ?? [];
  const { mentions: _old, ...rest } = was;
  const shown: Comment = { ...rest, body: text, ...(mentions.length ? { mentions } : {}), edited: new Date().toISOString() };
  const edits = editsOnTheWay.get(thread.id) ?? new Map<string, Comment>();
  edits.set(commentId, shown);
  editsOnTheWay.set(thread.id, edits);
  const current = store.get().threads.find((t) => t.id === thread.id) ?? thread;
  upsert(overlay(current));
  announce("Comment edited.");
  const forget = () => {
    if (edits.get(commentId) === shown) edits.delete(commentId);
    if (edits.size === 0) editsOnTheWay.delete(thread.id);
  };
  try {
    const target = await settled(thread);
    const next = await api.editComment(target.scope, target.number, commentId, text);
    forget();
    upsert(overlay(next));
  } catch (e) {
    forget();
    const now = store.get().threads.find((t) => t.id === thread.id);
    if (now) upsert({ ...now, comments: now.comments.map((c) => (c.id === commentId ? was : c)) });
    throw e;
  } finally {
    refreshSoon();
  }
}

export async function deleteComment(thread: Thread, commentId: string): Promise<void> {
  const res = await api.deleteComment(thread.scope, thread.number, commentId);
  if ("deleted" in res) {
    store.set((s) => ({ threads: s.threads.filter((t) => t.id !== thread.id), view: { kind: "list" } }));
    announce(`#${thread.number} deleted.`);
  } else upsert(res as Thread);
  refreshSoon();
}

/** Read the session again (a release published, a role changed). */
export async function refreshSession(): Promise<void> {
  const session = await api.session();
  store.set({ session, scope: session.scope });
}

export async function switchRelease(slug: string, head?: LastHead): Promise<void> {
  const { go } = await api.activate(slug, pagePath());
  rememberSession(null);
  // A hosted release lives on its preview: go there, signed in.
  // Locally the release is the checked-out branch: the site's files changed under us.
  if (go) {
    // Still this address (the release has no such page, so its homepage): its row from the first frame too.
    if (head && go.startsWith("/")) saveHead(head);
    window.location.href = carryPrefs(go, store.get().prefs);
  } else {
    // This address shows the chosen release next: its row from the reload's first frame.
    if (head) saveHead(head);
    window.location.reload();
  }
}

/** Show `path` as `scope` has it. On a hosted site that's the scope's own
 *  deployment — a release's preview, the site for general feedback — reached
 *  signed in; locally, the page here. */
export function showIn(scope: string, path: string): void {
  if (store.get().session?.hosted) window.location.href = carryPrefs(`${base}/handoff?scope=${encodeURIComponent(scope)}&path=${encodeURIComponent(path)}`, store.get().prefs);
  else navigateTo(path);
}

/** A change's Preview: its page with the dock closed, scrolled to
 *  the comment that asked for it (`#outboard-pin=`), when there is one. */
export function previewChange(scope: string, path: string, thread?: string): void {
  store.set({ sidebarOpen: false });
  setPrefs({ sidebarOpen: false });
  const pin = thread ? `outboard-pin=${thread}` : "";
  if (store.get().session?.hosted)
    window.location.href = carryPrefs(`${base}/handoff?scope=${encodeURIComponent(scope)}&path=${encodeURIComponent(path)}`, store.get().prefs) + (pin ? `&${pin}` : "");
  else navigateTo(pin ? `${path}#${pin}` : path);
}

/** The active release's newest preview, when it isn't the page this is. */
export function previewElsewhere(): string | null {
  const url = store.get().session?.preview?.url;
  if (!url) return null;
  try {
    return new URL(url).origin === window.location.origin ? null : url;
  } catch {
    return null;
  }
}

/** Delete a release, then show general updates: its preview is no longer anyone's. */
export async function deleteRelease(slug: string): Promise<void> {
  await api.deleteRelease(slug);
  await switchRelease("main");
}

/** Start an undo of a published release — or, `before`, a roll back to
 *  before it — and stand in it, as a new release does. */
export async function undoRelease(slug: string, before: boolean): Promise<void> {
  standIn(await api.undoRelease(slug, before));
}

export async function createRelease(name: string): Promise<void> {
  standIn(await api.createRelease(name));
}

/** Stand in a release just started: the dock reads as it at once, loading,
 *  and the reload's first frame is it too — never General updates
 *  between. The page loads again because locally the site's files are now
 *  the new branch's, and a hosted release's are its own. */
function standIn(made: { slug: string; name: string; hue?: string }): void {
  const head = { scope: made.slug, name: made.name, hue: made.hue ?? releaseHue(made.slug) };
  saveHead(head);
  rememberSession(null);
  store.set({ switching: head, modal: null });
  window.location.reload();
}

export async function signOut(): Promise<void> {
  rememberSession(null);
  // On a release's preview the live site is signed in too: the answer says
  // where to go to sign out there, and that leads back here. The
  // page then loads signed out: a team-only page sends on to sign in.
  let then: string | undefined;
  try {
    then = (await api.signOut(window.location.pathname + window.location.search)).then;
  } finally {
    if (then) window.location.href = then;
    else window.location.reload();
  }
}

// ------------------------------------------------------------- notifications

export function notifications() {
  const s = store.get();
  if (!s.session) return [];
  const pool = s.scope === "main" ? s.threads : [...s.mainThreads, ...s.threads];
  const all = deriveNotifications(pool, s.session.user.handle, s.session.agents.map((a) => a.id), { role: s.session.user.role });
  // A kind turned off in Settings › Notifications never reaches the Inbox or its count.
  const muted = s.session.user.muted ?? [];
  return muted.length ? all.filter((n) => !muted.includes(n.kind)) : all;
}

let mutedQueue: Promise<unknown> = Promise.resolve();

/** Turn a kind of notification on or off for me: at once here, then
 *  saved to my entry in users.json, so every device I sign in on follows. A
 *  filter on a kind turned off goes back to All. */
export function muteKind(kind: NotificationKind, off: boolean): void {
  const s = store.get();
  if (!s.session) return;
  const before = s.session.user.muted ?? [];
  const next = new Set(off ? [...before, kind] : before.filter((k) => k !== kind));
  const muted = NOTIFICATION_KINDS.filter((k) => next.has(k));
  store.set({ session: { ...s.session, user: { ...s.session.user, muted } }, ...(off && s.alertKind === kind ? { alertKind: null } : {}) });
  mutedQueue = mutedQueue.then(() =>
    getApi()
      .saveMe({ muted })
      .catch((e: unknown) => {
        flash(e instanceof Error ? e.message : "Couldn’t save your notifications.", "problem");
        const now = store.get().session;
        if (now) store.set({ session: { ...now, user: { ...now.user, muted: before } } });
      }),
  );
}

/** A thread wherever it's loaded: the active scope's, or general feedback's. */
export function findThread(id: string): Thread | undefined {
  const s = store.get();
  return s.threads.find((t) => t.id === id) ?? s.mainThreads.find((t) => t.id === id);
}

/** Open a notification in full: read, in the panel, with what it's about. */
export function openAlert(id: string): void {
  markRead(id);
  store.set({ view: { kind: "alert", id }, sidebarOpen: true, popover: null });
}

/** "Open comment" from a notification: its thread in the panel, whose back
 *  returns to the notification; a pinned one on another page goes there. */
export function openFromAlert(alertId: string, threadId: string): void {
  const thread = findThread(threadId);
  // Pinned to nothing, it reads the same from any release: open it here, no switch.
  if (thread && !thread.anchor) {
    store.set({ view: { kind: "thread", id: threadId, from: alertId }, selected: threadId, sidebarOpen: true, popover: null });
    return;
  }
  openNotification(threadId);
  const v = store.get().view;
  if (v.kind === "thread" && v.id === threadId) store.set({ view: { ...v, from: alertId } });
}

/** "Go to page": a pinned comment's pin, else the page — in its own release when that isn't this one. */
/** The page you're on as a visitor sees it: the live site at the
 *  same path, in a new tab the loader keeps the dock out of (`#outboard=off`),
 *  whatever release this tab is in. */
export function openLiveSite(live: string): void {
  // A link rather than window.open: the new tab shares nothing with this one (its own sessionStorage).
  const a = document.createElement("a");
  a.href = `${live}${pagePath()}#outboard=off`;
  a.target = "_blank";
  a.rel = "noopener";
  a.click();
}

export function goToPage(path: string, scope: string, thread?: Thread): void {
  const s = store.get();
  // On a phone the sheet covers the page: put it away to show it.
  if (compactHere()) setSidebar(false);
  if (thread?.anchor && thread.scope === s.scope) {
    goToThread(thread);
    return;
  }
  if (samePage(path, pagePath())) return;
  if (scope !== s.scope && scope !== "main") showIn(scope, path);
  else navigateTo(path);
}

/** Take a review item's action: shown at once, committed behind. `null` undoes the decision. */
export async function decide(thread: Thread, label: string | null): Promise<void> {
  const w = writerOf();
  if (!w) return;
  const shown = decideReview(thread, { label, by: w.me, at: new Date().toISOString(), known: w.known, agents: w.agents, allow: w.allow });
  const change: Partial<Thread> = { review: shown.review!, resolved: shown.resolved, comments: shown.comments, agent: shown.agent };
  const put = upsert;
  pending.set(thread.id, change);
  put({ ...thread, ...change });
  announce(label === null ? "Undone." : `${label}.`);
  try {
    const next = await api.decide(thread.scope, thread.number, label);
    pending.delete(thread.id);
    put(next);
  } catch (e) {
    pending.delete(thread.id);
    put(thread);
    throw e;
  } finally {
    refreshSoon();
  }
}

/** Open `thread` as read up to its newest comment, so its pin stops calling for attention. */
export function markOpened(thread: Thread): void {
  const at = thread.comments.at(-1)?.at ?? "";
  const opened = store.get().opened;
  if (opened[thread.id] === at) return;
  const { [thread.id]: _, ...rest } = opened;
  const next = { ...rest, [thread.id]: at };
  saveOpened(next);
  store.set({ opened: next });
}

/** Whether someone else has written in `thread` since it was last open here. */
export function isUnread(thread: Thread, me: string | undefined, opened: Record<string, string>): boolean {
  const last = opened[thread.id] ?? "";
  return thread.comments.some((c) => c.author !== me && c.at > last);
}

export function markRead(id: string): void {
  const read = store.get().read;
  if (read.includes(id)) return;
  const next = [...read, id];
  saveRead(next);
  store.set({ read: next });
}

export function markAllRead(): void {
  const ids = notifications().map((n) => n.id);
  const next = Array.from(new Set([...store.get().read, ...ids]));
  saveRead(next);
  const newest = notifications()[0]?.at ?? store.get().seen;
  saveSeen(newest);
  store.set({ read: next, seen: newest });
}

export function markSeen(): void {
  const newest = notifications()[0]?.at;
  if (newest && newest > store.get().seen) {
    saveSeen(newest);
    store.set({ seen: newest });
  }
}

/** Open a notification's thread, wherever it lives. */
export function openNotification(threadId: string): void {
  const s = store.get();
  const thread = s.threads.find((t) => t.id === threadId) ?? s.mainThreads.find((t) => t.id === threadId);
  store.set({ popover: null });
  if (!thread) return;
  if (thread.scope !== s.scope) {
    store.set({ elsewhere: thread.id, sidebarOpen: true, view: { kind: "list" } });
    return;
  }
  if (!samePage(thread.page.path, pagePath())) {
    navigateTo(`${thread.page.path}#outboard=${thread.id}`);
    return;
  }
  openThread(thread.id, true);
}

