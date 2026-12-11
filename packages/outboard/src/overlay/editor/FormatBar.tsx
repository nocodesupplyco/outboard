// The selection toolbar's pieces, shared by the block editor in the
// dock and by Edit mode on the page, so formatting looks and works the same
// wherever words are edited: bold, italic and a link, one tab stop whose
// arrows move along it (APG › Toolbar), and the link's address typed in
// place of the buttons.

import { type RefObject, useState } from "react";
import { BoldIcon, ItalicIcon, LinkIcon } from "../ui/icons.js";

export type RovingProps = { "data-rove": ""; tabIndex: number; onFocus: () => void };

/** The bar as one tab stop: `roving()` once per control, in order, each render. */
export function useRoving(bar: RefObject<HTMLElement | null>, onEscape: () => void, busy = false) {
  const [rove, setRove] = useState(0);
  let slot = 0;
  const roving = (): RovingProps => {
    const n = slot++;
    return { "data-rove": "", tabIndex: n === rove ? 0 : -1, onFocus: () => setRove(n) };
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input")) return;
    const all = Array.from(bar.current?.querySelectorAll<HTMLElement>("[data-rove]") ?? []);
    const i = all.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % all.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + all.length) % all.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = all.length - 1;
    else if (e.key === "Escape" && !busy) {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      setRove(next);
      all[next]!.focus();
    }
  };
  /** Focus the bar's first control (⌥F10, as in a word processor). */
  const enter = (): boolean => {
    const first = bar.current?.querySelector<HTMLElement>("[data-rove]");
    if (!first) return false;
    setRove(0);
    first.focus({ preventScroll: true });
    return true;
  };
  return { roving, onKeyDown, enter, reset: () => setRove(0) };
}

export interface MarkState {
  strong?: boolean;
  em?: boolean;
  link?: boolean;
}

/** Bold, italic and link. */
export function MarkButtons({ marks, roving, onToggle, onLink }: { marks: MarkState; roving: () => RovingProps; onToggle: (mark: "strong" | "em") => void; onLink: () => void }) {
  return (
    <>
      <button type="button" className={`kbe-bar__btn${marks.strong ? " is-on" : ""}`} aria-pressed={!!marks.strong} aria-label="Bold" aria-keyshortcuts="Meta+B" title="Bold  ⌘B" {...roving()} onClick={() => onToggle("strong")}>
        <BoldIcon />
      </button>
      <button type="button" className={`kbe-bar__btn${marks.em ? " is-on" : ""}`} aria-pressed={!!marks.em} aria-label="Italic" aria-keyshortcuts="Meta+I" title="Italic  ⌘I" {...roving()} onClick={() => onToggle("em")}>
        <ItalicIcon />
      </button>
      <button type="button" className={`kbe-bar__btn${marks.link ? " is-on" : ""}`} aria-haspopup="dialog" aria-label={marks.link ? "Edit link" : "Link"} aria-keyshortcuts="Meta+K" title="Link  ⌘K" {...roving()} onClick={onLink}>
        <LinkIcon />
      </button>
    </>
  );
}

/** The link's address, typed where the buttons were. */
export function LinkForm({ href, existing, onChange, onApply, onCancel, onBlur }: { href: string; existing: boolean; onChange: (href: string) => void; onApply: (href: string | null) => void; onCancel: () => void; onBlur?: () => void }) {
  return (
    <form
      className="kbe-bar__link"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(href);
      }}
    >
      <input
        autoFocus
        className="kbe-bar__input"
        type="text"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        inputMode="url"
        enterKeyHint="done"
        placeholder="Paste or type a link"
        aria-label="Link address"
        value={href}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        onBlur={onBlur}
      />
      <button type="submit" className="kbe-bar__btn kbe-bar__text">
        Apply
      </button>
      {existing && (
        <button type="button" className="kbe-bar__btn kbe-bar__text" onClick={() => onApply(null)}>
          Remove link
        </button>
      )}
    </form>
  );
}

/** A typed address as a link: a bare domain gets https, an email mailto. */
export function normalizeHref(raw: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("/") || raw.startsWith("#") || /^(page|route|asset|intent)\./.test(raw)) return raw;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return `mailto:${raw}`;
  return `https://${raw}`;
}
