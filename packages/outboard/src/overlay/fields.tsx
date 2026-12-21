// An entry's fields in the content editor: each edits as what it
// is. Text grows with its words; a number, a date and a choice are the
// platform's own controls; true or false is a switch; a list — tags, or
// references to other entries — is a token field: its items as tokens you
// take out, a box to add one, and suggestions drawn from what it can hold
// (HIG › Token fields, Pickers, Toggles).

import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import type { EntryField, IndexItem } from "../server/types.js";
import { useIndex } from "./index-cache.js";
import { ChevronDown, Close } from "./ui/icons.js";
import { Menu } from "./ui/primitives.js";

/** A textarea that grows with its text (or a one-line field that wraps;
 *  with `breaks`, Shift+Return still makes a soft return, as on the page). */
export function AutoText({ value, onChange, className, placeholder, label, disabled, single, breaks, mono, inputRef }: { value: string; onChange: (v: string) => void; className: string; placeholder?: string; label: string; disabled?: boolean; single?: boolean; breaks?: boolean; mono?: boolean; inputRef?: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null> }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={(el) => {
        ref.current = el;
        if (inputRef) (inputRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = el;
      }}
      className={`ed__text ${className}${mono ? " ed__text--prose" : ""}`}
      value={value}
      rows={1}
      placeholder={placeholder}
      aria-label={label}
      disabled={disabled}
      spellCheck
      onChange={(e) => onChange(single && !breaks ? e.target.value.replace(/\n/g, " ") : e.target.value)}
      onKeyDown={(e) => {
        if (single && e.key === "Enter" && !(breaks && e.shiftKey)) e.preventDefault();
      }}
    />
  );
}

/** An on/off switch, as iOS draws one: the track in the accent when on. */
export function Switch({ on, onChange, labelledBy, disabled }: { on: boolean; onChange: (on: boolean) => void; labelledBy: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-labelledby={labelledBy} className={`switch${on ? " is-on" : ""}`} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="switch__knob" aria-hidden="true" />
    </button>
  );
}

/** A field that opens a menu of choices: the dock's own menu, its
 *  button drawn like a text field with a chevron. */
export function SelectField<T extends string>({ label, labelId, value, options, onChange, disabled, placeholder }: { label: string; labelId: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const current = options.find((o) => o.id === value);
  return (
    <>
      <button ref={btn} type="button" className="input set__select" aria-haspopup="menu" aria-expanded={open} aria-labelledby={labelId} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        <span className={`set__select-value${current ? "" : " is-empty"}`}>{current?.label ?? placeholder ?? "Choose"}</span>
        <ChevronDown />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} prefer="bottom" align="start" label={label} returnFocus items={options.map((o) => ({ label: o.label, checked: o.id === value, onSelect: () => onChange(o.id) }))} />
    </>
  );
}

/** One thing a list or a reference can hold: the value saved, and how it reads. */
interface Choice {
  value: string;
  label: string;
  detail?: string;
}

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** What a reference field can name, from the site's index: a collection's entries, the assets or the claims. */
function useChoices(f: EntryField, self?: string): Choice[] | null {
  const index = useIndex();
  return useMemo(() => {
    const kind = f.kind === "list" ? f.of : f.kind;
    if (kind === "choice") return (f.options ?? []).map((o) => ({ value: o, label: o }));
    if (kind !== "entry" && kind !== "asset" && kind !== "claim") return null;
    const items: IndexItem[] = index?.corpus?.items ?? [];
    if (kind === "entry") {
      const prefix = f.collection ? `${f.collection}/` : "";
      return items
        // An entry doesn't relate to itself.
        .filter((i) => i.kind === "entry" && i.id.startsWith(prefix) && i.id !== self)
        .map((i) => ({ value: f.refs === "slug" && prefix ? i.id.slice(prefix.length) : i.id, label: i.title, ...(i.path ? { detail: i.path } : {}) }));
    }
    return items.filter((i) => i.kind === kind).map((i) => ({ value: i.id, label: i.title, ...(kind === "claim" && i.detail ? { detail: i.detail } : {}) }));
  }, [index, f.kind, f.of, f.collection, f.refs, f.options, self]);
}

/** A token field (HIG › Token fields): the items as tokens with a remove
 *  button, a box that adds one, and suggestions under it while it has focus. */
function Tokens({ f, items, onItems, disabled, max, labelId, self }: { f: EntryField; items: string[]; onItems: (items: string[]) => void; disabled: boolean; max?: number; labelId: string; self?: string }) {
  const choices = useChoices(f, self);
  const free = choices === null;
  const [q, setQ] = useState("");
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const named = useMemo(() => new Map((choices ?? []).map((c) => [c.value, c])), [choices]);
  const suggestions = useMemo(() => {
    const pool: Choice[] = choices ?? (f.suggest ?? []).map((s) => ({ value: s, label: s }));
    const needle = fold(q.trim());
    return pool.filter((c) => !items.includes(c.value) && (!needle || fold(`${c.label} ${c.value}`).includes(needle))).slice(0, 8);
  }, [choices, f.suggest, items, q]);
  useEffect(() => setActive(0), [q]);
  const full = max !== undefined && items.length >= max;
  const add = (value: string) => {
    const v = value.trim();
    if (!v || items.includes(v)) return;
    onItems(max === 1 ? [v] : [...items, v]);
    setQ("");
  };
  const showing = focused && !disabled && !full && suggestions.length > 0;
  // The suggestions open under the box: bring them into view where the panel is short (a phone).
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (showing) list.current?.scrollIntoView({ block: "nearest" });
  }, [showing]);
  return (
    <div className="tokens-wrap">
      <div className={`tokens${disabled ? " is-disabled" : ""}`} onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.current?.focus(); } }}>
        {items.map((v) => {
          const c = named.get(v);
          const label = c?.label ?? v;
          return (
            <span key={v} className={`token${c || free ? "" : " is-unknown"}`} title={c && c.label !== v ? v : undefined}>
              <span className="token__label">{label}</span>
              {!disabled && (
                <button type="button" className="token__remove" aria-label={`Remove ${label}`} onClick={() => onItems(items.filter((x) => x !== v))}>
                  <Close size={11} />
                </button>
              )}
            </span>
          );
        })}
        {!full && (
          <input
            ref={input}
            className="tokens__input"
            value={q}
            disabled={disabled}
            aria-labelledby={labelId}
            role="combobox"
            aria-expanded={showing}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={showing ? `${listId}-${active}` : undefined}
            placeholder={items.length ? "" : free ? (f.required ? "Required: type and press Return" : "Type and press Return") : f.required ? "Required: choose" : "Choose"}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              // Words typed into a free list and left there are an item, not lost.
              if (free && q.trim()) add(q);
            }}
            onChange={(e) => {
              const v = e.target.value;
              // A comma ends a free item, as in most tag fields.
              if (free && v.includes(",")) {
                const parts = v.split(",");
                const done = parts.slice(0, -1).map((p) => p.trim()).filter((p) => p && !items.includes(p));
                if (done.length) onItems([...items, ...new Set(done)]);
                setQ(parts[parts.length - 1]!.trimStart());
              } else setQ(v);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && showing) {
                e.preventDefault();
                setActive((a) => (a + 1) % suggestions.length);
              } else if (e.key === "ArrowUp" && showing) {
                e.preventDefault();
                setActive((a) => (a - 1 + suggestions.length) % suggestions.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                const pick = showing ? suggestions[active] : undefined;
                if (pick && (!free || q.trim() === "" || fold(pick.label).startsWith(fold(q.trim())))) add(pick.value);
                else if (free) add(q);
              } else if (e.key === "Backspace" && q === "" && items.length) {
                onItems(items.slice(0, -1));
              } else if (e.key === "Escape" && (q || showing)) {
                e.stopPropagation();
                setQ("");
                input.current?.blur();
              }
            }}
          />
        )}
      </div>
      {showing && (
        <ul ref={list} className="tokens__list" id={listId} role="listbox" aria-labelledby={labelId}>
          {suggestions.map((c, i) => (
            <li
              key={c.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`tokens__option${i === active ? " is-active" : ""}`}
              onPointerDown={(e) => {
                // Keep the box's focus, so the list stays for the next pick.
                e.preventDefault();
                add(c.value);
              }}
              onPointerEnter={() => setActive(i)}
            >
              <span className="tokens__option-label">{c.label}</span>
              {c.detail && <span className="tokens__option-detail">{c.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One field, drawn as what it is. */
/** Pictures uploaded here, by the address they'll have: shown from the device until the site's build serves them. */
const uploadedHere = new Map<string, string>();
const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/gif";

/** A picture by its address: shown, and replaced by an upload or taken out (HIG › Image wells). */
function ImageField({ f, onChange, disabled, onImage, label, help, labelId }: { f: EntryField; onChange: (f: EntryField) => void; disabled: boolean; onImage: (file: File) => Promise<string>; label: React.ReactNode; help: React.ReactNode; labelId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const src = busy ?? (f.value ? (uploadedHere.get(f.value) ?? f.value) : null);
  const pick = async (file: File) => {
    const local = URL.createObjectURL(file);
    setBusy(local);
    setError(null);
    try {
      const address = await onImage(file);
      uploadedHere.set(address, local);
      onChange({ ...f, value: address });
    } catch (err) {
      URL.revokeObjectURL(local);
      setError(err instanceof Error ? err.message : "Couldn’t upload the picture.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="ed__field" role="group" aria-labelledby={labelId}>
      {label}
      <div className={`ed__stage ed__stage--field${busy ? " is-busy" : ""}`}>{src && broken !== src ? <img src={src} alt="" decoding="async" onError={() => setBroken(src)} /> : <span className="ed__help">{src ? "This picture isn’t on the site yet" : "No picture"}</span>}</div>
      <div className="ed__asset ed__asset--field">
        <span className="ed__facts">{f.value}</span>
        <span className="ed__actions">
          {f.value && !busy && (
            <button type="button" className="btn btn--mini" disabled={disabled} onClick={() => onChange({ ...f, value: "" })}>
              Remove
            </button>
          )}
          <button type="button" className="btn btn--mini" disabled={disabled || !!busy} onClick={() => input.current?.click()}>
            {busy ? "Uploading…" : f.value ? "Replace…" : "Upload…"}
          </button>
        </span>
        <input
          ref={input}
          type="file"
          accept={PICTURE_TYPES}
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void pick(file);
          }}
        />
      </div>
      {error && <span className="ed__help ed__help--error" role="alert">{error}</span>}
      {help}
    </div>
  );
}

function Field({ f, onChange, disabled, self, onImage }: { f: EntryField; onChange: (f: EntryField) => void; disabled: boolean; self?: string; onImage?: (file: File) => Promise<string> }) {
  const labelId = useId();
  const set = (value: string) => onChange({ ...f, value });
  const help = f.description ? <span className="ed__help">{f.description}</span> : null;
  const label = <span className="ed__label" id={labelId}>{f.label}</span>;
  if (!f.editable) {
    return (
      <div className="ed__field">
        {label}
        <span className="ed__fixed">{f.value || "—"}</span>
      </div>
    );
  }
  if (f.kind === "image" && onImage) return <ImageField f={f} onChange={onChange} disabled={disabled} onImage={onImage} label={label} help={help} labelId={labelId} />;
  switch (f.kind) {
    case "boolean":
      return (
        <div className="ed__field ed__field--switch">
          {label}
          <Switch on={f.value === "true"} onChange={(on) => set(on ? "true" : "false")} labelledBy={labelId} disabled={disabled} />
          {help}
        </div>
      );
    case "number":
    case "date":
      return (
        <label className="ed__field">
          {label}
          <input className="input ed__control" type={f.kind === "date" ? "date" : "text"} inputMode={f.kind === "number" ? "decimal" : undefined} value={f.value} onChange={(e) => set(e.target.value)} disabled={disabled} required={f.required} placeholder={f.required ? "Required" : undefined} />
          {help}
        </label>
      );
    case "choice": {
      const options = [...(f.required ? [] : [{ id: "", label: "None" }]), ...(f.options ?? []).map((o) => ({ id: o, label: o }))];
      if (f.value && !f.options?.includes(f.value)) options.push({ id: f.value, label: f.value });
      return (
        <div className="ed__field">
          {label}
          <div className="ed__control">
            <SelectField label={f.label} labelId={labelId} value={f.value} options={options} onChange={set} disabled={disabled} placeholder={f.required ? "Required: choose" : "None"} />
          </div>
          {help}
        </div>
      );
    }
    case "list":
    case "entry":
    case "asset":
    case "claim": {
      const items = f.kind === "list" ? (f.items ?? []) : f.value ? [f.value] : [];
      return (
        <div className="ed__field">
          {label}
          <Tokens f={f} self={self} items={items} max={f.kind === "list" ? undefined : 1} labelId={labelId} disabled={disabled} onItems={(next) => onChange(f.kind === "list" ? { ...f, items: next, value: next.join(", ") } : { ...f, value: next[0] ?? "" })} />
          {help}
        </div>
      );
    }
    default:
      return (
        <label className="ed__field">
          {label}
          <AutoText className="ed__input" value={f.value} single={!f.long} breaks onChange={set} label={f.label} disabled={disabled} placeholder={f.required ? "Required" : undefined} />
          {help}
        </label>
      );
  }
}

/** An entry's fields, each as what it is, a heading over each group's first.
 *  `extra` sits before the field at `extraBefore`, or after the last. */
export function Fields({ fields, onChange, disabled, self, onImage, extra, extraBefore }: { fields: EntryField[]; onChange: (f: EntryField[]) => void; disabled: boolean; self?: string; onImage?: (file: File) => Promise<string>; extra?: React.ReactNode; extraBefore?: string }) {
  const at = extra ? fields.findIndex((f) => f.path === extraBefore) : -1;
  return (
    <div className="ed__fields">
      {fields.map((f, i) => (
        <Fragment key={f.path}>
          {i === at && extra}
          {f.group && f.group !== fields[i - 1]?.group && <h3 className="ed__group">{f.group}</h3>}
          <Field f={f} self={self} disabled={disabled} onImage={onImage} onChange={(next) => onChange(fields.map((x, j) => (j === i ? next : x)))} />
        </Fragment>
      ))}
      {at === -1 && extra}
    </div>
  );
}
