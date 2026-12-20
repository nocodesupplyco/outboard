// A comment card, read like a Slack post: the author's
// face, a page comment's number in a small pin on it, the name and a
// relative time (absolute in its title), ⋯ (Copy link, Delete… last and
// red) and the resolve check top right; the body with @mentions drawn; a
// bottom row that is the thread (who replied, how many replies) and the
// agent's state. Metadata, tags and the page are in ⋯. A click
// anywhere but a control goes to the comment's page and pin. A thread shows
// the same card, its top row as the thread's bar.

import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import { normalizeTag } from "../server/config.js";
import { followerOf, isChat, tabOf } from "../server/threads.js";
import type { Thread } from "../server/types.js";
import { agentName, canStop, stopAgent, isAgent, copyLink, isSending, deleteThread, displayName, goToThread, openThread, setResolved, setTags, getApi, flash, editComment, setEditing } from "./actions.js";
import { EditBox } from "./composer.js";
import { Face, TaskFace } from "./face.js";
import { describeAnchor } from "./anchor.js";
import { absoluteTime, plural, relativeTime, relVars, WORD_MS, workingWord } from "./format.js";
import { mentionSegments } from "./mentions.js";
import { useEscape, useOutside } from "./layers.js";
import { Attachments } from "./files.js";
import { store, useApp } from "./store.js";
import { Check, ChevronLeft, Minus, More, Tag, ThreadIcon } from "./ui/icons.js";
import { Menu, Portal, Tip, usePlacement, type MenuItem } from "./ui/primitives.js";

/** A comment's words. A blank line starts a paragraph, drawn as its own
 *  block a short step below the last rather than a whole empty line under
 *  `pre-wrap`; a single line break stays a line break. */
export function Body({ text }: { text: string }) {
  const session = useApp((s) => s.session);
  const known = session ? [...session.users.map((u) => u.handle), ...session.agents.map((a) => a.id)] : [];
  const paras = text.split(/\n[ \t]*\n(?:[ \t]*\n)*/);
  if (paras.length === 1) return <Words text={text} known={known} />;
  return (
    <>
      {paras.map((p, i) => (
        <span key={i} className="para">
          <Words text={p} known={known} />
        </span>
      ))}
    </>
  );
}

function Words({ text, known }: { text: string; known: string[] }) {
  return (
    <>
      {mentionSegments(text, known).map((seg, i) =>
        seg.mention ? (
          <span key={i} className="mention" title={displayName(seg.mention)}>
            {seg.text}
          </span>
        ) : (
          <Fragment key={i}>{strong(seg.text)}</Fragment>
        ),
      )}
    </>
  );
}

/** `**words**`, which agents write for emphasis, as bold; nothing else of Markdown, so nobody's text is reinterpreted. */
export function strong(text: string): ReactNode {
  const parts = text.split(/\*\*([^*\n]+?)\*\*/g);
  if (parts.length === 1) return text;
  return parts.map((p, k) => (k % 2 === 1 ? <strong key={k}>{p}</strong> : p));
}

/** Who wrote a thread, as their face: a page comment wears its
 *  number in a small pin at the face's lower right, in the pin's tones, so
 *  it still matches its pin on the page and reads apart from a message. */
export function ThreadFace({ thread, by }: { thread: Thread; by?: string }) {
  const releases = useApp((s) => s.session?.releases);
  const author = by ?? thread.comments[0]?.author ?? "";
  // A task's run wears the task's face, unless someone else is the one shown.
  const face = thread.task && author === thread.comments[0]?.author ? <TaskFace /> : <Face handle={author} name={displayName(author)} agent={isAgent(author)} />;
  if (isChat(thread)) return face;
  return (
    <span className={`face${thread.resolved ? " is-resolved" : ""}`} style={relVars(thread.scope, releases)}>
      {face}
      <span className="face__n" aria-hidden="true">
        {thread.number}
      </span>
    </span>
  );
}

/** The agent's state in words, for queued threads and questions. */
export function agentLine(thread: Thread): string | null {
  const a = thread.agent;
  if (!a || thread.resolved) return null;
  const name = agentName(a.id);
  if (a.state === "queued") return `Waiting for ${name}`;
  // Someone stopped it: a run at work ends at its next turn.
  if (a.state === "working") return a.stopped ? `Stopping ${name}…` : `${name} is working…`;
  if (a.state === "question") return `${name} has a question`;
  // A reply may change nothing (a question answered, a doc read): its Changes say whether it did.
  if (a.state === "done") return a.stopped ? `${name} stopped` : `${name} replied`;
  return null;
}

/** How long a reply waits on the agent's reading before the line lets it go:
 *  the reading is one short call, so longer means it never answered. */
const READING_MS = 2 * 60_000;

/** The agent's state under the newest reply, so the latest word says
 *  whether the agent has it: what that reply queued ("Waiting for", at work),
 *  "is reading" while it decides whether a reply that names no agent asks
 *  for something, and "Seen by" when it found nothing to do. Nothing once
 *  the agent answers, since its reply is then the newest word. */
export function replyLine(thread: Thread, now = Date.now()): { id: string; state: string; text: string } | null {
  const a = thread.agent;
  if (!a || thread.resolved) return null;
  const last = [...thread.comments].reverse().find((c) => c.kind !== "system");
  if (!last || last === thread.comments[0] || last.kind || isAgent(last.author)) return null;
  const name = agentName(a.id);
  if (a.state === "queued" || a.state === "working") {
    // A request from before the reply is the agent's earlier work, not this.
    if (Date.parse(a.requestedAt) < Date.parse(last.at)) return null;
    return { id: last.id, state: a.state, text: agentLine(thread)! };
  }
  if (a.passed === last.id) return { id: last.id, state: "seen", text: `Seen by ${name}` };
  const session = store.get().session;
  const agents = session?.agents ?? [];
  // Only a reply the agent follows, from someone who may ask it.
  if (!followerOf(thread, last, agents)) return null;
  if (last.author === session?.user.handle && session.user.can?.agent === "none") return null;
  if (Date.parse(last.at) <= Date.parse(a.updatedAt) || now - Date.parse(last.at) > READING_MS) return null;
  return { id: last.id, state: "reading", text: `${name} is reading…` };
}

// While an agent works, its word changes (format.ts); no clock.
// It is for the eye; a screen reader hears the plain line once.
/** The agent's line, its word changing while it works. */
export function AgentLineText({ thread, text }: { thread: Thread; text: string }) {
  const working = thread.agent?.state === "working" && !thread.resolved;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!working) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [working]);
  if (!working || !thread.agent || thread.agent.stopped) return <>{text}</>;
  const since = Math.max(0, now - Date.parse(thread.agent.requestedAt));
  const word = workingWord(thread.number, Math.floor(since / WORD_MS));
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {agentName(thread.agent.id)} is {word}…
      </span>
    </>
  );
}

export function confirmDelete(thread: Thread): void {
  store.set({
    modal: {
      kind: "confirm",
      title: `Delete comment #${thread.number}?`,
      message: "The comment, its replies and its screenshot are removed for everyone. You can’t undo this.",
      confirm: "Delete",
      run: () => deleteThread(thread),
    },
  });
}

function CardView({ thread, orphan }: { thread: Thread; orphan: boolean }) {
  // Filled only while its pin is marked on the page: a message has no pin.
  const selected = useApp((s) => s.selected === thread.id) && !isChat(thread);
  const onCardClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, a, input, textarea, .edit, [role=menu], [role=dialog]")) return;
    // A message is pinned to nothing: its card opens its thread.
    if (isChat(thread)) openThread(thread.id);
    else goToThread(thread);
  };
  return (
    <article className={`card${selected ? " is-selected" : ""}${thread.resolved ? " is-done" : ""}`} onClick={onCardClick} aria-labelledby={`h-${thread.scope}-${thread.number}`}>
      <ThreadFace thread={thread} />
      <div className="card__main">
        <CardTop thread={thread} />
        <CardBody thread={thread} orphan={orphan} />
      </div>
    </article>
  );
}

/** The card's top row: name, time, ⋯ and the resolve button, always top
 *  right. A thread keeps it as its bar, beside Back and the number, so a
 *  comment reads the same in both places. */
export function CardTop({ thread }: { thread: Thread }) {
  const first = thread.comments[0]!;
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  // Metadata and Tags open in the menu's place, with a way back to it.
  const [sub, setSub] = useState<null | "meta" | "tags">(null);
  const pane = useRef<HTMLDivElement>(null);
  const panePos = usePlacement(sub !== null, more, pane, "bottom", "end", 4);
  const back = () => {
    setSub(null);
    setMenu(true);
  };
  useEscape(sub !== null, back);
  useOutside([more, pane], sub !== null, () => setSub(null));
  const [busy, setBusy] = useState(false);
  const resolved = !!thread.resolved;
  const session = useApp((s) => s.session);
  const canDelete = session && (session.user.handle === first.author || !!session.user.can?.manage);
  // Words are their author's to change; an admin may only delete them.
  const canEdit = !!session && session.user.handle === first.author && !first.kind && !isSending(thread.id);

  const pinned = !isChat(thread);
  const tagNames = thread.tags.map((t) => t.name);
  const shot = thread.screenshot;

  // The change shows at once; a second press waits for the first to land.
  const toggleResolved = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await setResolved(thread, !resolved);
    } catch (err) {
      flash(err instanceof Error ? err.message : "Couldn’t update the comment.", "problem");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card__top">
      <div className="card__who">
        <h3 className="card__name" id={`h-${thread.scope}-${thread.number}`}>
          <span className="sr-only">{isChat(thread) ? "Message" : "Comment"} #{thread.number} by </span>
          {thread.task ? thread.task.name : displayName(first.author)}
        </h3>
        {/* A task's run: named for the task, marked as one, sent as its owner. */}
        {thread.task && (
          <span className="tag mono" title={`Sent by the task as ${displayName(first.author)}`}>
            Task
          </span>
        )}
        <time className="card__time mono" dateTime={first.at} title={absoluteTime(first.at)}>
          {isSending(thread.id) ? "Sending…" : relativeTime(first.at)}
          {first.edited && <span className="card__edited" title={`Edited ${absoluteTime(first.edited)}`}> · Edited</span>}
        </time>
      </div>
      <div className="card__actions">
        <Tip text="More">
          {(tip) => (
            <button
              {...tip}
              ref={(el) => {
                more.current = el;
                tip.ref(el);
              }}
              type="button"
              className="icon-btn"
              aria-haspopup="menu"
              aria-expanded={menu || sub !== null}
              onClick={() => {
                if (sub !== null) setSub(null);
                else setMenu((m) => !m);
              }}
            >
              <More />
            </button>
          )}
        </Tip>
        <Tip text={resolved ? "Reopen" : "Resolve"}>
          {(tip) => (
            <button {...tip} type="button" className={`resolve${resolved ? " is-on" : ""}`} aria-pressed={resolved} onClick={() => void toggleResolved()}>
              <Check size={12} />
            </button>
          )}
        </Tip>
      </div>
      <Menu
        open={menu}
        onClose={() => setMenu(false)}
        anchor={more}
        label={`Comment #${thread.number}`}
        items={[
          // What a comment on the page carries; a message is pinned to nothing.
          ...(pinned ? [{ label: "Metadata", onSelect: () => setSub("meta") }] : []),
          { label: "Tags", ...(tagNames.length > 0 ? { detail: String(tagNames.length) } : {}), onSelect: () => setSub("tags") },
          ...(shot ? [{ label: "View screenshot", onSelect: () => store.set({ modal: { kind: "shot", index: 0, images: [{ src: getApi().fileUrl(thread.scope, shot), alt: `Screenshot of ${thread.page.title ?? thread.page.path} when comment #${thread.number} was left` }] } }) }] : []),
          ...(pinned ? [{ label: "Go to page", detail: clip(thread.page.path), onSelect: () => goToThread(thread) }] : []),
          { kind: "separator" as const },
          ...(canEdit ? [{ label: "Edit comment", onSelect: () => setEditing(thread, first.id) }] : []),
          { label: "Copy link", onSelect: () => void copyLink(thread) },
          ...(canStop(thread) ? [{ label: `Stop ${agentName(thread.agent!.id)}`, onSelect: () => void stop(thread) }] : []),
          { label: tabOf(thread) === "resolved" ? "Reopen" : "Resolve", onSelect: () => void toggleResolved() },
          ...(canDelete ? [{ kind: "separator" as const }, { label: "Delete…", destructive: true, onSelect: () => confirmDelete(thread) }] : []),
        ] satisfies MenuItem[]}
      />
      {sub !== null && (
        <Portal>
          <div ref={pane} className={`menu sub${panePos ? ` is-${panePos.side}` : ""}`} role="dialog" aria-label={`${sub === "tags" ? "Tags" : "Metadata"} of #${thread.number}`} style={{ left: panePos?.left ?? -9999, top: panePos?.top ?? -9999, visibility: panePos ? "visible" : "hidden" }}>
            <button type="button" className="menu__item sub__back" onClick={back}>
              <ChevronLeft size={12} />
              <span>{sub === "tags" ? "Tags" : "Metadata"}</span>
            </button>
            <div className="menu__sep" role="separator" />
            {sub === "tags" ? <TagEditor thread={thread} /> : <MetaList thread={thread} />}
          </div>
        </Portal>
      )}
    </div>
  );
}

/** Stop the thread's agent, saying so when it can't be. */
const stop = (thread: Thread): Promise<void> => stopAgent(thread).catch((e) => flash(e instanceof Error ? e.message : "Couldn’t stop it.", "problem"));

/** A menu's detail is a glance, not the whole value. */
const clip = (text: string, max = 22): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The first comment as the card shows it: the words it's on, the body, and
 *  one bottom row: the thread (the faces of who replied, two at
 *  most, then how many more; the count) and the agent's state after it.
 *  Inside its thread the row is the state alone. */
export function CardBody({ thread, orphan, inThread = false }: { thread: Thread; orphan: boolean; inThread?: boolean }) {
  const first = thread.comments[0]!;
  const replies = thread.comments.filter((c, i) => i > 0 && c.kind !== "system").length;
  // Who replied, the latest first: the thread's faces.
  const repliers = [...new Set(thread.comments.filter((c, i) => i > 0 && c.kind !== "system").map((c) => c.author).reverse())];
  const line = agentLine(thread);
  const editing = useApp((s) => s.editing === `${thread.id}/${first.id}`);
  return (
    <>
      {thread.anchor?.quote && <Quoted text={thread.anchor.quote.exact} className="card__quote" />}
      {editing ? (
        <EditBox
          initial={first.body}
          label={`Edit comment #${thread.number}`}
          onCancel={() => setEditing(null)}
          onSave={(text) => void editComment(thread, first.id, text).catch((e) => flash(e instanceof Error ? e.message : "Couldn’t save the edit.", "problem"))}
        />
      ) : (
        first.body && (
          <p className="card__body">
            <Body text={first.body} />
          </p>
        )
      )}
      {first.attachments?.length ? <Attachments scope={thread.scope} names={first.attachments} by={displayName(first.author)} /> : null}
      {(!inThread || line || orphan) && (
        <div className="card__bar">
          {!inThread && (
            <Tip text={repliers.length > 0 ? repliers.map(displayName).join(", ") : "Open thread"}>
              {(tip) => (
                <button {...tip} type="button" className={`btn btn--sm card__thread${repliers.length > 0 ? " has-faces" : ""}`} onClick={() => openThread(thread.id)} aria-label={`Open thread #${thread.number}${replies ? `, ${plural(replies, "reply", "replies")}` : ""}`}>
                  {repliers.length > 0 ? (
                    <span className="card__faces" aria-hidden="true">
                      {repliers.slice(0, 2).map((h) => (
                        <Face key={h} handle={h} name={displayName(h)} agent={isAgent(h)} small />
                      ))}
                      {repliers.length > 2 && <span className="here__more">+{repliers.length - 2}</span>}
                    </span>
                  ) : (
                    <ThreadIcon size={12} />
                  )}
                  <span>{replies > 0 ? plural(replies, "reply", "replies") : "Thread"}</span>
                </button>
              )}
            </Tip>
          )}
          {(line || orphan) && (
            <p className="card__status" role={inThread ? "status" : undefined}>
              {line && (
                <span className={`status status--${thread.agent?.stopped ? "stopped" : thread.agent?.state}`}>
                  <span className="status__dot" aria-hidden="true" />
                  <span className="status__text">
                    <AgentLineText thread={thread} text={line} />
                  </span>
                </span>
              )}
              {/* Its element is gone from this page, often because the comment asked for that. */}
              {orphan && (
                <span className="status status--orphan">
                  <span className="status__dot" aria-hidden="true" />
                  <span className="status__text">No longer on the page</span>
                </span>
              )}
            </p>
          )}
          {/* Inside its thread, where the request is read: the one way to call the agent off. In a list it is in the ⋯ menu. */}
          {inThread && canStop(thread) && (
            <button type="button" className="btn btn--mini card__stop" onClick={() => void stop(thread)} aria-label={`Stop ${agentName(thread.agent!.id)}`}>
              Stop
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** What a comment on the page carries: its page, element and where it was left from. */
function MetaList({ thread }: { thread: Thread }) {
  const a = thread.anchor;
  const m = thread.meta;
  const rows: [string, ReactNode][] = [
    ["Page", thread.page.title ? `${thread.page.title} (${thread.page.path})` : thread.page.path],
    ["Element", a ? describeAnchor(a) : "The whole page"],
  ];
  if (a?.classes?.length) rows.push(["Classes", a.classes.map((c) => `.${c}`).join(" ")]);
  if (a?.source) rows.push(["Source", `${a.source.file}${a.source.line ? `:${a.source.line}` : ""}`]);
  if (a?.field) rows.push(["Field", `${a.field.entry} › ${a.field.path}`]);
  if (m.browser) rows.push(["Browser", m.browser]);
  if (m.viewport) rows.push(["Viewport", `${m.viewport.width} × ${m.viewport.height}${m.viewport.dpr && m.viewport.dpr !== 1 ? ` @${m.viewport.dpr}x` : ""}`]);
  return (
    <dl className="meta__list sub__body">
      {rows.map(([k, v]) => (
        <div key={k} className="meta__row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A comment's tags: each with − to remove it, over a field that adds one
 *  on Return (any name; the site's tags are offered as you type). */
function TagEditor({ thread }: { thread: Thread }) {
  const session = useApp((s) => s.session);
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLInputElement>(null);
  // A pointer that can hover goes straight to the field; a tap only shows the list.
  useEffect(() => {
    if (!window.matchMedia("(hover: hover)").matches) return;
    const t = requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(t);
  }, []);
  const names = thread.tags.map((t) => t.name);
  const save = (next: string[]) => setTags(thread, next).catch((e) => flash(e instanceof Error ? e.message : "Couldn’t change the tags.", "problem"));
  const add = () => {
    const name = normalizeTag(draft);
    setDraft("");
    if (name && !names.includes(name)) save([...names, name]);
  };
  const offered = (session?.tags ?? []).filter((t) => !names.includes(t));
  const listId = `tags-${thread.scope}-${thread.number}`;
  return (
    <div className="tagpop sub__body">
      {thread.tags.length > 0 ? (
        <ul className="tagpop__list">
          {thread.tags.map((t) => (
            <li key={t.name} className="tagpop__row" title={t.by === "agent" ? "Tagged automatically" : `Tagged by ${displayName(t.by)}`}>
              <span className="nav__icon" aria-hidden="true">
                <Tag size={12} />
              </span>
              <span className="tagpop__name">{t.name}</span>
              <button type="button" className="icon-btn" aria-label={`Remove ${t.name}`} onClick={() => save(names.filter((n) => n !== t.name))}>
                <Minus size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tagpop__empty">No tags yet.</p>
      )}
      <input
        ref={field}
        className="input tagpop__field"
        type="text"
        placeholder="Add a tag"
        aria-label="Add a tag"
        list={listId}
        enterKeyHint="done"
        autoComplete="off"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          add();
        }}
      />
      <datalist id={listId}>
        {offered.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </div>
  );
}

/** The words a comment is about, as the reader saw them. */
export function Quoted({ text, className }: { text: string; className: string }) {
  return (
    <blockquote className={`quote ${className}`}>
      <span className="sr-only">On the words: </span>
      {text}
    </blockquote>
  );
}

/** Drawn again only when its thread or place changes: a poll keeps an unchanged thread the same object. */
export const Card = memo(CardView);
