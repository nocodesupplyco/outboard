// Writing, wherever it happens: one box — words, files, a paper
// plane to send — for a new comment, the chat's foot and a thread's reply.
// The new comment holds it in a floating dialog, beside the clicked element
// on a desktop and above the keyboard on a phone, never a sheet; its X, a
// tap outside or Escape discards it.

import { u } from "./scale.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type RefObject } from "react";
import { discardDraft, dropPick, postDraft, putPick, startPicking, updateDraft } from "./actions.js";
import { FILE_ACCEPT, PendingStrip, pick, release, type PendingFile } from "./files.js";
import { activeInside, isCompact, useCoarse, useEscape, useOutside, useViewport } from "./layers.js";
import { MentionField, type MentionFieldHandle } from "./mention-field.js";
import { spokenMentions, type Mentionable } from "./mentions.js";
import { onTop, page } from "./page.js";
import { quoteEnd } from "./quote.js";
import { store, useApp, type PageRef } from "./store.js";
import { askSuggestions, SuggestAnswer } from "./suggest.js";
import { Portal, Tip, usePlacement } from "./ui/primitives.js";
import { Close, Info, MicIcon, Paperclip, PickIcon, SendIcon, SettingIcon } from "./ui/icons.js";
import { useDictation, type Dictation } from "./dictate.js";
import { GENERAL_NAME, relVars } from "./format.js";

export function usePeople(): Mentionable[] {
  const session = useApp((s) => s.session);
  return useMemo(() => {
    if (!session) return [];
    // A role whose mentions trigger nothing doesn’t offer the agents.
    const agents = session.user.can?.agent === "none" ? [] : session.agents.map((a) => ({ handle: a.id, name: a.name, agent: true }));
    const people = session.users.filter((u) => u.handle !== session.user.handle).map((u) => ({ handle: u.handle, name: u.name }));
    return [...agents, ...people];
  }, [session]);
}

/** Scroll the page, only when it must, so the draft's pin sits in the
 *  middle of what will show between the top of the screen and the top of
 *  `sheet` once the keyboard is up. Done before the field takes focus: on
 *  iOS a scroll made with the keyboard up moved the page but left the pins
 *  where they were, and a pin over its element was the whole point.
 *  `keyboard` is the keyboard's height when it is up already, or a guess. */
function pinAboveSheet(sheet: HTMLElement | null, keyboard: number): void {
  const d = store.get().draft;
  const el = d?.element;
  if (!d || !sheet || !el?.isConnected) return;
  const ctx = page();
  const off = ctx.offset();
  const r = el.getBoundingClientRect();
  const end = d.range ? quoteEnd(d.range) : null;
  const y = off.y + (end ? end.y : r.top + r.height * d.anchor.offset.y) * off.scale;
  const vv = window.visualViewport;
  const top = Math.max(vv?.offsetTop ?? 0, off.y) + u(8);
  // Where the sheet's top will be: it sits `u(8)` over the keyboard.
  const bottom = (vv ? vv.offsetTop + vv.height : window.innerHeight) - keyboard - u(8) - sheet.offsetHeight - u(8);
  // The pin stands above its point.
  const pinTop = y - u(36);
  if (bottom <= top || (pinTop >= top && y <= bottom)) return;
  const want = top + (bottom - top) / 2 + u(18);
  ctx.win.scrollBy(0, (y - want) / off.scale);
}

/** A phone keyboard's height before it is up: about two fifths of the screen. A pointer that isn't a finger brings none. */
function coarseKeyboard(): number {
  return window.matchMedia?.("(pointer: coarse)").matches ? Math.round(window.innerHeight * 0.42) : 0;
}

/** Whether the on-screen keyboard is up now. */
function keyboardUp(): boolean {
  const vv = window.visualViewport;
  return !!vv && window.innerHeight - vv.height - vv.offsetTop > 60;
}

/** Who sees a new comment and what goes with it, behind an info button by
 *  the ✕ instead of a line under the field: the release, then the
 *  details the comment is sent with, as they'll be recorded. It opens over the
 *  field, inside the dialog, so a press in it is never "outside"; and a press
 *  on the button keeps the field's focus, so a phone's keyboard stays up. */
function DraftInfo({ releaseName, dot, noteId }: { releaseName: string; dot: Record<string, string>; noteId: string }) {
  const draft = useApp((s) => s.draft);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEscape(open, () => setOpen(false));
  useOutside([btn, pop], open, () => setOpen(false));
  if (!draft) return null;
  const m = draft.meta;
  const rows: [string, string][] = [
    ["Page", draft.page.title ? `${draft.page.title} (${draft.page.path})` : draft.page.path],
  ];
  if (m.browser) rows.push(["Browser", m.browser]);
  if (m.viewport) rows.push(["Viewport", `${m.viewport.width} × ${m.viewport.height}${m.viewport.dpr && m.viewport.dpr !== 1 ? ` @${m.viewport.dpr}x` : ""}`]);
  return (
    <>
      <Tip text="Who sees this">
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el;
              tip.ref(el);
            }}
            type="button"
            className="icon-btn composer__info-btn"
            aria-expanded={open}
            aria-controls={noteId}
            onPointerDown={(e) => {
              tip.onPointerDown();
              e.preventDefault();
            }}
            onClick={() => setOpen((o) => !o)}
          >
            <Info />
          </button>
        )}
      </Tip>
      <div ref={pop} id={noteId} className="composer__info meta" role="note" hidden={!open} style={dot}>
        <p className="composer__info-lead">
          <span className="dot" aria-hidden="true" />
          <span>
            Everyone on <b>{releaseName}</b> sees it, with a screenshot and these details.
          </span>
        </p>
        <dl className="meta__list">
          {rows.map(([k, v]) => (
            <div key={k} className="meta__row">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  );
}

/** Keep a bottom-anchored sheet above the on-screen keyboard (virtual-keyboards.md).
 *  The keyboard can close without a last resize from the visual viewport (iOS
 *  sends it mid-animation), so the window's resize and a field losing focus
 *  measure again, and once more after the keyboard has finished going. */
export function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) {
      setInset(0);
      return;
    }
    const update = () => {
      const gap = window.innerHeight - vv.height - vv.offsetTop;
      // A toolbar's few pixels aren't a keyboard.
      setInset(gap > 60 ? Math.round(gap) : 0);
    };
    const timers: number[] = [];
    const settle = () => {
      update();
      timers.forEach(clearTimeout);
      timers.length = 0;
      for (const ms of [120, 400, 800]) timers.push(window.setTimeout(update, ms));
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("resize", settle);
    document.addEventListener("focusout", settle, true);
    return () => {
      timers.forEach(clearTimeout);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", settle);
      document.removeEventListener("focusout", settle, true);
    };
  }, [active]);
  return inset;
}

// ------------------------------------------------------------- dropping files

/** A box files can be dropped into: the card, and the area that takes a
 *  drop for it — the new comment's dialog, or the dock's panel that holds a
 *  reply or the chat. */
interface DropTarget {
  card: HTMLElement;
  add: (files: File[]) => void;
}
const targets: DropTarget[] = [];
let veiled: HTMLElement | null = null;
let dragTimer = 0;

const zoneOf = (t: DropTarget): HTMLElement => t.card.closest<HTMLElement>(".composer, .dock__panel") ?? t.card;
const carriesFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");

/** Which box a drop goes to: the one under the pointer, else the one being
 *  written in, else the one opened last. */
function targetFor(e: DragEvent): DropTarget | null {
  if (targets.length === 0) return null;
  const path = e.composedPath();
  const focused = activeInside();
  return targets.find((t) => path.includes(zoneOf(t))) ?? (focused ? targets.find((t) => zoneOf(t).contains(focused)) : undefined) ?? targets[targets.length - 1]!;
}

function veil(zone: HTMLElement | null): void {
  if (veiled === zone) return;
  veiled?.classList.remove("is-dropping");
  veiled = zone;
  zone?.classList.add("is-dropping");
}

// Files dragged anywhere over the window — the page, the dock, the box —
// land in the open box, as Slack takes them anywhere over a conversation.
// A drop something else took first (Edit mode's picture drop) is left be.
function onDragOver(e: DragEvent) {
  if (!carriesFiles(e) || e.defaultPrevented) return;
  const t = targetFor(e);
  if (!t) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = "copy";
  veil(zoneOf(t));
  // dragover repeats while the drag is over the window; when it stops, the drag left.
  window.clearTimeout(dragTimer);
  dragTimer = window.setTimeout(() => veil(null), 160);
}
function onDrop(e: DragEvent) {
  window.clearTimeout(dragTimer);
  veil(null);
  if (!carriesFiles(e) || e.defaultPrevented) return;
  const t = targetFor(e);
  if (!t) return;
  e.preventDefault();
  const files = Array.from(e.dataTransfer!.files);
  if (files.length) t.add(files);
}

/** Take dropped files into this box while it's mounted. */
function useDropTarget(card: RefObject<HTMLElement | null>, add: (files: File[]) => void): void {
  const latest = useRef(add);
  latest.current = add;
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const t: DropTarget = { card: el, add: (f) => latest.current(f) };
    if (targets.length === 0) {
      window.addEventListener("dragover", onDragOver);
      window.addEventListener("drop", onDrop);
    }
    targets.push(t);
    return () => {
      targets.splice(targets.indexOf(t), 1);
      if (veiled && veiled === zoneOf(t)) veil(null);
      if (targets.length === 0) {
        window.removeEventListener("dragover", onDragOver);
        window.removeEventListener("drop", onDrop);
      }
    };
  }, [card]);
}

/** What a box has picked on the page, first among its files: the
 *  picture once it's taken (the pick icon until then) and what it is. A tap
 *  shows the picture; its ✕ takes it out. */
function PickedChip({ picked, onRemove }: { picked: PageRef; onRemove: () => void }) {
  return (
    <li className="filepill filepill--picked">
      <button
        type="button"
        className="filepill__open"
        aria-label={`View the screenshot of ${picked.label}`}
        title={picked.label}
        onClick={() => picked.thumb && store.set({ modal: { kind: "shot", images: [{ src: picked.thumb, alt: `${picked.label}, on ${picked.page.path}`, title: picked.label, kind: "image" }], index: 0 } })}
      >
        <span className="filepill__lead" aria-hidden="true">
          {picked.thumb ? <img src={picked.thumb} alt="" /> : <PickIcon size={12} />}
        </span>
        <span className="filepill__name">{picked.label}</span>
      </button>
      <button type="button" className="filepill__remove" aria-label={`Remove ${picked.label}`} onClick={onRemove}>
        <Close size={12} />
      </button>
    </li>
  );
}

/** What the message is about, when it was started from Settings › Ask an
 *  agent: drawn as a pick's chip is, with nothing to open. Its ✕ takes it out. */
function AboutChip({ onRemove }: { onRemove: () => void }) {
  return (
    <li className="filepill filepill--picked">
      <span className="filepill__open">
        <span className="filepill__lead" aria-hidden="true">
          <SettingIcon size={12} />
        </span>
        <span className="filepill__name">Outboard settings</span>
      </span>
      <button type="button" className="filepill__remove" aria-label="Remove Outboard settings" onClick={onRemove}>
        <Close size={12} />
      </button>
    </li>
  );
}

/** The voice while dictating: nine bars beside the microphone that
 *  rise with it, written straight to the bars each frame. */
const BARS = [0.4, 0.6, 0.8, 0.95, 1, 0.9, 0.75, 0.55, 0.4];
function VoiceBars({ level: read }: { level: Dictation["level"] }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const level = read();
      const now = performance.now();
      Array.from(el.current?.children ?? []).forEach((bar, i) => {
        // Each bar leans on the level its own way, so they don't move as one.
        const wobble = 0.75 + 0.25 * Math.sin(now / 110 + i * 1.7);
        (bar as HTMLElement).style.transform = `scaleY(${Math.max(0.18, Math.min(1, level * BARS[i]! * wobble * 1.4))})`;
      });
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [read]);
  return (
    <span ref={el} className="composer__voice" aria-hidden="true">
      {BARS.map((_, i) => <i key={i} />)}
    </span>
  );
}

/** The box itself: the files waiting to go, the words, and a bar with
 *  Attach on the left and Send — a paper plane — on the right, as Slack
 *  has them. Pasted or dropped files join it. A box with a `box` name can
 *  also pick something on the page, beside Attach. The microphone
 *  beside Send dictates into the field, where the browser can. */
export function ComposeBox({
  text,
  onText,
  files,
  onFiles,
  onSend,
  placeholder,
  label,
  error,
  onError,
  field,
  maxRows = 6,
  autoFocus,
  describedBy,
  listBelow,
  noFiles,
  box,
  dictate,
  onDictating,
  lifted,
  className = "",
}: {
  text: string;
  onText: (text: string) => void;
  files: PendingFile[];
  onFiles: (files: PendingFile[]) => void;
  onSend: () => void;
  placeholder: string;
  label: string;
  error: string | null;
  onError: (error: string | null) => void;
  field: RefObject<MentionFieldHandle | null>;
  maxRows?: number;
  autoFocus?: boolean;
  describedBy?: string;
  listBelow?: boolean;
  /** Words only: no Attach, and a pasted or dropped file is left alone. */
  noFiles?: boolean;
  /** Start listening as it's asked: the comment a held press opened. */
  dictate?: boolean;
  onDictating?: () => void;
  /** When the press that asked lifted. */
  lifted?: number;
  /** Which box this is, for picking on the page: "chat" or a thread's id. */
  box?: string;
  className?: string;
}) {
  const people = usePeople();
  const coarse = useCoarse();
  const input = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const picked = useApp((s) => (box ? s.picked[box] : undefined));
  const picking = useApp((s) => !!box && s.picking?.box === box);
  const about = useApp((s) => (box === "chat" ? s.chatAbout : null));
  // The canvas shows pictures of pages, not a page to pick on.
  const canPick = useApp((s) => !!box && !s.canvas);
  // Back from a pick, the words take the keys again.
  useEffect(() => {
    if (!picked) return;
    // Once the panel shows again (it steps aside while picking): a hidden field can't take focus.
    let t = 0;
    let tries = 0;
    const go = () => {
      const el = card.current;
      if (el && getComputedStyle(el).visibility === "visible") field.current?.focus();
      else if (++tries < 30) t = requestAnimationFrame(go);
    };
    go();
    return () => cancelAnimationFrame(t);
  }, [picked?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = text.trim() !== "" || files.length > 0 || !!picked;
  // A name said after "at" or "mention" is a mention.
  const dictation = useDictation(text, onText, onError, (said) => spokenMentions(said, people));
  // In the commit, so it still counts as the press or the lift that asked.
  const heldFrom = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!dictate) return;
    onDictating?.();
    heldFrom.current = text;
    if (dictation.supported && !dictation.listening) dictation.toggle();
  }, [dictate]); // eslint-disable-line react-hooks/exhaustive-deps
  // The hold lifts: what was said while it held is the comment, so listening
  // ends. A hold that said nothing listens on.
  useLayoutEffect(() => {
    if (!lifted || heldFrom.current === null || !dictation.supported) return;
    const said = text !== heldFrom.current;
    heldFrom.current = null;
    if (dictation.listening && said) dictation.stop();
    else if (!dictation.listening) dictation.restart();
  }, [lifted]); // eslint-disable-line react-hooks/exhaustive-deps
  // Sending ends listening: what was heard so far is what goes.
  const send = () => { dictation.stop(); onSend(); };
  // Space in an empty box starts dictating (and stops it while nothing's been heard):
  // pick something, Space, say it, Return.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== " " || text !== "" || !dictation.supported || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
    if (!(e.target instanceof HTMLTextAreaElement)) return;
    e.preventDefault();
    dictation.toggle();
  };
  const add = (list: FileList | File[]) => {
    const picked = pick(list, files.length);
    if (picked.files.length) onFiles([...files, ...picked.files]);
    onError(picked.error);
    field.current?.focus();
  };
  const onPaste = (e: ClipboardEvent) => {
    const list = Array.from(e.clipboardData.files);
    if (list.length === 0 || noFiles) return;
    e.preventDefault();
    add(list);
  };
  useDropTarget(card, noFiles ? () => {} : add);
  return (
    <div ref={card} className={`composer__card${className ? ` ${className}` : ""}`} onPaste={onPaste} onKeyDown={onKeyDown}>
      <PendingStrip
        files={files}
        lead={
          about || (picked && box) ? (
            <>
              {about && <AboutChip onRemove={() => { store.set({ chatAbout: null }); field.current?.focus(); }} />}
              {picked && box && <PickedChip picked={picked} onRemove={() => { dropPick(box); field.current?.focus(); }} />}
            </>
          ) : null
        }
        onRemove={(id) => {
          release(files.filter((f) => f.id === id));
          onFiles(files.filter((f) => f.id !== id));
          field.current?.focus();
        }}
      />
      <MentionField ref={field} value={text} onChange={(v) => { dictation.stop(); onText(v); onError(null); }} onSubmit={() => ready && send()} people={people} placeholder={dictation.listening && !text ? "Listening…" : placeholder} label={label} autoFocus={autoFocus} describedBy={describedBy} listBelow={listBelow} maxRows={maxRows} />
      {error && (
        <p className="composer__error" role="alert">
          {error}
        </p>
      )}
      <div className="composer__bar">
        {!noFiles && <Tip text="Attach files">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn composer__attach" onPointerDown={(e) => { tip.onPointerDown(); e.preventDefault(); }} onClick={() => input.current?.click()}>
              <Paperclip />
            </button>
          )}
        </Tip>}
        {canPick && box && (
          <Tip text={picking ? "Stop picking" : coarse ? "Pick on the page" : "Pick something on the page"}>
            {(tip) => (
              // The field lets go, so a phone's keyboard goes down and the page shows.
              <button {...tip} type="button" className={`icon-btn composer__pick${picking ? " is-on" : ""}`} aria-pressed={picking} onPointerDown={() => tip.onPointerDown()} onClick={() => { (activeInside() as HTMLElement | null)?.blur(); startPicking(box); }}>
                <PickIcon />
              </button>
            )}
          </Tip>
        )}
        {(noFiles || canPick || dictation.supported) && <span className="composer__gap" />}
        <input
          ref={input}
          type="file"
          multiple
          accept={FILE_ACCEPT}
          hidden
          tabIndex={-1}
          onChange={(e) => {
            if (e.target.files?.length) add(e.target.files);
            e.target.value = "";
          }}
        />
        {dictation.supported && (
          <>
          {dictation.listening && <VoiceBars level={dictation.level} />}
          <Tip text={dictation.listening ? "Stop dictating" : coarse ? "Dictate" : "Dictate (Space in an empty box)"}>
            {(tip) => (
              // Like Send, the field keeps focus: the words land where the person was writing.
              <button {...tip} type="button" className={`icon-btn composer__mic${dictation.listening ? " is-on" : ""}`} aria-pressed={dictation.listening} onPointerDown={(e) => { tip.onPointerDown(); e.preventDefault(); }} onClick={dictation.toggle}>
                <MicIcon />
              </button>
            )}
          </Tip>
          </>
        )}
        <Tip text={coarse ? "Send" : "Send (Return)"}>
          {(tip) => (
            // Pressing Send keeps the keyboard up on a phone: the field keeps focus.
            <button {...tip} type="button" className="send" disabled={!ready} onPointerDown={(e) => { tip.onPointerDown(); e.preventDefault(); }} onClick={send}>
              <SendIcon size={16} />
            </button>
          )}
        </Tip>
      </div>
    </div>
  );
}

/** The box at the foot of a thread and of the chat: what's sent
 *  shows at once and the box is free for the next; if `send`
 *  rejects, the words and files come back to the box with the reason. */
export function WriteBox({ send, placeholder, label, failed, seed, box }: { send: (text: string, files: PendingFile[], picked: PageRef | null) => Promise<unknown>; placeholder: string; label: string; failed: string; seed?: { text: string; nonce: number } | null; box?: string }) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<MentionFieldHandle>(null);
  // Words drafted for the person: they land in the box, unsent, ready to read.
  useEffect(() => {
    if (!seed) return;
    setText(seed.text);
    setError(null);
    field.current?.focus();
  }, [seed?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    const words = text;
    const sent = files;
    const picked = box ? (store.get().picked[box] ?? null) : null;
    if (words.trim() === "" && sent.length === 0 && !picked) return;
    setText("");
    setFiles([]);
    if (box) dropPick(box);
    setError(null);
    field.current?.focus();
    try {
      await send(words, sent, picked);
    } catch (e) {
      setText((now) => (now.trim() === "" ? words : now));
      setFiles((now) => (now.length === 0 ? sent : now));
      if (box && picked) putPick(box, picked);
      setError(e instanceof Error ? e.message : failed);
    }
  };
  return <ComposeBox className="thread__compose" text={text} onText={setText} files={files} onFiles={setFiles} onSend={() => void submit()} placeholder={placeholder} label={label} error={error} onError={setError} field={field} {...(box ? { box } : {})} />;
}

export function Composer() {
  const draft = useApp((s) => s.draft);
  const scope = useApp((s) => s.scope);
  const releases = useApp((s) => s.session?.releases);
  const releaseName = useApp((s) => (s.session?.release && !s.session.release.published ? s.session.release.name : GENERAL_NAME));
  const viewport = useViewport();
  const compact = isCompact(viewport);
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<MentionFieldHandle>(null);
  const open = !!draft?.open;
  const noteId = useId();
  const titleId = useId();
  const keyboard = useKeyboardInset(open && compact);

  const frozen = useRef<{ el: Element; height: number } | null>(null);
  const anchorRect = useCallback((): DOMRect | null => {
    const d = store.get().draft;
    if (!d?.element || !d.element.isConnected) return null;
    let r = d.element.getBoundingClientRect();
    // An ask for other words changes the element as options show: the
    // box keeps to the height the element had, so it never moves under the pointer.
    if (d.suggest) {
      if (frozen.current?.el !== d.element) frozen.current = { el: d.element, height: r.height };
      r = new DOMRect(r.left, r.top, r.width, frozen.current.height);
    } else frozen.current = null;
    // Beside the element, never over it (popovers.md); when nothing fits beside a
    // large element, beside its pin instead.
    const box = onTop(r);
    const vw = window.innerWidth;
    if (box.right + u(360) <= vw - u(8) || box.left - u(360) >= u(8) || box.bottom + u(240) <= window.innerHeight || box.top - u(240) >= u(8)) return box;
    const x = box.left + box.width * d.anchor.offset.x;
    const y = box.top + box.height * d.anchor.offset.y;
    return new DOMRect(x - u(2), y - u(30), u(32), u(32));
  }, []);
  const pos = usePlacement(open && !compact, anchorRect, ref, "right", "center", 10);

  const suggest = !!draft?.suggest;
  // Its X, a tap outside and Escape all mean "not this": the draft goes.
  useEscape(open, discardDraft);
  useOutside([ref], open && !compact, discardDraft);

  // Focus at once, so the first keystroke after the click lands in the field.
  // On a phone the sheet covers the page's lower half: first the page scrolls
  // so the pin will show in the space above it, the keyboard up.
  useLayoutEffect(() => {
    if (!open) return;
    if (isCompact(viewport)) pinAboveSheet(ref.current, keyboardUp() ? 0 : coarseKeyboard());
    field.current?.focus();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!draft || !open) return null;

  const dialog = (
    <div
      ref={ref}
      className={`composer${compact ? " composer--float" : ""}`}
      role="dialog"
      aria-modal={compact ? true : undefined}
      aria-labelledby={titleId}
      style={compact ? { bottom: keyboard > 0 ? keyboard + u(8) : undefined } : { left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? 1 : 0 }}
    >
      <div className="composer__head">
        <span className="composer__title" id={titleId}>
          {suggest ? "Suggest" : "New comment"}
        </span>
        <span className="composer__target" title={draft.label}>
          {draft.label}
        </span>
        {!suggest && <DraftInfo releaseName={releaseName} dot={relVars(scope, releases)} noteId={noteId} />}
        <Tip text="Discard">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn composer__close" onClick={discardDraft}>
              <Close />
            </button>
          )}
        </Tip>
      </div>
      <ComposeBox
        text={draft.text}
        onText={(text) => updateDraft({ text })}
        files={draft.files}
        onFiles={(files) => updateDraft({ files })}
        onSend={suggest ? () => askSuggestions(draft.text) : postDraft}
        placeholder={suggest ? "How should it read? Shorter, warmer, more direct…" : "Add a comment. Type @ to mention someone."}
        label={suggest ? "What to suggest" : "Comment"}
        noFiles={suggest}
        error={draft.error}
        onError={(error) => updateDraft({ error })}
        field={field}
        autoFocus
        dictate={draft.dictate === "now"}
        onDictating={() => updateDraft({ dictate: undefined })}
        {...(draft.lifted ? { lifted: draft.lifted } : {})}
        {...(suggest ? {} : { describedBy: noteId })}
        listBelow={!compact}
        maxRows={compact ? 6 : 10}
      />
      {suggest && <SuggestAnswer />}
    </div>
  );

  return (
    <Portal>
      {compact && <div className="sheet-scrim" onPointerDown={discardDraft} />}
      {dialog}
    </Portal>
  );
}

/** A comment's words, edited where they stand: the same field as a
 *  reply, with Cancel and Save below it. Return saves, as it sends; Escape
 *  puts the words back. Files stay as they are. */
export function EditBox({ initial, onSave, onCancel, label }: { initial: string; onSave: (text: string) => void; onCancel: () => void; label: string }) {
  const [text, setText] = useState(initial);
  const people = usePeople();
  const field = useRef<MentionFieldHandle>(null);
  const ready = text.trim() !== "";
  const box = useRef<HTMLDivElement>(null);
  // Focus at once, the caret after the last word, where an edit usually goes.
  useLayoutEffect(() => {
    field.current?.focus();
    const ta = box.current?.querySelector("textarea");
    ta?.setSelectionRange(ta.value.length, ta.value.length);
  }, []);
  const save = () => ready && onSave(text);
  return (
    <div
      ref={box}
      className="edit"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        onCancel();
      }}
    >
      <div className="composer__card edit__card">
        <MentionField ref={field} value={text} onChange={setText} onSubmit={save} people={people} placeholder="Write a comment" label={label} maxRows={10} listBelow />
      </div>
      <div className="edit__bar">
        <button type="button" className="btn btn--sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn--sm btn--primary" disabled={!ready} onClick={save}>
          Save
        </button>
      </div>
    </div>
  );
}
