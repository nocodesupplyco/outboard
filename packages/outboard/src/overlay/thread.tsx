// A thread, like a Slack thread inside the sidebar: Back ("Back to
// chat") beside the card's own top row, the first comment as its card
// shows it (details, tags, screenshot, page in the same places), every reply — an
// agent's in the agent's color with its attachments, a question marked, a
// system line quiet — the agent's state, and the reply composer.

import { useEffect, useMemo, useRef, useState } from "react";
import { isChat } from "../server/threads.js";
import type { Comment, CommentRef, Thread } from "../server/types.js";
import { backToList, deleteComment, displayName, editComment, flash, getApi, isAgent, isSending, markOpened, navigateTo, reply, setEditing, setSidebar } from "./actions.js";
import { describeAnchor, resolveAnchor } from "./anchor.js";
import { getBottomInset, page, pagePath, revealElement, samePage } from "./page.js";
import { isCompact } from "./layers.js";
import { Options } from "./suggest.js";
import { AgentLineText, Body, CardBody, CardTop, replyLine, ThreadFace } from "./card.js";
import { EditBox, WriteBox } from "./composer.js";
import { Attachments } from "./files.js";
import { absoluteTime, relativeTime } from "./format.js";
import { Face, TaskFace, taskOf } from "./face.js";
import { store, useApp } from "./store.js";
import { ChevronLeft, More, PickIcon } from "./ui/icons.js";
import { Menu, Tip } from "./ui/primitives.js";
import { activeInside } from "./layers.js";
import { ThreadChanges } from "./release.js";

function Avatar({ author }: { author: string }) {
  return <Face handle={author} name={displayName(author)} agent={isAgent(author)} />;
}

/** A question's options: open until someone replies, then the answer given (when it was one of them) checked. */
function Answers({ thread, comment }: { thread: Thread; comment: Comment }) {
  const options = comment.options ?? [];
  const at = thread.comments.findIndex((c) => c.id === comment.id);
  const answer = thread.comments.slice(at + 1).find((c) => c.kind !== "system");
  const chosen = answer && !answer.kind ? options.indexOf(answer.body.trim()) : -1;
  return <Options options={options} active={chosen} spent={!!answer} label="Answers" onPick={(i) => void reply(thread, options[i]!).catch((e) => flash(e instanceof Error ? e.message : "Couldn’t post the reply.", "problem"))} />;
}

type ReplyStatus = NonNullable<ReturnType<typeof replyLine>>;

/** What a reply points at on a page: a tap shows it there, going to its page first when it's another. */
function PointsAt({ to }: { to: CommentRef }) {
  const show = () => {
    if (!samePage(to.page.path, pagePath())) return navigateTo(to.page.path);
    const found = resolveAnchor(to.anchor, page().doc);
    if (!found) return flash("That isn’t on the page any more.", "problem");
    // On a phone the panel covers the page: put it away to show it.
    if (isCompact({ w: window.innerWidth, h: window.innerHeight })) setSidebar(false);
    revealElement(found.el, { bottomInset: getBottomInset() });
  };
  const label = describeAnchor(to.anchor);
  const where = to.page.title ?? to.page.path;
  return (
    <button type="button" className="msg__ref" title={`${label}, on ${where}`} onClick={show}>
      <PickIcon size={12} />
      <span className="msg__ref-text">{label}</span>
    </button>
  );
}

function CommentRow({ thread, comment, latest, status }: { thread: Thread; comment: Comment; latest: boolean; status: ReplyStatus | null }) {
  const session = useApp((s) => s.session);
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const editing = useApp((s) => s.editing === `${thread.id}/${comment.id}`);
  if (comment.kind === "system") {
    return (
      <li className="msg msg--system">
        <span>{comment.body}</span>
        <time dateTime={comment.at} title={absoluteTime(comment.at)}>
          {" · "}
          {relativeTime(comment.at)}
        </time>
      </li>
    );
  }
  const sending = isSending(comment.id);
  const mine = !!session && session.user.handle === comment.author && !comment.kind;
  const canDelete = !sending && session && (session.user.handle === comment.author || !!session.user.can?.manage);
  // Words are their author's to change; an admin may only delete them.
  const canEdit = !sending && mine;
  const files = comment.attachments ?? [];
  // An agent's result beside the state it was asked about: before and after,
  // shown in its reply's Changes.
  const paired = comment.kind === "agent" && !!thread.screenshot && files.length > 0;
  const task = taskOf(thread, comment);
  return (
    <li className={`msg${comment.kind === "question" ? " msg--question" : ""}${comment.kind === "agent" ? " msg--agent" : ""}`}>
      {task ? <TaskFace /> : <Avatar author={comment.author} />}
      <div className="msg__main">
        <div className="msg__head">
          {/* A task's post wears the task's name; it was sent as its owner, whose role bounds it. */}
          <span className="msg__name" {...(task ? { title: `Sent by the task as ${displayName(comment.author)}` } : {})}>
            {task ? task.name : displayName(comment.author)}
          </span>
          <time className="msg__time mono" dateTime={comment.at} title={absoluteTime(comment.at)}>
            {sending ? "Sending…" : relativeTime(comment.at)}
          </time>
          {comment.edited && <span className="msg__edited mono" title={`Edited ${absoluteTime(comment.edited)}`}>· Edited</span>}
          {/* What kind of reply this is sits at the row's end, so a name and its time read the same on every reply. */}
          {task && <span className="tag mono msg__label">Task</span>}
          {comment.kind === "question" && <span className="tag mono tag--warn msg__label">Question</span>}
          {canDelete && (
            <>
              <Tip text="More">
                {(tip) => (
                  <button
                    {...tip}
                    ref={(el) => {
                      more.current = el;
                      tip.ref(el);
                    }}
                    type="button"
                    className="icon-btn msg__more"
                    aria-haspopup="menu"
                    aria-expanded={menu}
                    onClick={() => setMenu((m) => !m)}
                  >
                    <More />
                  </button>
                )}
              </Tip>
              <Menu
                open={menu}
                onClose={() => setMenu(false)}
                anchor={more}
                label="Reply"
                items={[
                  ...(canEdit ? [{ label: "Edit reply", onSelect: () => setEditing(thread, comment.id) }, { kind: "separator" as const }] : []),
                  {
                    label: "Delete reply…",
                    destructive: true,
                    onSelect: () =>
                      store.set({ modal: { kind: "confirm", title: "Delete this reply?", message: "It’s removed for everyone. You can’t undo this.", confirm: "Delete", run: () => deleteComment(thread, comment.id) } }),
                  },
                ]}
              />
            </>
          )}
        </div>
        {editing ? (
          <EditBox
            initial={comment.body}
            label={`Edit your reply on #${thread.number}`}
            onCancel={() => setEditing(null)}
            onSave={(text) => void editComment(thread, comment.id, text).catch((e) => flash(e instanceof Error ? e.message : "Couldn’t save the edit.", "problem"))}
          />
        ) : (
          comment.body && (
            <p className="msg__body">
              <Body text={comment.body} />
            </p>
          )
        )}
        {/* A question's answers to choose from: the pick is posted as the person's own reply, and stays marked as the one chosen. */}
        {comment.options && comment.options.length > 0 && <Answers thread={thread} comment={comment} />}
        {comment.ref && <PointsAt to={comment.ref} />}
        {/* Paired, the first is the After the change shows below; the rest are the reply's files. */}
        <Attachments scope={thread.scope} names={paired ? files.slice(1) : files} by={displayName(comment.author)} />
        {status && (
          <p className="msg__status" role="status">
            <span className={`status status--${thread.agent?.stopped ? "stopped" : status.state}`}>
              <span className="status__dot" aria-hidden="true" />
              <span className="status__text">
                <AgentLineText thread={thread} text={status.text} />
              </span>
            </span>
          </p>
        )}
        {latest && (
          <ThreadChanges
            scope={thread.scope}
            number={thread.number}
            files={thread.scope !== "main"}
            shots={paired ? { before: thread.screenshot!, after: files[0]!, title: thread.page.title ?? thread.page.path, agent: displayName(comment.author) } : null}
            key={thread.comments.length}
          />
        )}
      </div>
    </li>
  );
}

export function ThreadView({ thread }: { thread: Thread }) {
  const list = useRef<HTMLDivElement>(null);
  const backBtn = useRef<HTMLButtonElement>(null);
  const resolved = !!thread.resolved;
  const count = thread.comments.length;
  // The agent's newest reply carries the request's changes.
  const lastAgent = thread.agent ? [...thread.comments].reverse().find((c) => c.kind === "agent")?.id : undefined;
  const session = useApp((s) => s.session);
  const fromAlert = useApp((s) => s.view.kind === "thread" && !!s.view.from);

  // Focus moves only when the person acted inside the overlay (focus-and-selection.md):
  // a deep link or a pin on the page opens the thread without taking focus from the page.
  useEffect(() => {
    if (activeInside()) backBtn.current?.focus({ preventScroll: true });
  }, [thread.id]);

  // Open is read: the pin turns from the release's colour to ink, and again as replies land.
  const latest = thread.comments.at(-1)?.at;
  useEffect(() => markOpened(thread), [thread.id, latest]);

  // New replies scroll into view.
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, thread.id]);

  // An agent's old "started" line (from before status rows) stays in the file, unshown: its status row says that.
  const replies = useMemo(() => thread.comments.slice(1).filter((c) => !(c.kind === "system" && isAgent(c.author))), [thread.comments]);
  // The agent's state under the newest reply; its reading lets go on its own.
  const [now, setNow] = useState(() => Date.now());
  const under = replyLine(thread, now);
  useEffect(() => {
    if (under?.state !== "reading") return;
    const t = window.setTimeout(() => setNow(Date.now()), 15_000);
    return () => clearTimeout(t);
  }, [under?.state, now]);
  const orphan = useApp((s) => s.orphans.includes(thread.id));
  // The bar's hairline shows only once the thread scrolls under it.
  const [scrolled, setScrolled] = useState(false);

  return (
    <section className="thread" aria-label={`${isChat(thread) ? "Message" : "Comment"} #${thread.number}`}>
      <div className={`thread__bar${scrolled ? " is-scrolled" : ""}`}>
        <Tip text={fromAlert ? "Back to Inbox" : "Back to Chat"} prefer="bottom">
          {(tip) => (
            <button
              {...tip}
              ref={(el) => {
                backBtn.current = el as HTMLButtonElement;
                tip.ref(el);
              }}
              type="button"
              className="icon-btn"
              onClick={backToList}
            >
              <ChevronLeft />
            </button>
          )}
        </Tip>
        <ThreadFace thread={thread} />
        <CardTop thread={thread} />
      </div>
      <div className="thread__scroll" ref={list} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
        <article className="card card--thread" aria-labelledby={`h-${thread.scope}-${thread.number}`}>
          <div className="card__main">
            <CardBody thread={thread} orphan={orphan} inThread />
          </div>
        </article>
        {replies.length > 0 && (
          <ol className="msgs" aria-label="Replies">
            {replies.map((c) => (
              <CommentRow key={c.id} thread={thread} comment={c} latest={c.id === lastAgent} status={under?.id === c.id ? under : null} />
            ))}
          </ol>
        )}
        {resolved && thread.resolved && (
          <p className="agent-line">
            Resolved by {displayName(thread.resolved.by)} · {relativeTime(thread.resolved.at)}
          </p>
        )}
      </div>
      <WriteBox box={thread.id} send={(text, files, picked) => reply(thread, text, files, picked)} placeholder={resolved ? "Reply to reopen" : "Reply. Type @ to mention someone."} label={`Reply to #${thread.number}`} failed="Couldn’t post the reply." />
    </section>
  );
}
