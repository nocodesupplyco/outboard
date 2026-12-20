// The overlay's small kit: a portal into the shadow root's top layer, a
// placement helper, a pull-down menu (arrow keys, Home/End, type-to-select,
// Escape returns focus to its button), a tooltip that names a control on
// hover or keyboard focus, a modal dialog with its focus trapped, and the
// loading state every panel shares.

import { u } from "../scale.js";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { activeInside, layer, useEscape, useFocusTrap, useOutside } from "../layers.js";
import { Check } from "./icons.js";

export function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, layer());
}

export interface Placement {
  left: number;
  top: number;
  side: "top" | "bottom" | "left" | "right";
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where a box of `w`×`h` goes beside `anchor`, kept 8px inside the viewport, or `pad` inside `bounds` when given. */
export function place(anchor: DOMRect | { left: number; top: number; right: number; bottom: number; width: number; height: number }, w: number, h: number, prefer: Placement["side"] = "bottom", gap = 6, bounds?: Bounds, pad = u(8)): Placement {
  const b = bounds ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  gap = u(gap);
  const fitsBelow = anchor.bottom + gap + h <= b.bottom - pad;
  const fitsAbove = anchor.top - gap - h >= b.top + pad;
  const fitsRight = anchor.right + gap + w <= b.right - pad;
  const fitsLeft = anchor.left - gap - w >= b.left + pad;
  let side = prefer;
  if (side === "bottom" && !fitsBelow && fitsAbove) side = "top";
  else if (side === "top" && !fitsAbove && fitsBelow) side = "bottom";
  else if (side === "right" && !fitsRight) side = fitsLeft ? "left" : fitsBelow ? "bottom" : "top";
  else if (side === "left" && !fitsLeft) side = fitsRight ? "right" : fitsBelow ? "bottom" : "top";
  let left: number;
  let top: number;
  if (side === "bottom" || side === "top") {
    left = anchor.left + anchor.width / 2 - w / 2;
    top = side === "bottom" ? anchor.bottom + gap : anchor.top - gap - h;
  } else {
    top = anchor.top + anchor.height / 2 - h / 2;
    left = side === "right" ? anchor.right + gap : anchor.left - gap - w;
  }
  left = Math.max(b.left + pad, Math.min(left, b.right - pad - w));
  top = Math.max(b.top + pad, Math.min(top, b.bottom - pad - h));
  return { left, top, side };
}

/** How far a floating element kept within a box (the open dock) stays inside its edge. */
const INSET = 6;

/** Measure a floating element after render and place it beside an anchor. */
export function usePlacement(open: boolean, anchor: RefObject<HTMLElement | null> | (() => DOMRect | null), floating: RefObject<HTMLElement | null>, prefer: Placement["side"], align: "center" | "start" | "end" = "center", gap = 6, within?: RefObject<HTMLElement | null>): Placement | null {
  const [pos, setPos] = useState<Placement | null>(null);
  const measure = useCallback(() => {
    const rect = typeof anchor === "function" ? anchor() : (anchor.current?.getBoundingClientRect() ?? null);
    const el = floating.current;
    if (!rect || !el) return;
    const box = within?.current?.getBoundingClientRect();
    const p = box ? place(rect, el.offsetWidth, el.offsetHeight, prefer, gap, box, u(INSET)) : place(rect, el.offsetWidth, el.offsetHeight, prefer, gap);
    if ((p.side === "top" || p.side === "bottom") && align !== "center") {
      const vw = window.innerWidth;
      p.left = align === "start" ? rect.left : rect.right - el.offsetWidth;
      p.left = Math.max(u(8), Math.min(p.left, vw - u(8) - el.offsetWidth));
    }
    setPos((old) => (old && old.left === p.left && old.top === p.top && old.side === p.side ? old : p));
  }, [anchor, floating, prefer, align, gap, within]);
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    measure();
    // Anchors move without resizing (a panel re-docks, a frame scrolls): follow every frame while open.
    let raf = 0;
    const loop = () => {
      measure();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const ro = new ResizeObserver(measure);
    if (floating.current) ro.observe(floating.current);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("outboard-reposition", measure);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("outboard-reposition", measure);
      ro.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, measure]); // eslint-disable-line react-hooks/exhaustive-deps
  return pos;
}

// ---------------------------------------------------------------- Menu

export type MenuItem =
  | { kind?: "item"; label: string; onSelect: () => void; disabled?: boolean; destructive?: boolean; checked?: boolean; hint?: string; /** A datum on the right (a path, a count), in the mono a row's detail wears. */ detail?: string; icon?: ReactNode; lead?: ReactNode; dot?: string; sub?: string }
  | { kind: "separator" }
  | { kind: "label"; label: string }
  /** The upper layer: what you're on and what you do with it, lifted on a card (design-brief §3c). */
  | { kind: "card"; items: MenuItem[] }
  /** What you're on, said rather than chosen: the label above it names it, so it is no choice. */
  | { kind: "status"; label: string; sub?: string; dot?: string };

const flat = (items: MenuItem[]): MenuItem[] => items.flatMap((i) => (i.kind === "card" ? flat(i.items) : [i]));

/** A menu beside `anchor` (its trigger, which focus returns to), or beside `box` when given: the dock's menus line up with the dock. */
export function Menu({ items, open, onClose, anchor, box, gap = 4, prefer = "bottom", align = "end", label, returnFocus }: { items: MenuItem[]; open: boolean; onClose: () => void; anchor: RefObject<HTMLElement | null>; box?: RefObject<HTMLElement | null>; gap?: number; prefer?: Placement["side"]; align?: "center" | "start" | "end"; label: string; returnFocus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = usePlacement(open, box ?? anchor, ref, prefer, align, gap);
  const hasChecks = flat(items).some((i) => (i.kind === undefined || i.kind === "item") && i.checked !== undefined);
  const close = useCallback(() => {
    onClose();
    if (returnFocus !== false) anchor.current?.focus({ preventScroll: true });
  }, [onClose, anchor, returnFocus]);
  useEscape(open, close);
  useOutside([ref, anchor], open, onClose);
  useEffect(() => {
    if (!open) return;
    const t = requestAnimationFrame(() => {
      const first = ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])');
      first?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(t);
  }, [open]);
  if (!open) return null;
  const onKey = (e: React.KeyboardEvent) => {
    const all = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? []);
    const i = all.indexOf(activeInside() as HTMLElement);
    let next: HTMLElement | undefined;
    if (e.key === "ArrowDown") next = all[(i + 1) % all.length];
    else if (e.key === "ArrowUp") next = all[(i - 1 + all.length) % all.length];
    else if (e.key === "Home") next = all[0];
    else if (e.key === "End") next = all[all.length - 1];
    else if (e.key === "Tab") {
      e.preventDefault();
      close();
      return;
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      const k = e.key.toLowerCase();
      next = all.slice(i + 1).concat(all.slice(0, i + 1)).find((el) => el.textContent?.trim().toLowerCase().startsWith(k));
    }
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  return (
    <Portal>
      <div ref={ref} className={`menu${hasChecks ? " menu--checks" : ""}${pos ? ` is-${pos.side}` : ""}`} role="menu" aria-label={label} onKeyDown={onKey} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? "visible" : "hidden" }}>
        {items.map(function row(item, idx): ReactNode {
          if (item.kind === "card")
            return (
              <div key={idx} className="menu__card" role="group">
                {item.items.map(row)}
              </div>
            );
          if (item.kind === "separator") return <div key={idx} className="menu__sep" role="separator" />;
          if (item.kind === "label") return <div key={idx} className="menu__label" role="presentation">{item.label}</div>;
          if (item.kind === "status")
            return (
              <div key={idx} className={`menu__item menu__status${item.sub ? " is-multi" : ""}`} role="presentation">
                {item.dot && <span className="menu__dot" style={{ background: item.dot }} aria-hidden="true" />}
                <span className="menu__text">
                  <span>{item.label}</span>
                  {item.sub && <span className="menu__sub">{item.sub}</span>}
                </span>
              </div>
            );
          const role = item.checked !== undefined ? "menuitemradio" : "menuitem";
          return (
            <div
              key={idx}
              role={role}
              tabIndex={-1}
              aria-disabled={item.disabled || undefined}
              aria-checked={item.checked !== undefined ? item.checked : undefined}
              className={`menu__item${item.sub ? " is-multi" : ""}${item.destructive ? " is-destructive" : ""}${item.disabled ? " is-disabled" : ""}`}
              onClick={() => {
                if (item.disabled) return;
                close();
                item.onSelect();
              }}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !item.disabled) {
                  e.preventDefault();
                  close();
                  item.onSelect();
                }
              }}
            >
              {item.dot && <span className="menu__dot" style={{ background: item.dot }} aria-hidden="true" />}
              {/* An icon that names the item, before its words, as a panel's rows have it. */}
              {item.lead && (
                <span className="menu__lead" aria-hidden="true">
                  {item.lead}
                </span>
              )}
              <span className="menu__text">
                <span>{item.label}</span>
                {item.sub && <span className="menu__sub">{item.sub}</span>}
              </span>
              {/* A shortcut or an icon, last on the right; on the chosen item the check takes its place. */}
              {item.hint && !item.checked && <span className={`menu__hint${item.hint.length <= 3 ? " is-key" : ""}`}>{item.hint}</span>}
              {item.detail && <span className="menu__detail">{item.detail}</span>}
              {item.icon && !item.checked && <span className="menu__icon">{item.icon}</span>}
              {hasChecks && <span className="menu__check">{item.checked ? <Check size={12} /> : null}</span>}
            </div>
          );
        })}
      </div>
    </Portal>
  );
}

// ---------------------------------------------------------------- Tooltip

/** A tooltip shows on focus only when the person tabbed there, not when focus is handed back. */
let tabbed = false;
window.addEventListener("keydown", (e) => (tabbed = e.key === "Tab"), true);
window.addEventListener("pointerdown", () => (tabbed = false), true);

/** Names an icon-only control on hover (after a beat) and on keyboard focus.
 *  The text is also the control's accessible name, so nothing lives only here.
 *  Inside the open dock it stays within the dock, wrapping to its width; elsewhere, within the screen. */
export function Tip({ text, children, prefer = "top" }: { text: string; children: (props: { ref: (el: HTMLElement | null) => void; "aria-label": string; onPointerEnter: () => void; onPointerLeave: () => void; onFocus: (e: React.FocusEvent) => void; onBlur: () => void; onPointerDown: () => void }) => ReactNode; prefer?: Placement["side"] }) {
  const [show, setShow] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(0);
  const dockRef = useRef<HTMLElement | null>(null);
  const [room, setRoom] = useState<number | undefined>(undefined);
  const open = () => {
    // The open dock it sits in, if any; the closed dock is too small to hold a tip, so it uses the screen.
    dockRef.current = anchorRef.current?.closest<HTMLElement>(".dock--open") ?? null;
    setRoom(dockRef.current ? Math.max(0, dockRef.current.getBoundingClientRect().width - u(INSET) * 2) : undefined);
    setShow(true);
  };
  const pos = usePlacement(show, anchorRef, tipRef, prefer, "center", 6, dockRef);
  useEffect(() => () => clearTimeout(timer.current), []);
  const props = {
    ref: (el: HTMLElement | null) => {
      anchorRef.current = el;
    },
    "aria-label": text,
    onPointerEnter: () => {
      clearTimeout(timer.current);
      if (window.matchMedia("(hover: hover)").matches) timer.current = window.setTimeout(open, 450);
    },
    onPointerLeave: () => {
      clearTimeout(timer.current);
      setShow(false);
    },
    onFocus: (e: React.FocusEvent) => {
      if (tabbed && (e.target as HTMLElement).matches(":focus-visible")) open();
    },
    onBlur: () => setShow(false),
    // A press opens what the button opens; its tip never sits over that.
    onPointerDown: () => {
      clearTimeout(timer.current);
      setShow(false);
    },
  };
  return (
    <>
      {children(props)}
      {show && (
        <Portal>
          <div ref={tipRef} className="tip" role="presentation" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? "visible" : "hidden", ...(room !== undefined ? { maxWidth: Math.min(room, u(280)) } : {}) }}>
            {text}
          </div>
        </Portal>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Dialog

export function Dialog({ title, onClose, children, className = "", alert = false, initial, describedBy }: { title: string; onClose: () => void; children: ReactNode; className?: string; alert?: boolean; initial?: RefObject<HTMLElement | null>; describedBy?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useFocusTrap(ref, true, initial);
  useEscape(true, onClose);
  return (
    <Portal>
      <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
        <div ref={ref} className={`dialog ${className}`} role={alert ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby={`${id}-t`} {...(describedBy ? { "aria-describedby": describedBy } : {})} tabIndex={-1}>
          <h2 id={`${id}-t`} className="dialog__title">
            {title}
          </h2>
          {children}
        </div>
      </div>
    </Portal>
  );
}

/** Something still on its way, the same in every panel: the spinner over one line saying what. */
export function Loading({ label }: { label: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}
