// The comment field: a growing textarea, one line when empty, with @mention suggestions (people
// and agents), navigable by arrow keys; Return or Tab inserts the pick,
// Escape closes only the list (design-brief §3b › Composer). ⌘/Ctrl+Return
// always sends; plain Return sends too on a desktop pointer, Shift+Return
// breaks the line. On touch, Return is a new line and the Send button sends.
// A finished mention shows as it will once posted — the chip, in the
// mention's weight — drawn on a mirror behind the field's own text,
// its padding made of invisible spaces only the field shows.

import { Fragment, forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { activeMention, insertMention, matchMentionables, mentionSegments, padMentions, PAD_IN, PAD_OUT, stripPads, toShown, toText, type Mentionable } from "./mentions.js";
import { Face } from "./face.js";
import { useCoarse } from "./layers.js";

export interface MentionFieldHandle {
  focus(): void;
}

export const MentionField = forwardRef<MentionFieldHandle, { value: string; onChange: (v: string) => void; onSubmit: () => void; people: Mentionable[]; placeholder: string; label: string; autoFocus?: boolean; disabled?: boolean; maxRows?: number; describedBy?: string; listBelow?: boolean; multiline?: boolean; fieldClass?: string; maxLength?: number }>(function MentionField({ value, onChange, onSubmit, people, placeholder, label, autoFocus, disabled, maxRows = 8, describedBy, listBelow, multiline, fieldClass, maxLength }, ref) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const coarse = useCoarse();
  const id = useId();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const handles = useMemo(() => people.map((p) => p.handle), [people]);
  // What the field shows: the text, each mention padded. Positions
  // kept here (caret, pendingCaret) are in the text; toShown maps them.
  const shown = useMemo(() => padMentions(value, handles), [value, handles]);

  useImperativeHandle(ref, () => ({ focus: () => ta.current?.focus({ preventScroll: true }) }), []);

  const mention = activeMention(value, caret);
  // The list offers only who isn't mentioned yet: anyone named elsewhere in
  // the text is already on the comment.
  const matches = useMemo(() => {
    if (!mention) return [];
    const rest = value.slice(0, mention.start) + value.slice(caret);
    const taken = new Set(mentionSegments(rest, handles).flatMap((s) => (s.mention ? [s.mention] : [])));
    return matchMentionables(mention.query, taken.size ? people.filter((p) => !taken.has(p.handle.toLowerCase())) : people);
  }, [mention?.query, mention?.start, people, handles]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = !!mention && matches.length > 0 && dismissed !== mention.start;

  // The selection shows only once the arrow keys move it: until then
  // Return takes the first, which needs no mark.
  const [keyed, setKeyed] = useState(false);
  useEffect(() => {
    setActive(0);
    setKeyed(false);
  }, [mention?.query]);

  useEffect(() => {
    if (autoFocus && !coarse) {
      const t = requestAnimationFrame(() => ta.current?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(t);
    }
    return undefined;
  }, [autoFocus, coarse]);

  // Grow with the text, up to maxRows.
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
    const pad = parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom);
    el.style.height = `${Math.min(el.scrollHeight, lh * maxRows + pad)}px`;
  }, [value, maxRows]);

  const pendingCaret = useRef<number | null>(null);
  // Put the caret back where it belongs whenever the field's text was
  // rewritten under it: after an inserted mention, or when a mention's pads
  // came or went.
  useLayoutEffect(() => {
    const el = ta.current;
    const at = pendingCaret.current;
    if (!el || at === null) return;
    pendingCaret.current = null;
    el.focus();
    const to = toShown(shown, at);
    el.setSelectionRange(to, to);
    setCaret(at);
  });

  const choose = (m: Mentionable) => {
    if (!mention) return;
    const next = insertMention(value, mention.start, caret, m.handle);
    pendingCaret.current = next.caret;
    onChange(next.text);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
        setKeyed(true);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        choose(matches[active]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        setDismissed(mention!.start);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onSubmit();
      return;
    }
    // A field of saved words (an agent's role, a task's prompt): Return is a new line.
    if (e.key === "Enter" && !e.shiftKey && !coarse && !multiline && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onSubmit();
    }
  };

  const sync = () => ta.current && setCaret(toText(ta.current.value, ta.current.selectionStart ?? 0));
  const mirror = useRef<HTMLDivElement>(null);
  const segments = useMemo(() => mentionSegments(value, handles), [value, handles]);

  const edit = (el: HTMLTextAreaElement, inputType: string | undefined) => {
    let next = stripPads(el.value);
    let at = toText(el.value, el.selectionStart ?? 0);
    if (next === value && el.value !== shown) {
      // Only a pad went: take the character it stood beside, as the key meant.
      if (inputType === "deleteContentBackward" && at > 0) {
        next = next.slice(0, at - 1) + next.slice(at);
        at -= 1;
      } else if (inputType === "deleteContentForward") next = next.slice(0, at) + next.slice(at + 1);
    }
    if (padMentions(next, handles) !== el.value) pendingCaret.current = at;
    if (next === value) redraw();
    else onChange(next);
    setCaret(at);
    setDismissed(null);
  };

  // Copy and cut carry the text, never the pads.
  const clip = (e: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const el = e.currentTarget;
    const from = toText(el.value, el.selectionStart);
    const to = toText(el.value, el.selectionEnd);
    if (from === to || el.value === value) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", value.slice(from, to));
    if (!cut || disabled) return;
    pendingCaret.current = from;
    onChange(value.slice(0, from) + value.slice(to));
  };
  const hasMention = segments.some((s) => s.mention);

  return (
    <div className="mfield">
      {hasMention && (
        <div ref={mirror} className={`mfield__input mfield__mirror${fieldClass ? ` ${fieldClass}` : ""}`} aria-hidden="true">
          {segments.map((seg, i) =>
            seg.mention ? (
              <Fragment key={i}>
                {PAD_OUT}
                <span className="mention">{PAD_IN + seg.text + PAD_IN}</span>
                {PAD_OUT}
              </Fragment>
            ) : (
              seg.text
            ),
          )}
          {/* A last line break needs something after it to take its height. */}
          {"\u200b"}
        </div>
      )}
      <textarea
        ref={ta}
        className={`mfield__input${fieldClass ? ` ${fieldClass}` : ""}`}
        value={shown}
        {...(maxLength ? { maxLength } : {})}
        rows={1}
        placeholder={placeholder}
        aria-label={label}
        disabled={disabled}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? `${id}-o${active}` : undefined}
        {...(describedBy ? { "aria-describedby": describedBy } : {})}
        enterKeyHint={coarse || multiline ? "enter" : "send"}
        onChange={(e) => edit(e.target, (e.nativeEvent as InputEvent).inputType)}
        onCopy={(e) => clip(e, false)}
        onCut={(e) => clip(e, true)}
        onKeyDown={onKey}
        onScroll={(e) => mirror.current && (mirror.current.scrollTop = e.currentTarget.scrollTop)}
        onKeyUp={sync}
        onClick={sync}
        onSelect={sync}
      />
      {open && (
        <ul className={`mfield__list${listBelow ? " is-below" : ""}${keyed ? " is-keyed" : ""}`} id={`${id}-list`} role="listbox" aria-label="People and agents">
          {matches.map((m, i) => {
            return (
              <li
                key={m.handle}
                id={`${id}-o${i}`}
                role="option"
                aria-selected={i === active}
                className="mfield__option"
                // Keep focus in the field through the whole tap, and pick
                // on the click: picking on pointerdown took the list away
                // under the finger, so on a phone the tap's click landed on
                // whatever sat below and closed the keyboard.
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(m)}
              >
                <Face handle={m.handle} name={m.name} agent={!!m.agent} small />
                <span className="mfield__name">{m.name}</span>
                <span className="mfield__handle">@{m.handle}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});
