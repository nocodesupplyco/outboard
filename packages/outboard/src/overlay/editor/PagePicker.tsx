// The page picker in a button's bar: the page icon at the end of the Link
// field opens a search of the site's pages, so a link to a page is picked by
// its title, never typed as `page.signup` or a path. It reads the index every
// panel shares, already in this browser on most opens, so it lists at
// once. A corpus page is linked by its id (`page.signup`, stable if its URL
// changes); any other page by its path. A raw URL is still typed in the field.

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ContentIndex, IndexItem } from "../../server/types.js";
import { useIndex } from "../index-cache.js";
import { useOutside } from "../layers.js";
import { ranked } from "../rank.js";
import { Check, PageIcon } from "../ui/icons.js";
import { Tip } from "../ui/primitives.js";
import { normalizeHref } from "./FormatBar.js";

/** A page as the picker lists it: its title, its path, and what a pick writes. */
interface PickRow {
  id: string;
  title: string;
  path: string;
  target: string;
}

/** The site's pages, each with the target a button links it by. */
export function pageTargets(index: ContentIndex | null): PickRow[] {
  if (!index) return [];
  const byPath = new Map<string, string>();
  // A page entry's file is `pages/<slug>`, its id `page.<slug>`.
  for (const it of index.corpus?.items ?? []) if (it.kind === "entry" && it.path && it.id.startsWith("pages/")) byPath.set(it.path, `page.${it.id.slice("pages/".length)}`);
  return index.pages.map((p: IndexItem) => {
    const path = p.path ?? p.id;
    return { id: path, title: p.title || path, path, target: byPath.get(path) ?? path };
  });
}

export function PagePicker({ current, onPick, onClose, toggle }: { current: string; onPick: (target: string) => void; onClose: () => void; toggle: React.RefObject<HTMLElement | null> }) {
  const index = useIndex();
  const all = useMemo(() => pageTargets(index), [index]);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const rows = useMemo(() => ranked(all, q, 40), [all, q]);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  useOutside([box, toggle], true, onClose);

  // The current page first in view: its row is the one a reopen lands on.
  useEffect(() => {
    if (q) return setActive(0);
    const i = rows.findIndex((r) => r.target === current || r.path === current);
    setActive(i < 0 ? 0 : i);
  }, [q, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // The active row into view within the list only: the panel and page behind it stay where they are.
    const l = list.current;
    const row = l?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    if (!l || !row) return;
    if (row.offsetTop < l.scrollTop) l.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > l.scrollTop + l.clientHeight) l.scrollTop = row.offsetTop + row.offsetHeight - l.clientHeight;
  }, [active]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // The bar's own Enter and Escape (back to the words) wait until the picker is closed.
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const r = rows[active];
      if (r) onPick(r.target);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div ref={box} className="kbe-pages" role="dialog" aria-label="Choose a page" onKeyDown={onKeyDown}>
      <input
        className="kbe-bar__input kbe-pages__q"
        placeholder="Search pages"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-activedescendant={rows[active] ? `${id}-${active}` : undefined}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
      />
      <div ref={list} id={`${id}-list`} className="kbe-pages__list" role="listbox" aria-label="Pages">
        {rows.map((r, i) => {
          const on = r.target === current || r.path === current;
          return (
            <div
              key={r.id}
              id={`${id}-${i}`}
              data-i={i}
              role="option"
              aria-selected={i === active}
              className={`kbe-menu__item kbe-pages__item${i === active ? " is-active" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => onPick(r.target)}
            >
              <span className="kbe-pages__text">
                <span className="kbe-pages__title">{r.title}</span>
                <span className="kbe-pages__path">{r.path}</span>
              </span>
              {on && <Check size={14} />}
            </div>
          );
        })}
        {!rows.length && <div className="kbe-pages__none">{index ? (q ? "No pages match" : "No pages yet") : "Reading the site’s pages…"}</div>}
      </div>
    </div>
  );
}


/** A button's Link field: a URL or path typed, or a page picked by the page icon at its end. */
export function LinkField({ id, value, onChange, inputRef, onPicked, label = "Link", placeholder = "/pricing or a page" }: { id: string; value: string; onChange: (target: string) => void; inputRef?: React.RefObject<HTMLInputElement | null>; onPicked?: (target: string) => void; label?: string; placeholder?: string }) {
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const back = () => input.current?.focus({ preventScroll: true });
  return (
    <div className="kbe-field kbe-field--link">
      <label className="kbe-field__label" htmlFor={id}>
        {label}
      </label>
      <span className="kbe-link">
        <input ref={input} id={id} className="kbe-bar__input kbe-link__input" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value.trim())} onBlur={(e) => e.target.value.trim() && onChange(normalizeHref(e.target.value.trim()))} autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" enterKeyHint="done" />
        <Tip text="Choose a page">
          {(tip) => (
            <button {...tip} ref={btn} type="button" className="kbe-link__pages" aria-label="Choose a page" aria-haspopup="dialog" aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((o) => !o)}>
              <PageIcon />
            </button>
          )}
        </Tip>
      </span>
      {open && (
        <PagePicker
          current={value}
          toggle={btn}
          onClose={() => {
            setOpen(false);
            back();
          }}
          onPick={(target) => {
            setOpen(false);
            onChange(target);
            onPicked?.(target);
            back();
          }}
        />
      )}
    </div>
  );
}
