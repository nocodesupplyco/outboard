// The release view (contracts §7), in the sidebar like
// everything else, at the dock's own width (only the page editor widens it). It
// answers what a reviewer needs to publish without reading code: what
// changed, in words ("Hero section · Subtitle: ‘…’ → ‘…’"), grouped into
// content and code, each with a way to preview it on its page; who changed
// it and for which comment; what is still open; whether the content check
// passes. Publish merges the release into the live site — content and code
// together, one branch.

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { CheckProblem, CodeChange, ContentChange, CorpusCheck, DiffItem, ReleaseChanges } from "../server/types.js";
import { announce, awaitBuild, draftMessage, flash, getApi, openThread, previewChange, previewElsewhere, refreshSession, releaseState } from "./actions.js";
import { publishRelease } from "./publishing.js";
import { ApiError } from "./api.js";
import { useEscape, useScrollEdges } from "./layers.js";
import { keepSummary, loadReport, peekSummary, useReleaseReport } from "./release-report.js";
import { GENERAL_NAME, releaseHue, wordDiff } from "./format.js";
import { pagePath, samePage } from "./page.js";
import { store, useApp } from "./store.js";
import { byCollection, fileSize, FOLD_AT, groupChanges, summarize, tileWord, titled, type ChangeGroup, type GroupKey } from "./release-groups.js";
import { Alert, ChatCheck, ChatIcon, Check, ChevronDown, ChevronLeft, ChevronRight, CodeIcon, Eye, FolderIcon, GithubLogo, ImageIcon, LayoutIcon, More, PageIcon, PaletteIcon, QuoteIcon, Refresh, Robot, StackIcon, Trash } from "./ui/icons.js";
import { Loading, Menu, Tip, type MenuItem } from "./ui/primitives.js";

export type ReleaseReport = ReleaseChanges & { conversation: { total: number; open: number }; check: CorpusCheck | null; live?: { files: number } };

export function openRelease(slug: string): void {
  store.set({ view: { kind: "release", slug }, sidebarOpen: true, palette: null });
}

// ---------------------------------------------------------------- words

const Del = ({ children, label = "Removed: " }: { children: string; label?: string }) => (
  <del>
    <span className="sr-only">{label}</span>
    {children}
  </del>
);
const Ins = ({ children, label = "Added: " }: { children: string; label?: string }) => (
  <ins>
    <span className="sr-only">{label}</span>
    {children}
  </ins>
);

/** `fresh`: the whole entry is new, so its words read as words, not as insertions. */
export function Words({ item, fresh = false }: { item: DiffItem; fresh?: boolean }) {
  if (item.change === "added" && fresh) return item.after ? <p className="chg__text">{item.after}</p> : null;
  if (item.change === "added") return item.after ? <p className="chg__text"><Ins>{item.after}</Ins></p> : null;
  if (item.change === "removed") return item.before ? <p className="chg__text"><Del>{item.before}</Del></p> : null;
  const segs = wordDiff(item.before ?? "", item.after ?? "");
  // Mostly rewritten (fewer than 60% of the words kept): old and new as two lines, not confetti.
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  const kept = segs.filter((s) => s.op === "same").reduce((n, s) => n + words(s.text), 0);
  if (kept < Math.max(words(item.before ?? ""), words(item.after ?? "")) * 0.6) {
    return (
      <div className="chg__pair">
        <p className="chg__text">
          <Del label="Before: ">{item.before ?? ""}</Del>
        </p>
        <p className="chg__text">
          <Ins label="After: ">{item.after ?? ""}</Ins>
        </p>
      </div>
    );
  }
  return (
    <p className="chg__text">
      {segs.map((s, k) => {
        // A replaced word: a real space between the old and the new.
        const gap = k > 0 && s.op !== "same" && segs[k - 1]!.op !== "same" ? " " : "";
        return s.op === "same" ? <span key={k}>{s.text}</span> : s.op === "del" ? <span key={k}>{gap}<Del>{s.text}</Del></span> : <span key={k}>{gap}<Ins>{s.text}</Ins></span>;
      })}
    </p>
  );
}

const VERB: Record<DiffItem["change"], string> = { added: "Added", removed: "Removed", changed: "Changed" };

/** The comments that asked for a change, as links; inside a thread, its own number links nowhere new, so it's left out. */
function threadRefs(scope: string, all: number[], self?: number): ReactNode {
  const numbers = all.filter((n) => n !== self);
  if (numbers.length === 0) return null;
  return (
    <span className="chg__refs">
      {numbers.map((n) => (
        <button key={n} type="button" className="chg__ref" onClick={() => openThread(`${scope}/${n}`)} aria-label={`Open comment #${n}`}>
          #{n}
        </button>
      ))}
    </span>
  );
}

/** What a reviewer can do with one change: move it to another release
 *  or discard it. Either applies at once, the commits after. */
export interface ChangeActions {
  targets: { slug: string; name: string; dot: string }[];
  move: (files: string[], to: string) => void;
  discard: (files: string[]) => void;
  /** One change inside an entry: the rest of the entry stays. */
  discardPart?: (file: string, part: string) => void;
}

/** Discarding alone needs no menu: a trash button, and a confirmation before the change goes. */
function confirmDiscard(files: string[], title: string, actions: ChangeActions, several = false): void {
  store.set({
    modal: {
      kind: "confirm",
      title: `Discard “${title}”?`,
      message: several ? "Every change here leaves the release, and the page goes back to what the live site shows." : "This change leaves the release, and the page goes back to what the live site shows.",
      confirm: "Discard",
      run: () => actions.discard(files),
    },
  });
}

/** A page's changes, each its own row when they can go one at a time:
 *  the items grouped by the part of the entry they sit in, in the order
 *  they read. One group is the entry's single change. */
export function changeGroups(c: ContentChange): { part: string | null; items: DiffItem[] }[] {
  const groups = new Map<string, { part: string | null; items: DiffItem[] }>();
  for (const item of c.items) {
    const key = c.status === "modified" && item.part ? item.part : "";
    const g = groups.get(key) ?? { part: key || null, items: [] };
    g.items.push(item);
    groups.set(key, g);
  }
  const all = [...groups.values()];
  return all.some((g) => g.part !== null) && all.length > 1 ? all : [{ part: null, items: c.items }];
}

/** Discard one change of several on a page, after a confirmation. */
function PartDiscard({ file, part, title, actions }: { file: string; part: string; title: string; actions: ChangeActions }) {
  if (!actions.discardPart) return null;
  const run = () =>
    store.set({
      modal: {
        kind: "confirm",
        title: "Discard this change?",
        message: `It leaves the release, and this part of “${title}” goes back to what the live site shows. The page’s other changes stay.`,
        confirm: "Discard",
        run: () => actions.discardPart!(file, part),
      },
    });
  return (
    <Tip text="Discard change" prefer="bottom">
      {(tip) => (
        <button {...tip} type="button" className="icon-btn chg__discard chg__partx" aria-label={`Discard this change to ${title}`} onClick={run}>
          <Trash />
        </button>
      )}
    </Tip>
  );
}

function ChangeMenu({ files, title, actions, several = false }: { files: string[]; title: string; actions?: ChangeActions; several?: boolean }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement | null>(null);
  if (!actions) return null;
  const discardLabel = several ? "Discard all changes here" : "Discard change";
  if (actions.targets.length === 0)
    return (
      <Tip text={discardLabel} prefer="bottom">
        {(tip) => (
          <button {...tip} type="button" className="icon-btn chg__menu chg__discard" aria-label={several ? `Discard all changes to ${title}` : `Discard ${title}`} onClick={() => confirmDiscard(files, title, actions, several)}>
            <Trash />
          </button>
        )}
      </Tip>
    );
  const items: MenuItem[] = [
    ...(actions.targets.length > 0
      ? [{ kind: "label" as const, label: "Move to" }, ...actions.targets.map((t): MenuItem => ({ label: t.name, dot: t.dot, onSelect: () => actions.move(files, t.slug) })), { kind: "separator" as const }]
      : []),
    { label: discardLabel, destructive: true, onSelect: () => actions.discard(files) },
  ];
  return (
    <>
      <Tip text="More" prefer="bottom">
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el;
              tip.ref(el);
            }}
            type="button"
            className="icon-btn chg__menu"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <More />
          </button>
        )}
      </Tip>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} label={title} items={items} />
    </>
  );
}

/** The page with the dock closed, at the comment that asked for the change if there is one. */
function Preview({ scope, path, threads }: { scope: string; path?: string; threads: number[] }) {
  const hosted = useApp((s) => !!s.session?.hosted);
  // The comment to land on: one pinned on this page, else the first that asked (the page checks it on arrival).
  const pinned = useApp((s) => threads.map((n) => `${scope}/${n}`).find((id) => {
    const t = s.threads.find((x) => x.id === id);
    return !!t?.anchor && !!path && samePage(t.page.path, path);
  }));
  // This page already shows the release, unless it's a hosted site and the release's preview is elsewhere.
  if (!path || (samePage(path, pagePath()) && !(hosted && previewElsewhere()))) return null;
  const thread = pinned ?? (threads[0] ? `${scope}/${threads[0]}` : undefined);
  return (
    <Tip text="Preview" prefer="bottom">
      {(tip) => (
        <button {...tip} type="button" className="icon-btn chg__go" aria-label={`Preview ${path}`} onClick={() => previewChange(scope, path, thread)}>
          <Eye />
        </button>
      )}
    </Tip>
  );
}

const STATUS = { added: "Added", modified: "Edited", deleted: "Removed" } as const;

/** A static page's words and its markup are one change: the page
 *  lists once, under Content, with its file's line counts beside it. */
function joinPages(content: ContentChange[], code: CodeChange[]): { code: CodeChange[]; files: Map<string, CodeChange> } {
  const pages = new Set(content.map((c) => c.file));
  return { code: code.filter((c) => !pages.has(c.file)), files: new Map(code.filter((c) => pages.has(c.file)).map((c) => [c.file, c])) };
}

const Lines = ({ c }: { c: CodeChange }) => (
  <>
    <span className="chg__plus">+{c.added}</span> <span className="chg__minus">−{c.removed}</span>
  </>
);
/** New and removed say so beside the name, as the Pages panel's rows do; an edit is the usual case and says nothing. */
const STATUS_TAG = ({ status }: { status: keyof typeof STATUS }) =>
  status === "modified" ? null : <span className={`tag mono nav__tag nav__tag--${status === "added" ? "added" : "deleted"}`}>{status === "added" ? "New" : "Removed"}</span>;

/** The meta line, mono as the gallery has it: where the change is, then the comments that asked for it. */
function Meta({ parts, refs }: { parts: ReactNode[]; refs: ReactNode }) {
  const shown = parts.filter(Boolean);
  return (
    <span className="chg__meta">
      {shown.map((p, k) => (
        <Fragment key={k}>
          {k > 0 && " · "}
          {p}
        </Fragment>
      ))}
      {refs && shown.length > 0 && " · "}
      {refs}
    </span>
  );
}

/** One thing that changed: where, then the words. */
function Item({ item, status }: { item: DiffItem; status: ContentChange["status"] }) {
  return (
    <li className={`chg__item chg__item--${item.change}`}>
      <span className="chg__label">
        {item.label}
        {/* A new or removed entry says so once, in its header; its words don't repeat it. */}
        {item.change !== "changed" && status === "modified" && (
          <>
            {" · "}
            <span className="chg__verb">{VERB[item.change]}</span>
          </>
        )}
      </span>
      <Words item={item} fresh={status === "added"} />
    </li>
  );
}

export function ContentList({ scope, items, self, files, actions }: { scope: string; items: ContentChange[]; self?: number; files?: Map<string, CodeChange>; actions?: ChangeActions }) {
  return (
    <ul className="chg">
      {items.map((c) => {
        const markup = files?.get(c.file);
        const groups = changeGroups(c);
        return (
          <li key={c.file} className="chg__entry">
            <div className="chg__head">
              <span className="chg__icon" aria-hidden="true">
                {c.kind === "claims" ? <QuoteIcon /> : c.kind === "page" ? <PageIcon /> : <StackIcon />}
              </span>
              <div className="chg__name">
                <span className="chg__line">
                  <span className="chg__title" title={c.by.length > 0 ? `${STATUS[c.status]} by ${c.by.join(", ")}` : undefined}>
                    {c.title}
                  </span>
                  <STATUS_TAG status={c.status} />
                </span>
                <Meta parts={[c.path && <span className="is-path">{c.path}</span>, markup && <Lines c={markup} />]} refs={threadRefs(scope, c.threads, self)} />
              </div>
              <Preview scope={scope} path={c.path} threads={c.threads} />
              <ChangeMenu files={[c.file]} title={c.title} actions={actions} several={groups.length > 1} />
            </div>
            {groups.length > 1 ? (
              <ul className="chg__parts">
                {groups.slice(0, 40).map((g, k) => (
                  <li key={g.part ?? k} className="chg__part">
                    <ul className="chg__items">
                      {g.items.map((item, j) => (
                        <Item key={j} item={item} status={c.status} />
                      ))}
                    </ul>
                    {g.part !== null && actions && <PartDiscard file={c.file} part={g.part} title={c.title} actions={actions} />}
                  </li>
                ))}
                {groups.length > 40 && <li className="chg__more">and {groups.length - 40} more changes</li>}
              </ul>
            ) : (
              c.items.length > 0 && (
                <ul className="chg__items">
                  {c.items.slice(0, 40).map((item, k) => (
                    <Item key={k} item={item} status={c.status} />
                  ))}
                  {c.items.length > 40 && <li className="chg__more">and {c.items.length - 40} more changes</li>}
                </ul>
              )
            )}
          </li>
        );
      })}
    </ul>
  );
}

const CODE_ICON = { page: PageIcon, content: StackIcon, media: ImageIcon, style: PaletteIcon, component: LayoutIcon, code: CodeIcon } as const;

/** A picture as the site serves it, small; a blank tile where it can't be shown from here. */
function Thumb({ c }: { c: CodeChange }) {
  const [ok, setOk] = useState(!!c.url && c.status !== "deleted");
  return <span className="chg__thumb">{ok && <img src={c.url} alt="" loading="lazy" decoding="async" onError={() => setOk(false)} />}</span>;
}

/** One change that isn't corpus content: its name, and what it is in a word. The file,
 *  its line counts and the commits that touched it are a tap away, on the name. */
function CodeRow({ scope, c, self, actions }: { scope: string; c: CodeChange; self?: number; actions?: ChangeActions }) {
  const [open, setOpen] = useState(false);
  const Glyph = CODE_ICON[c.group] ?? CodeIcon;
  const subjects = [...new Set(c.subjects)].slice(-4);
  return (
    <li className="chg__entry">
      <div className="chg__head">
        <span className="chg__icon" aria-hidden="true">
          {c.group === "media" ? <Thumb c={c} /> : <Glyph />}
        </span>
        <div className="chg__name">
          <button type="button" className="chg__line chg__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <span className="chg__title">{c.label}</span>
            <STATUS_TAG status={c.status} />
            <ChevronDown size={12} className="chg__chev" aria-hidden="true" />
          </button>
          <Meta
            parts={[c.path ? <span className="is-path">{c.path}</span> : c.group === "media" && c.bytes ? fileSize(c.bytes) : c.note && <span className="chg__note">{c.note}</span>]}
            refs={threadRefs(scope, c.threads, self)}
          />
        </div>
        <Preview scope={scope} path={c.path} threads={c.threads} />
        <ChangeMenu files={[c.file]} title={c.label} actions={actions} />
      </div>
      {open && (
        <div className="chg__detail">
          <span className="chg__meta chg__where">
            {c.file}
            {c.group !== "media" && c.status !== "deleted" && (
              <>
                {" · "}
                <Lines c={c} />
              </>
            )}
          </span>
          {subjects.length > 0 && (
            <ul className="chg__subjects">
              {subjects.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

export function CodeList({ scope, items, self, actions }: { scope: string; items: CodeChange[]; self?: number; actions?: ChangeActions }) {
  return (
    <ul className="chg">
      {items.map((c) => (
        <CodeRow key={c.file} scope={scope} c={c} self={self} actions={actions} />
      ))}
    </ul>
  );
}

/** Many of one thing as one row (a collection's entries, a release's pictures), the rows themselves inside it. */
function Fold({ scope, title, noun, items, pictures = false, actions }: { scope: string; title: string; noun: [one: string, many: string]; items: CodeChange[]; pictures?: boolean; actions?: ChangeActions }) {
  const [open, setOpen] = useState(false);
  const fresh = items.every((c) => c.status === "added");
  const bytes = items.reduce((n, c) => n + (c.bytes ?? 0), 0);
  const shown = items.slice(0, 5);
  return (
    <ul className="chg">
      <li className="chg__entry">
        <div className="chg__head">
          <span className="chg__icon" aria-hidden="true">
            {pictures ? <ImageIcon /> : <FolderIcon />}
          </span>
          <div className="chg__name">
            <button type="button" className="chg__line chg__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <span className="chg__title">{title}</span>
              {fresh && <STATUS_TAG status="added" />}
              <ChevronDown size={12} className="chg__chev" aria-hidden="true" />
            </button>
            <span className="chg__meta">
              {pictures ? (
                fileSize(bytes)
              ) : (
                <span className="chg__note">
                  {items.length} {items.length === 1 ? noun[0] : noun[1]}
                </span>
              )}
            </span>
          </div>
          <ChangeMenu files={items.map((c) => c.file)} title={title} actions={actions} several />
        </div>
        {pictures && !open && (
          <button type="button" className="chg__strip" onClick={() => setOpen(true)} aria-label={`Show all ${items.length} files`}>
            {shown.map((c) => (
              <Thumb key={c.file} c={c} />
            ))}
            {items.length > shown.length && <span className="chg__thumb chg__thumb--more mono">+{items.length - shown.length}</span>}
          </button>
        )}
        {open && (
          <div className="chg__fold">
            <CodeList scope={scope} items={items} actions={actions} />
          </div>
        )}
      </li>
    </ul>
  );
}

/** One group of the review: its name and count on a row that opens and closes it. */
function Group({ scope, group, files, actions, open, onToggle }: { scope: string; group: ChangeGroup; files: Map<string, CodeChange>; actions?: ChangeActions; open: boolean; onToggle: () => void }) {
  const count = countChanges(group.content, group.code);
  const id = `rel-g-${group.key}`;
  return (
    <section className="rel__kind" aria-labelledby={id}>
      <h4 className="rel__kindh">
        <button type="button" id={id} className="rel__kindb" aria-expanded={open} onClick={onToggle}>
          <ChevronRight size={12} className="chg__chev" aria-hidden="true" />
          {group.label} <span className="nav__count">{count}</span>
        </button>
      </h4>
      {open && (
        <>
          {group.content.length > 0 && <ContentList scope={scope} items={group.content} files={files} actions={actions} />}
          {group.key === "media" && group.code.length >= FOLD_AT ? (
            <Fold scope={scope} title={`${group.code.length} files`} noun={["file", "files"]} items={group.code} pictures actions={actions} />
          ) : group.key === "content" ? (
            byCollection(group.code).map(([collection, items]) =>
              collection && items.length >= FOLD_AT ? <Fold key={collection} scope={scope} title={titled(collection)} noun={["entry", "entries"]} items={items} actions={actions} /> : <CodeList key={collection} scope={scope} items={items} actions={actions} />,
            )
          ) : (
            group.code.length > 0 && <CodeList scope={scope} items={group.code} actions={actions} />
          )}
        </>
      )}
    </section>
  );
}

/** The agent's few sentences on the release: written when asked, shown until the changes move. */
function Summary({ slug }: { slug: string }) {
  const agent = useApp((s) => (s.session?.summaries ? (s.session.agents[0]?.name ?? "Agent") : null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = peekSummary(slug);
  if (!agent) return null;
  if (text)
    return (
      <li className="rel__said-by">
        <span className="rel__by">
          <Robot size={12} aria-hidden="true" />
          {agent}’s summary
        </span>
        {text}
      </li>
    );
  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      const { summary } = await getApi().releaseSummary(slug);
      keepSummary(slug, summary);
      announce(`${agent}’s summary: ${summary}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t write a summary just now. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <li>
      <span className="rel__said">
        <Robot size={14} className="rel__bot" />
        {agent} summary
      </span>
      <button type="button" className="btn btn--mini rel__bring" disabled={busy} aria-busy={busy} aria-label={`Write ${agent}’s summary`} onClick={() => void ask()}>
        {busy ? "Writing…" : "Write"}
      </button>
      {error && <span role="alert">{error}</span>}
    </li>
  );
}

/** The release at a glance: a tile for each kind of change with its count, in the release's own
 *  tint. A tile opens its group and goes to it. One kind alone is a sentence: a small change gets no dashboard. */
const TILE_ICON = { pages: PageIcon, content: StackIcon, media: ImageIcon, styles: PaletteIcon, components: LayoutIcon, code: CodeIcon } as const;

/** The release in a row of tiles: resolved comments first, then each kind with its count and what happened to it.
 *  A tile goes to its group; the row scrolls sideways when there are more than fit. */
function Tiles({ groups, resolved, onGo, onComments }: { groups: ChangeGroup[]; resolved: number; onGo: (key: GroupKey, from: HTMLElement) => void; onComments: () => void }) {
  const seen = groups.filter((g) => g.key !== "code");
  const sum = summarize(groups);
  if (seen.length === 0 && resolved === 0)
    return sum ? (
      <p className="rel__line">
        <b>{titled(sum.text)}</b>
      </p>
    ) : null;
  return (
    <ul className="rel__tiles" aria-label="What this release changes">
      {resolved > 0 && (
        <li>
          <button type="button" className="rel__tile" onClick={onComments} aria-label={`${resolved} comment${resolved === 1 ? "" : "s"} resolved. Show comments.`}>
            <ChatCheck size={14} className="rel__tile-icon" />
            <b>{resolved}</b>
            <span>{resolved === 1 ? "Comment" : "Comments"}</span>
            <span className="mono rel__tile-word">Resolved</span>
          </button>
        </li>
      )}
      {seen.map((g) => {
        const Icon = TILE_ICON[g.key];
        const n = countChanges(g.content, g.code);
        const word = tileWord(g);
        return (
          <li key={g.key}>
            <button type="button" className="rel__tile" onClick={(e) => onGo(g.key, e.currentTarget)} aria-label={`${g.label}: ${n} ${word.toLowerCase()}. Show them.`}>
              <Icon size={14} className="rel__tile-icon" />
              <b>{n}</b>
              <span>{g.label}</span>
              <span className="mono rel__tile-word">{word}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------- the view

/** A check's findings, as many as fit a glance. */
function Problems({ items }: { items: CheckProblem[] }) {
  return (
    <ul className="rel__problems">
      {items.slice(0, 8).map((p, k) => (
        <li key={k}>
          <span className="chg__file">{p.file}</span> {p.message}
        </li>
      ))}
    </ul>
  );
}

/** The message "Resolve with" drafts: the agent mentioned, the finding in words, every instance with its file, and a way to decide together. */
export function resolveMessage(agent: string, what: string, problems: CheckProblem[]): string {
  const lines = problems.map((p) => `- ${p.file}${p.path ? ` (${p.path})` : ""}: ${p.message}`);
  return [`@${agent} The release review says ${what}. Please fix ${problems.length === 1 ? "it" : "these"} on this release:`, "", ...lines, "", "If it isn’t clear which side is right, ask me here before changing anything."].join("\n");
}

export function ReleaseView({ slug }: { slug: string }) {
  const session = useApp((s) => s.session);
  // Opens on the report last read, checked behind it.
  const { report, error: readError, reload: load } = useReleaseReport(slug);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? readError;
  const release = session?.releases.find((r) => r.slug === slug) ?? null;
  const canPublish = !!session?.user.can?.publish;
  const canEdit = !!session?.user.can?.edit;
  const [bringing, setBringing] = useState(false);
  const [checking, setChecking] = useState(false);
  // Discarded changes leave the list at once; the commit follows in the background.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const [opened, setOpened] = useState<Partial<Record<GroupKey, boolean>>>({});

  useEffect(() => {
    setGone(new Set());
    setConfirmAll(false);
    setError(null);
  }, [slug]);

  // The live site moved on since the release started: merge it in.
  const bringLive = async () => {
    setBringing(true);
    setError(null);
    try {
      const res = await getApi().bringLive(slug);
      await load();
      flash(`Brought the live site’s changes into “${res.release.name}”`);
      announce(`The live site’s changes are in ${res.release.name}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t bring in the live site’s changes.");
    } finally {
      setBringing(false);
    }
  };

  // The same check the view makes on its own, asked for now: newer
  // live changes show their Bring in row; none, and a notice says so.
  const checkLive = async () => {
    if (checking) return;
    setChecking(true);
    setError(null);
    try {
      const r = await loadReport(slug);
      const n = r.live?.files ?? 0;
      if (n > 0) announce(`The live site has ${n} newer change${n === 1 ? "" : "s"} this release doesn’t have yet.`);
      else {
        flash("Up to date with the live site");
        announce(`${r.release.name} is up to date with the live site.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t check for the live site’s changes.");
    } finally {
      setChecking(false);
    }
  };

  /** A change leaves the list at once; the commit follows, and a failure puts it back with the reason. */
  const drop = async (files: string[] | null, to?: { slug: string; name: string }) => {
    if (!report) return;
    const dropping = files ?? [...report.content.map((c) => c.file), ...report.code.map((c) => c.file)];
    setConfirmAll(false);
    setError(null);
    setGone((g) => new Set([...g, ...dropping]));
    try {
      if (to) {
        await getApi().move(slug, dropping, to.slug);
        flash(`Moved to “${to.name}”`);
        announce(`The change is in ${to.name} now.`);
      } else {
        await getApi().discard(slug, files ?? undefined);
        announce(files === null ? "Every change is discarded." : "The change is discarded.");
      }
      awaitBuild();
      void refreshSession().catch(() => undefined);
      await load();
    } catch (e) {
      setGone((g) => new Set([...g].filter((f) => !dropping.includes(f))));
      setError(e instanceof Error ? e.message : to ? "Couldn’t move the change." : "Couldn’t discard the change.");
    }
  };

  /** One change on a page leaves at once; the commit follows, and a failure puts it back with the reason. */
  const dropPart = async (file: string, part: string) => {
    const key = partKey(file, part);
    setError(null);
    setGone((g) => new Set([...g, key]));
    try {
      await getApi().discard(slug, [file], part);
      announce("The change is discarded.");
      awaitBuild();
      void refreshSession().catch(() => undefined);
      await load();
    } catch (e) {
      setGone((g) => new Set([...g].filter((f) => f !== key)));
      setError(e instanceof Error ? e.message : "Couldn’t discard the change.");
    }
  };

  const back = () => store.set({ view: { kind: "list" } });
  useEscape(true, back);

  const name = report?.release.name ?? release?.name ?? slug;
  // Pages, entries and files: a static page's words and its markup are one change.
  // A change discarded on its own leaves its page's list at once too.
  const shown = report
    ? {
        content: report.content
          .filter((c) => !gone.has(c.file))
          .map((c) => ({ ...c, items: c.items.filter((i) => !i.part || !gone.has(partKey(c.file, i.part))) }))
          .filter((c) => c.items.length > 0 || report.content.find((o) => o.file === c.file)!.items.length === 0),
        code: report.code.filter((c) => !gone.has(c.file)),
      }
    : null;
  const pages = shown ? joinPages(shown.content, shown.code) : null;
  const count = shown && pages ? countChanges(shown.content, pages.code) : 0;
  // By what they are to a reader; code starts closed beside the rest. A tile opens its group and goes to it.
  const groups = shown && pages ? groupChanges(shown.content, pages.code) : [];
  const isOpen = (key: GroupKey) => opened[key] ?? (key !== "code" || groups.length === 1);
  const go = (key: GroupKey, from: HTMLElement) => {
    setOpened((o) => ({ ...o, [key]: true }));
    const root = from.getRootNode() as ShadowRoot | Document;
    requestAnimationFrame(() => root.getElementById(`rel-g-${key}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };
  const blocked = !!report?.check && report.check.errors > 0;
  const published = report?.release.published ?? release?.published;
  // Where a change can go: the other open releases, and general updates where they draft (a hosted site).
  const targets = [
    ...(slug !== "main" && session?.hosted ? [{ slug: "main", name: GENERAL_NAME }] : []),
    ...(session?.releases ?? []).filter((r) => !r.published && !r.deleted && r.slug !== slug).map((r) => ({ slug: r.slug, name: r.name })),
  ].map((t) => ({ ...t, dot: `var(--rel-${releaseHue(t.slug, session?.releases)})` }));
  const actions: ChangeActions | undefined =
    canEdit && !published
      ? {
          targets,
          discard: (files) => void drop(files),
          discardPart: (file, part) => void dropPart(file, part),
          move: (files, to) => void drop(files, targets.find((t) => t.slug === to)),
        }
      : undefined;
  // What publishes is the build: Publish waits while the newest change builds.
  const building = useApp((s) => s.building || releaseState(s.session) === "building");
  // A release whose newest build failed would publish a broken site.
  const failed = useApp((s) => releaseState(s.session) === "failed");
  const publishing = useApp((s) => s.publishing?.slug === slug);

  const publish = () => {
    if (!report) return;
    const open = report.conversation.open;
    store.set({
      modal: {
        kind: "confirm",
        title: `Publish “${name}”?`,
        message: `${count} change${count === 1 ? " goes" : "s go"} live on the site together.${open > 0 ? ` ${open} comment${open === 1 ? " is" : "s are"} still open.` : ""} To take ${count === 1 ? "it" : "them"} back later, undo the release from Past releases in the release menu.`,
        confirm: "Publish",
        destructive: false,
        // The dialog closes at once: the dock shows each step until the live site has it.
        run: () => {
          void publishRelease(slug, name).then(
            () => {
              const v = store.get().view;
              if (v.kind === "release" && v.slug === slug) store.set({ view: { kind: "list" } });
            },
            (e) => {
              if (e instanceof ApiError && e.status === 409) void load();
            },
          );
        },
      },
    });
  };

  // An open finding hands itself to the agent: a message drafted in the chat, sent by the person.
  const agent = !published ? session?.agents[0] : undefined;
  const resolve = (what: string, problems: CheckProblem[]) =>
    agent ? (
      <button type="button" className="btn btn--mini rel__resolve" onClick={() => draftMessage(resolveMessage(agent.id, what, problems))}>
        <Robot size={12} aria-hidden="true" />
        Resolve with {agent.name}
      </button>
    ) : null;
  const stale = report?.check?.problems.filter((p) => p.rule === "claims/stale-figure") ?? [];
  const errors = report?.check?.problems.filter((p) => p.severity === "error") ?? [];
  const statuses: { key: string; done: boolean; node: ReactNode }[] = [];
  if (report && !published && report.live && report.live.files > 0)
    statuses.push({
      key: "live",
      done: false,
      node: (
        <li className="is-warn">
          <span className={canEdit ? "rel__said" : undefined}>
            <Alert size={14} className="rel__alert" />
            {report.live.files} newer change{report.live.files === 1 ? "" : "s"} on the live site
          </span>
          {canEdit && (
            <button type="button" className="btn btn--mini rel__bring" disabled={bringing} onClick={() => void bringLive()}>
              {bringing ? "Updating…" : "Update"}
            </button>
          )}
        </li>
      ),
    });
  if (report?.check)
    statuses.push(
      report.check.errors > 0
        ? {
            key: "check",
            done: false,
            node: (
              <li className="is-bad">
                <span>
                  <span className="rel__dot" aria-hidden="true" />
                  The content check found {report.check.errors} problem{report.check.errors === 1 ? "" : "s"} to fix before this can publish.
                </span>
                <Problems items={errors} />
                {resolve(`the content check found ${report.check.errors === 1 ? "a problem" : `${report.check.errors} problems`} to fix before this can publish`, errors)}
              </li>
            ),
          }
        : {
            key: "check",
            done: true,
            node: (
              <li className="is-ok">
                <span>
                  <Check size={14} className="rel__glyph" /> The content check passes{report.check.warnings ? ` (${report.check.warnings} note${report.check.warnings === 1 ? "" : "s"})` : ""}.
                </span>
              </li>
            ),
          },
    );
  // Sentences that cite a claim but say another figure: the page's own words, left behind by a change to the claim.
  if (stale.length > 0)
    statuses.push({
      key: "stale",
      done: false,
      node: (
        <li className="is-warn">
          <span>
            <span className="rel__dot" aria-hidden="true" />
            Some words cite a claim but don’t say its figure.
          </span>
          <Problems items={stale} />
          {resolve("some words cite a claim but don’t say its figure", stale)}
        </li>
      ),
    });
  // Resolved comments are a tile; one still open is a line with its way there.
  if (report && report.conversation.open > 0)
    statuses.push({
      key: "comments",
      done: false,
      node: (
        <li className="is-warn">
          <span className="rel__said">
            <ChatIcon size={14} className="rel__alert" />
            {report.conversation.open} comment{report.conversation.open === 1 ? "" : "s"} still open
          </span>
          <button type="button" className="btn btn--mini rel__bring" onClick={() => store.set({ view: { kind: "list" }, tab: "open" })}>
            Open
          </button>
        </li>
      ),
    });

  // The bar's and the foot's hairlines show while the review runs on under them.
  const edges = useScrollEdges([report]);
  return (
    <div className="ed rel">
      <div className={`ed__bar${edges.top ? " is-scrolled" : ""}`}>
        <Tip text="Back to Chat" prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" onClick={back}>
              <ChevronLeft />
            </button>
          )}
        </Tip>
        <div className="ed__heading">
          {/* The active release is already the sidebar's title. */}
          <span className="ed__title">{slug === session?.scope ? "Review release" : name}</span>
          {/* The count is the list's own heading; here, only that it went live. */}
          {published && <span className="ed__meta">Published</span>}
        </div>
        {/* Whether the live site moved on since the release started. */}
        {!published && (
          <Tip text={checking ? "Checking for live changes…" : "Check for live changes"} prefer="bottom">
            {(tip) => (
              <button {...tip} type="button" className={`icon-btn rel__check${checking ? " is-checking" : ""}`} aria-label="Check for live changes" aria-busy={checking} disabled={checking || bringing} onClick={() => void checkLive()}>
                <Refresh />
              </button>
            )}
          </Tip>
        )}
        {/* Its proposed change on GitHub, for whoever reviews code there. */}
        {report?.release.pr && (
          <Tip text="Open on GitHub" prefer="bottom">
            {(tip) => (
              <a {...tip} className="icon-btn" href={report.release.pr!} target="_blank" rel="noopener noreferrer" aria-label="Open on GitHub">
                <GithubLogo />
              </a>
            )}
          </Tip>
        )}
      </div>
      {error && (
        <div className="ed__error" role="alert">
          <p>{error}</p>
        </div>
      )}
      <div className={`ed__scroll${!report && !error ? " is-loading" : ""}`} ref={edges.ref} onScroll={edges.onScroll}>
        {!report && !error && (
          <Loading label="Reading the release…" />
        )}
        {report && (
          <div className="rel__body">
            {/* One card on the whole release: what it changes, what is done and what is still open, and the agent's summary for the asking. */}
            {(statuses.length > 0 || groups.length > 0 || report.conversation.total > 0 || (!canPublish && !published)) && (
              <div className="rel__over">
                <Tiles groups={groups} resolved={report.conversation.total - report.conversation.open} onGo={go} onComments={() => store.set({ view: { kind: "list" }, tab: "resolved" })} />
                {(
                  <ul className="rel__status">
                    {/* What's done first, then what is still open. */}
                    {statuses.filter((r) => r.done).map((r) => <Fragment key={r.key}>{r.node}</Fragment>)}
                    {statuses.filter((r) => !r.done).map((r) => <Fragment key={r.key}>{r.node}</Fragment>)}
                    {!canPublish && !published && <li className="is-note">Your role can’t publish. Someone who can will review this and publish it.</li>}
                    {groups.length > 0 && !published && <Summary slug={slug} />}
                  </ul>
                )}
              </div>
            )}
            {count === 0 && <p className="empty">Nothing has changed in this release yet. Comment, edit or ask {session?.agents[0]?.name ?? "an agent"} while it’s active, and the changes collect here.</p>}
            {count > 0 && shown && pages && (
              <section className="rel__group" aria-labelledby="rel-changes">
                <div className="rel__head">
                  <h3 className="nav__label" id="rel-changes">
                    Changes <span className="nav__count">{count}</span>
                  </h3>
                  {canEdit &&
                    !published &&
                    (confirmAll ? (
                      <span className="rel__confirm" role="group" aria-label="Discard every change?">
                        <button type="button" className="btn btn--mini" onClick={() => setConfirmAll(false)} autoFocus>
                          Cancel
                        </button>
                        <button type="button" className="btn btn--mini btn--danger" onClick={() => void drop(null)}>
                          Discard all
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="btn btn--mini rel__discard" onClick={() => setConfirmAll(true)}>
                        Discard all
                      </button>
                    ))}
                </div>
                {/* By what they are to a reader: pages, content, media, styles, components; code last, closed. */}
                {groups.map((g) => (
                  <Group key={g.key} scope={slug} group={g} files={pages.files} actions={actions} open={isOpen(g.key)} onToggle={() => setOpened((o) => ({ ...o, [g.key]: !isOpen(g.key) }))} />
                ))}
              </section>
            )}
          </div>
        )}
      </div>
      {/* The last step, full width at the foot and always in reach; the dock's own Publish steps aside while this is open (dock.tsx). */}
      {!published && canPublish && (
        <div className={`rel__foot${edges.bottom ? " is-under" : ""}`}>
          <button type="button" className="btn btn--primary rel__publish" disabled={!report || count === 0 || blocked || building || failed || publishing} onClick={publish}>
            {publishing ? "Publishing…" : blocked ? "Fix the problems to publish" : failed ? "The latest build failed" : building ? "Building the latest change…" : "Publish release"}
          </button>
        </div>
      )}
    </div>
  );
}

/** Before and after, for a reply's Changes: the comment's own screenshot and the agent's of the result. */
export interface ReplyShots {
  before: string;
  after: string;
  /** The page's title or path, and the agent's name, for the images' alt text. */
  title: string;
  agent: string;
}

/** A request's changes — or with no `number`, the whole release's — fetched
 *  once; null until they land. `files`: the changes sit on a draft. */
export function useRequestChanges(scope: string, number: number | undefined, files: boolean): ReleaseChanges | null {
  const [changes, setChanges] = useState<ReleaseChanges | null>(null);
  useEffect(() => {
    if (!files) return;
    let live = true;
    getApi()
      .releaseChanges(scope, number)
      .then((c) => live && setChanges(c))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [scope, number, files]);
  return changes;
}

/** How many changes there are, counted as pages, entries and files — a new page is one change, however many words it holds — and a page's separate changes one each. */
export function changeCount(changes: ReleaseChanges | null): number {
  const pages = changes ? joinPages(changes.content, changes.code) : null;
  return changes && pages ? countChanges(changes.content, pages.code) : 0;
}

/** Each row a reviewer can discard is a change: a page's separate changes count one each. */
function countChanges(content: ContentChange[], code: CodeChange[]): number {
  return content.reduce((n, c) => n + changeGroups(c).length, 0) + code.length;
}

const partKey = (file: string, part: string) => `${file}\u0000${part}`;

/** The before and after, and what changed in words: a reply's Changes, open, and an inbox item's. */
export function ChangesBody({ scope, number, changes, shots }: { scope: string; number?: number; changes: ReleaseChanges | null; shots: ReplyShots | null }) {
  const pages = changes ? joinPages(changes.content, changes.code) : null;
  return (
    <>
      {shots && number !== undefined && (
        <div className="msg__files msg__files--pair">
          {[
            { name: shots.before, label: "Before", alt: `Before: ${shots.title} when comment #${number} was left` },
            { name: shots.after, label: "After", alt: `After: ${shots.title} with ${shots.agent}’s change` },
          ].map((f, i, pair) => {
            const src = getApi().fileUrl(scope, f.name);
            // Before and After open as one set: ‹ › and the arrow keys flip between them.
            const images = pair.map((p) => ({ src: getApi().fileUrl(scope, p.name), alt: p.alt, title: p.label }));
            return (
              <figure key={f.label} className="pair__shot">
                <figcaption aria-hidden="true">{f.label}</figcaption>
                {/* The image's alt names the button. */}
                <button type="button" className="thumb" onClick={() => store.set({ modal: { kind: "shot", images, index: i } })}>
                  <img src={src} alt={f.alt} loading="lazy" />
                </button>
              </figure>
            );
          })}
        </div>
      )}
      {changes && pages && changes.content.length > 0 && <ContentList scope={scope} items={changes.content} {...(number !== undefined ? { self: number } : {})} files={pages.files} />}
      {pages && pages.code.length > 0 && <CodeList scope={scope} items={pages.code} {...(number !== undefined ? { self: number } : {})} />}
    </>
  );
}

/** A request's changes, inside the agent's reply: a disclosure —
 *  its label stays, its chevron turns — over the before and after and what
 *  changed, in words. `files`: the request's changes sit on a draft. */
export function ThreadChanges({ scope, number, files, shots }: { scope: string; number: number; files: boolean; shots: ReplyShots | null }) {
  const changes = useRequestChanges(scope, number, files);
  const [open, setOpen] = useState(false);
  const n = changeCount(changes);
  if (n === 0 && !shots) return null;
  const id = `chg-${scope}-${number}`;
  return (
    <div className="reply-chg">
      <button type="button" className="btn btn--mini reply-chg__btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        Changes
        {n > 0 && <span className="reply-chg__n mono">{n}</span>}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="reply-chg__body" id={id}>
          <ChangesBody scope={scope} number={number} changes={changes} shots={shots} />
        </div>
      )}
    </div>
  );
}
