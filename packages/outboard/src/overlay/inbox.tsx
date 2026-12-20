// The inbox: the notifications panel read like mail. The list is
// one row per item; a row opens the item in full in the panel — what it's
// about, the words in full, what changed, and what to do next — with the
// item before and after it a press away. Every item is a notification
// derived from threads (contracts §3); an agent's review item is a
// thread carrying `review`, drawn by its type.
//
// Types are open: `registerReviewType()` gives a type its word, icon and,
// when blocks aren't enough, its own detail. A type nobody registered reads
// by its blocks and actions, so an agent can put anything up for review
// without a line of overlay code.

import { useMemo, useState, type ReactNode } from "react";
import { decides, labelOf } from "../server/review.js";
import type { Comment, Notification, ReviewAction, ReviewBlock, ReviewItem, Thread } from "../server/types.js";
import { defaultAgent } from "../server/threads.js";
import { decide, displayName, findThread, flash, goToPage, openAlert, openFromAlert, reply } from "./actions.js";
import { agentLine, AgentLineText, Body, ThreadFace } from "./card.js";
import { TaskFace, taskOf } from "./face.js";
import { absoluteTime, GENERAL_NAME, plural, relativeTime } from "./format.js";
import { useEscape } from "./layers.js";
import { useUnread } from "./pill.js";
import { ChangesBody, changeCount, useRequestChanges, Words, type ReplyShots } from "./release.js";
import { store, useApp } from "./store.js";
import { Bubble, Check, ChevronDown, ChevronLeft, ChevronUp, ExternalIcon, Info, Robot, ThreadIcon } from "./ui/icons.js";
import { Tip } from "./ui/primitives.js";

type IconComponent = (p: { size?: number }) => ReactNode;

// ------------------------------------------------------------- the types

/** How the inbox draws one type of review item. Every field is optional. */
export interface ReviewType {
  /** A word for what it is, above the title: "SEO finding". Default: the type's last part, as words. */
  label?: string;
  icon?: IconComponent;
  /** The detail's body, in place of the item's blocks (its summary, actions and conversation stay). */
  Detail?: (p: { thread: Thread; review: ReviewItem }) => ReactNode;
}

const reviewTypes = new Map<string, ReviewType>();

/** Give a review item type its own word, icon or detail. Later registrations win. */
export function registerReviewType(type: string, renderer: ReviewType): void {
  reviewTypes.set(type, renderer);
}

/** `seo.finding` → "Finding", unless the type registered a label. */
export function typeLabel(type: string): string {
  const own = reviewTypes.get(type)?.label;
  if (own) return own;
  const last = type.split(".").at(-1) ?? type;
  const words = last.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The Inbox's filter: each kind, as the menu names it. */
export const KIND_NAMES: Record<Notification["kind"], string> = {
  mention: "Mentions",
  question: "Questions",
  reply: "Replies",
  done: "Finished tasks",
  review: "Reviews",
};

/** What each kind is, for Settings › Notifications. */
export const KIND_DETAIL: Record<Notification["kind"], string> = {
  mention: "Someone @mentions you",
  question: "An agent asks you something",
  reply: "Replies on threads you’re in",
  done: "An agent finishes a task you asked for",
  review: "An agent asks you to review something",
};

const KIND_TEXT: Record<Notification["kind"], string> = {
  mention: "mentioned you",
  question: "asked a question",
  reply: "replied",
  done: "finished",
  review: "asks for a review",
};

/** What happened, as the row's icon: said in the muted ink, like search's rows. */
export const KIND_ICON: Record<Notification["kind"], IconComponent> = {
  mention: Bubble,
  question: Info,
  reply: ThreadIcon,
  done: Check,
  review: Robot,
};

/** The comment a notification is about. */
function commentOf(n: Notification, thread: Thread | undefined): Comment | undefined {
  const id = n.id.slice(n.id.indexOf("#") + 1);
  return thread?.comments.find((c) => c.id === id);
}

interface Row {
  icon: IconComponent;
  title: string;
  snippet: string;
}

function rowOf(n: Notification, thread: Thread | undefined): Row {
  const review = n.kind === "review" ? thread?.review : undefined;
  if (review) {
    const d = review.decided;
    // An item posted with no words of its own beyond its title says what it is instead.
    const said = n.excerpt && n.excerpt !== review.title ? n.excerpt : `${typeLabel(review.type)} from ${displayName(n.by)}`;
    return { icon: reviewTypes.get(review.type)?.icon ?? KIND_ICON.review, title: review.title, snippet: d ? `${d.label} · ${displayName(d.by)}` : said };
  }
  return { icon: KIND_ICON[n.kind], title: `${displayName(n.by)} ${KIND_TEXT[n.kind]} on #${n.thread.split("/")[1]}`, snippet: n.excerpt };
}

/** The panel's list, after its search: what the detail steps through. */
function useShown(): Notification[] {
  const { items: all } = useUnread();
  const threads = useApp((s) => s.threads);
  const mainThreads = useApp((s) => s.mainThreads);
  const q = useApp((s) => s.alertQuery.trim().toLowerCase());
  const kind = useApp((s) => s.alertKind);
  return useMemo(() => {
    const of = kind ? all.filter((n) => n.kind === kind) : all;
    if (!q) return of;
    return of.filter((n) => {
      const r = rowOf(n, findThread(n.thread));
      return `${displayName(n.by)} ${n.by} ${r.title} #${n.thread.split("/")[1]} ${r.snippet}`.toLowerCase().includes(q);
    });
  }, [all, q, kind, threads, mainThreads]); // eslint-disable-line react-hooks/exhaustive-deps
}

const NONE_MUTED: readonly string[] = [];

// ------------------------------------------------------------- the list

/** Notifications, as a panel in the dock: mentions, questions and results from agents, and what agents put up for review. */
export function NotificationsView() {
  const { items: all } = useUnread();
  const items = useShown();
  const read = useApp((s) => s.read);
  const muted = useApp((s) => s.session?.user.muted) ?? NONE_MUTED;
  useApp((s) => s.threads);
  useApp((s) => s.mainThreads);
  // Unread first, under New and its count, then the rest under Earlier, each newest first:
  // Content's eyebrow and count, so what's new reads at a glance. With
  // nothing unread the list stands alone, no heading. The detail still steps in time order.
  const fresh = items.filter((n) => !read.includes(n.id));
  const earlier = items.filter((n) => read.includes(n.id));
  const groups = fresh.length === 0
    ? [{ id: "all", label: "", count: 0, items }]
    : [{ id: "new", label: "New", count: fresh.length, items: fresh }, ...(earlier.length > 0 ? [{ id: "earlier", label: "Earlier", count: 0, items: earlier }] : [])];
  return (
    <>
      {all.length === 0 ? (
        <p className="empty">{muted.length === 5 ? "Every kind of notification is turned off in Settings › Notifications." : "Mentions, questions and results from agents on your comments, and what agents ask you to review, show up here."}</p>
      ) : items.length === 0 ? (
        <p className="empty">Nothing in the Inbox matches.</p>
      ) : (
        <div className="bell__list">
          {groups.map((g) => (
            <section key={g.id} className="bell__group" aria-labelledby={g.label ? `outboard-inbox-${g.id}` : undefined} aria-label={g.label ? undefined : "Inbox"}>
              {g.label && (
                <h3 className="nav__label" id={`outboard-inbox-${g.id}`}>
                  {g.label}
                  {g.count ? <span className="nav__count">{g.count}</span> : null}
                </h3>
              )}
              <ul>
                {g.items.map((n) => {
                  const unread = !read.includes(n.id);
                  const thread = findThread(n.thread);
                  const r = rowOf(n, thread);
                  const Icon = r.icon;
                  return (
                    <li key={n.id}>
                      <button type="button" className={`item${unread ? " is-unread" : ""}${thread?.review?.decided ? " is-decided" : ""}`} onClick={() => openAlert(n.id)}>
                        <span className="item__icon" aria-hidden="true">
                          <Icon />
                        </span>
                        <span className="item__text">
                          <span className="item__title">{r.title}</span>
                          {r.snippet && <span className="item__snippet">{r.snippet}</span>}
                        </span>
                        <span className="item__hint">
                          {unread && <span className="bell__unread" role="img" aria-label="Unread" />}
                          <time className="mono" dateTime={n.at} title={absoluteTime(n.at)}>
                            {relativeTime(n.at)}
                          </time>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------- one item

/** One notification in full, with the ones before and after it a press away. */
export function AlertView({ id }: { id: string }) {
  const items = useShown();
  useApp((s) => s.threads);
  useApp((s) => s.mainThreads);
  const back = () => store.set({ view: { kind: "alerts" } });
  useEscape(true, back);
  const i = items.findIndex((n) => n.id === id);
  const n = items[i];
  const thread = n ? findThread(n.thread) : undefined;
  const [scrolled, setScrolled] = useState(false);
  const newer = i > 0 ? items[i - 1] : undefined;
  const older = i >= 0 ? items[i + 1] : undefined;
  return (
    <section className="thread alert" aria-label="Notification">
      <div className={`thread__bar${scrolled ? " is-scrolled" : ""}`}>
        <Tip text="Back to Inbox" prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" onClick={back}>
              <ChevronLeft />
            </button>
          )}
        </Tip>
        <span className="alert__count mono" aria-live="polite">
          {i >= 0 ? `${i + 1} of ${items.length}` : ""}
        </span>
        <div className="alert__step">
          <Tip text="Newer" prefer="bottom">
            {(tip) => (
              <button {...tip} type="button" className="icon-btn" disabled={!newer} onClick={() => newer && openAlert(newer.id)}>
                <ChevronUp />
              </button>
            )}
          </Tip>
          <Tip text="Older" prefer="bottom">
            {(tip) => (
              <button {...tip} type="button" className="icon-btn" disabled={!older} onClick={() => older && openAlert(older.id)}>
                <ChevronDown />
              </button>
            )}
          </Tip>
        </div>
      </div>
      <div className="thread__scroll alert__scroll" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)} key={id}>
        {!n || !thread ? (
          <div className="empty">
            <p>This notification is gone: its comment was deleted, or it’s too old to list.</p>
            <button type="button" className="btn btn--sm" onClick={back}>
              Back to Inbox
            </button>
          </div>
        ) : thread.review ? (
          <ReviewDetail n={n} thread={thread} review={thread.review} />
        ) : (
          <CommentDetail n={n} thread={thread} />
        )}
      </div>
    </section>
  );
}

/** Where a thread is: its page's path, and its release (general updates when it has none). */
function Where({ thread, page }: { thread: Thread; page: boolean }) {
  const releases = useApp((s) => s.session?.releases);
  const release = thread.scope === "main" ? GENERAL_NAME : (releases?.find((r) => r.slug === thread.scope)?.name ?? thread.scope);
  return (
    <p className="alert__where">
      {page && <span className="alert__path">{thread.page.path}</span>}
      <span className="alert__rel">{release}</span>
    </p>
  );
}

/** Who did what, when; the heading; where. A comment's heading is its page; a review item's, its title. */
function Head({ thread, n, label, title, icon }: { thread: Thread; n: Notification; label: string; title: string; icon?: IconComponent }) {
  const Icon = icon;
  // A review item about no page in particular sits on the home page: no path to show.
  const page = !thread.review || thread.page.path !== "/";
  // A task's post: shown as the task, not its owner.
  const said = thread.comments.find((c) => `${thread.id}#${c.id}` === n.id);
  const posted = said ? taskOf(thread, said) : undefined;
  return (
    <header className="alert__head">
      <div className="alert__by">
        {Icon ? (
          <span className="alert__icon" aria-hidden="true">
            <Icon />
          </span>
        ) : (
          posted ? <TaskFace /> : <ThreadFace thread={thread} by={n.by} />
        )}
        <span className="alert__who">
          <span className="alert__name">{posted ? posted.name : displayName(n.by)}</span> <span className="alert__verb">{label}</span>
        </span>
        <time className="mono alert__time" dateTime={n.at} title={absoluteTime(n.at)}>
          {relativeTime(n.at)}
        </time>
      </div>
      <h3 className="alert__title">{title}</h3>
      <Where thread={thread} page={page && (thread.review ? true : thread.page.title !== undefined && thread.page.title !== "")} />
    </header>
  );
}

/** A mention, a question, a reply or a result: the comment in full, what it answers, what changed. */
function CommentDetail({ n, thread }: { n: Notification; thread: Thread }) {
  const comment = commentOf(n, thread);
  const first = thread.comments[0]!;
  const fromAgent = comment?.kind === "agent";
  // An agent's result: its changes, open, and its before and after.
  // General updates have changes to show only where they draft on their own branch (hosted).
  const hosted = useApp((s) => !!s.session?.hosted);
  const files = fromAgent && (thread.scope !== "main" || hosted);
  const changes = useRequestChanges(thread.scope, thread.number, files);
  const attachments = comment?.attachments ?? [];
  const shots: ReplyShots | null = fromAgent && thread.screenshot && attachments[0] ? { before: thread.screenshot, after: attachments[0], title: thread.page.title ?? thread.page.path, agent: displayName(comment!.author) } : null;
  const quote = thread.anchor?.quote?.exact ?? thread.anchor?.text;
  // What the agent is doing now, unless this is its finished result saying so already.
  const line = n.kind === "done" ? null : agentLine(thread);
  const count = changeCount(changes);
  return (
    <>
      <Head thread={thread} n={n} label={`${KIND_TEXT[n.kind]} on #${thread.number}`} title={thread.page.title || thread.page.path} />
      <div className="alert__main">
        {quote && <p className="quote alert__quote">{quote}</p>}
        {comment && comment.id !== first.id && (
          <figure className="alert__ask">
            <figcaption>{displayName(first.author)} asked</figcaption>
            <p className="alert__askbody">
              <Body text={first.body} />
            </p>
          </figure>
        )}
        <p className="alert__body">
          <Body text={comment?.body ?? n.excerpt} />
        </p>
        {(count > 0 || shots) && (
          <section className="alert__changes" aria-label="Changes">
            <h4 className="alert__label">
              Changes{count > 0 && <span className="mono"> {count}</span>}
            </h4>
            <ChangesBody scope={thread.scope} number={thread.number} changes={changes} shots={shots} />
          </section>
        )}
        {line && (
          <p className={`alert__state alert__state--${thread.agent?.state}`}>
            <AgentLineText thread={thread} text={line} />
          </p>
        )}
      </div>
      <div className="alert__actions">
        <button type="button" className="btn btn--primary btn--sm" onClick={() => openFromAlert(n.id, thread.id)}>
          {n.kind === "question" ? "Answer" : "Open comment"}
        </button>
        {thread.page.path && (
          <button type="button" className="btn btn--sm" onClick={() => goToPage(thread.page.path, thread.scope, thread)}>
            Go to page
          </button>
        )}
      </div>
    </>
  );
}

/** What "Explain" asks the agent, in the item's own conversation. */
const EXPLAIN = "Explain this: what it means, why it matters, and what fixing it would change. Don’t change anything yet.";
const isAsk = (a: ReviewAction): a is Extract<ReviewAction, { kind: "agent" }> => a.kind === "agent";

/** An agent's review item: its own words, its blocks (or its type's detail), and what to do. */
function ReviewDetail({ n, thread, review }: { n: Notification; thread: Thread; review: ReviewItem }) {
  const can = useApp((s) => s.session?.user.can);
  const agents = useApp((s) => s.session?.agents);
  const [busy, setBusy] = useState(false);
  const type = reviewTypes.get(review.type);
  const summary = thread.comments[0]!;
  const replies = thread.comments.slice(1).filter((c) => c.kind !== "system").length;
  const d = review.decided;
  const run = async (label: string | null) => {
    if (busy) return;
    setBusy(true);
    try {
      await decide(thread, label);
    } catch (e) {
      flash(e instanceof Error ? e.message : "Couldn’t save that. Try again.", "problem");
    } finally {
      setBusy(false);
    }
  };
  const line = agentLine(thread);
  const Detail = type?.Detail;
  const shown = review.actions.filter((a) => !d || !decides(a));
  // The way out first, then where it leads.
  const quiet = [...shown.filter((a) => a.kind === "dismiss"), ...shown.filter((a) => !decides(a))];
  // Nothing said yet and an agent to ask: "Explain" asks it to say more here, changing nothing. After that, the conversation.
  const asks = review.actions.find(isAsk)?.agent;
  const explainer = replies === 0 && !thread.agent && can?.agent !== "none" ? ((agents ?? []).find((a) => a.id === asks) ?? defaultAgent<{ id: string; default?: boolean }>(agents ?? [])) : undefined;
  const explain = async (agent: { id: string }) => {
    if (busy) return;
    setBusy(true);
    try {
      await reply(thread, `@${agent.id} ${EXPLAIN}`);
      openFromAlert(n.id, thread.id);
    } catch (e) {
      flash(e instanceof Error ? e.message : "Couldn’t ask that. Try again.", "problem");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Head thread={thread} n={n} label={`· ${typeLabel(review.type)}`} title={review.title} icon={type?.icon ?? KIND_ICON.review} />
      <div className="alert__main">
        {summary.body.trim() !== review.title.trim() && (
          <p className="alert__body">
            <Body text={summary.body} />
          </p>
        )}
        {Detail ? <Detail thread={thread} review={review} /> : <Blocks blocks={review.blocks} />}
        {d && (
          <p className="alert__state alert__state--decided">
            <Check size={12} /> {d.label} · {displayName(d.by)} · {relativeTime(d.at)}
          </p>
        )}
        {line && (
          <p className={`alert__state alert__state--${thread.agent?.state}`}>
            <AgentLineText thread={thread} text={line} />
          </p>
        )}
      </div>
      {/* Two tiers: what gets it done and talking it over as buttons; the way out and where it leads as quiet links beneath. Decided, its choices give way to the decision and Undo. */}
      <div className="alert__actions">
        {shown.filter(isAsk).map((a, k) => (
          <ActionButton key={labelOf(a)} action={a} primary={k === 0 && !d} busy={busy} canAsk={can?.agent !== "none"} thread={thread} alertId={n.id} run={run} />
        ))}
        {explainer ? (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void explain(explainer)}>
            Explain
          </button>
        ) : (
          <button type="button" className="btn btn--sm" onClick={() => openFromAlert(n.id, thread.id)}>
            {replies > 0 ? `Discuss · ${plural(replies, "reply", "replies")}` : "Discuss"}
          </button>
        )}
        {(quiet.length > 0 || d) && (
          <div className="alert__more">
            {quiet.map((a) => (
              <ActionButton key={labelOf(a)} action={a} primary={false} quiet busy={busy} canAsk thread={thread} alertId={n.id} run={run} />
            ))}
            {d && (
              <button type="button" className="alert__link" disabled={busy} onClick={() => void run(null)}>
                Undo
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function ActionButton({ action, primary, quiet, busy, canAsk, thread, alertId, run }: { action: ReviewAction; primary: boolean; quiet?: boolean; busy: boolean; canAsk: boolean; thread: Thread; alertId: string; run: (label: string) => Promise<void> }) {
  const label = labelOf(action);
  const cls = quiet ? "alert__link" : `btn btn--sm${primary ? " btn--primary" : ""}`;
  if (decides(action)) {
    const blocked = action.kind === "agent" && !canAsk;
    return (
      <button type="button" className={cls} disabled={busy || blocked} title={blocked ? "Your role can’t ask an agent for changes" : undefined} onClick={() => void run(label)}>
        {action.kind === "agent" && <Robot size={12} />}
        {label}
      </button>
    );
  }
  if (action.kind === "link") {
    return (
      <a className={cls} href={action.href} target="_blank" rel="noopener noreferrer">
        {label}
        <ExternalIcon size={12} />
      </a>
    );
  }
  if (action.kind === "page") {
    return (
      <button type="button" className={cls} onClick={() => goToPage(action.path, thread.scope)}>
        {label}
      </button>
    );
  }
  return (
    <button type="button" className={cls} onClick={() => openFromAlert(alertId, action.thread)}>
      {label}
    </button>
  );
}

/** A review item's blocks, in order: the renderer every type has. */
export function Blocks({ blocks }: { blocks: ReviewBlock[] }) {
  return (
    <>
      {blocks.map((b, k) => (
        <BlockView key={k} block={b} />
      ))}
    </>
  );
}

function BlockView({ block }: { block: ReviewBlock }) {
  switch (block.kind) {
    case "text":
      return (
        <p className="alert__body">
          <Body text={block.text} />
        </p>
      );
    case "quote":
      return (
        <figure className="alert__ask">
          <p className="quote alert__quote">{block.text}</p>
          {block.cite && <figcaption>{block.cite}</figcaption>}
        </figure>
      );
    case "diff":
      // A change of format: each side whole, as written, where a word diff would read as noise.
      if (block.show === "sides")
        return (
          <section className="alert__sides" aria-label={block.label ?? "Before and after"}>
            {block.label && <h4 className="alert__label">{block.label}</h4>}
            <dl className="alert__facts">
              <div>
                <dt>Before</dt>
                <dd className="alert__src">{block.before}</dd>
              </div>
              <div>
                <dt>After</dt>
                <dd className="alert__src">{block.after}</dd>
              </div>
            </dl>
          </section>
        );
      return (
        <div className="alert__diff">
          {block.label && <span className="chg__label">{block.label}</span>}
          <Words item={{ label: block.label ?? "", change: !block.before ? "added" : !block.after ? "removed" : "changed", ...(block.before ? { before: block.before } : {}), ...(block.after ? { after: block.after } : {}) }} />
        </div>
      );
    case "list":
      return (
        <ul className="alert__list">
          {block.items.map((t, k) => (
            <li key={k}>
              <Body text={t} />
            </li>
          ))}
        </ul>
      );
    case "facts":
      return (
        <dl className="alert__facts">
          {block.items.map((f, k) => (
            <div key={k}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      );
    case "changes":
      return <ReleaseChangesBlock scope={block.scope} {...(block.thread !== undefined ? { thread: block.thread } : {})} />;
  }
}

function ReleaseChangesBlock({ scope, thread }: { scope: string; thread?: number }) {
  const changes = useRequestChanges(scope, thread, true);
  if (changeCount(changes) === 0) return null;
  return (
    <section className="alert__changes" aria-label="Changes">
      <h4 className="alert__label">Changes</h4>
      <ChangesBody scope={scope} {...(thread !== undefined ? { number: thread } : {})} changes={changes} shots={null} />
    </section>
  );
}
