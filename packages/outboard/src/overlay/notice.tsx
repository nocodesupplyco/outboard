// What just happened, in the dock: a lifted card of its own at the
// top of the dock's shell, above the release row, so it reads where the eye
// already is and as a bar apart from it. A check in a green circle
// says it went through, an info mark in a red one that it didn't, and in a
// plain one a hint that claims neither; the card is
// the same either way. A confirmation stays a good while and empties a ring
// round its ✕ as it goes (a problem's ✕ keeps the ring, standing full) — held while the pointer or focus is on it, or the
// tab is away — and the ✕ takes it at once; a problem stays until it is
// dismissed or replaced.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type FlashTone, store, useApp } from "./store.js";
import { Check, Close, Info } from "./ui/icons.js";
import { Tip } from "./ui/primitives.js";
import { publishLabel, publishProgress, type Publishing } from "./publishing.js";

/** How long a confirmation shows untouched: long enough to read twice. */
export const NOTICE_LIFE = 6000;

export function DockNotice() {
  const flash = useApp((s) => s.flash);
  const notice = useApp((s) => s.notice);
  const publishing = useApp((s) => s.publishing);
  if (notice) return <NoticeRow key={`n:${notice}`} text={notice} error onClose={() => store.set({ notice: null })} />;
  if (publishing && !publishing.hidden) return <PublishingRow p={publishing} />;
  if (!flash.text) return null;
  return <NoticeRow key={`f:${flash.id}`} text={flash.text} life={NOTICE_LIFE} tone={flash.tone ?? "done"} onClose={() => store.get().flash.id === flash.id && store.set({ flash: { text: "", id: flash.id } })} />;
}

function NoticeRow({ text, life, error = false, tone = error ? "problem" : "done", onClose }: { text: string; life?: number; error?: boolean; tone?: FlashTone; onClose: () => void }) {
  const [held, setHeld] = useState(false);
  const [away, setAway] = useState(document.hidden);
  // One line; a longer message opens in full on a tap, and stays while open.
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  const paused = held || away || open;
  const left = useRef(life ?? 0);
  const done = useRef(onClose);
  done.current = onClose;
  useEffect(() => {
    const on = () => setAway(document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  // The time left runs only while nothing holds it; the ring's animation pauses with it.
  useEffect(() => {
    if (!life || paused) return;
    const from = performance.now();
    const t = window.setTimeout(() => done.current(), left.current);
    return () => {
      window.clearTimeout(t);
      left.current = Math.max(0, left.current - (performance.now() - from));
    };
  }, [life, paused]);
  return (
    <div
      className={`dock__notice${tone === "problem" ? " is-error" : tone === "info" ? " is-info" : ""}${paused ? " is-held" : ""}${open ? " is-open" : ""}${long ? " is-long" : ""}`}
      role={error ? "alert" : "status"}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="dock__notice-mark" aria-hidden="true">
        {tone === "done" ? <Check size={10} /> : <Info size={12} />}
      </span>
      <p
        ref={textRef}
        className="dock__notice-t"
        {...(long || open
          ? {
              role: "button",
              tabIndex: 0,
              "aria-expanded": open,
              onClick: () => setOpen((o) => !o),
              onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen((o) => !o)),
            }
          : {})}
      >
        {text}
      </p>
      <span className="dock__notice-end">
        <svg className="ring" viewBox="0 0 24 24" aria-hidden="true" style={life ? ({ "--life": `${life}ms` } as React.CSSProperties) : undefined}>
          <circle className="ring__track" cx="12" cy="12" r="11" />
          {life ? <circle className="ring__left" cx="12" cy="12" r="11" pathLength={100} /> : null}
        </svg>
        <Tip text="Dismiss">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn dock__notice-x" onClick={onClose}>
              <Close size={11} />
            </button>
          )}
        </Tip>
      </span>
    </div>
  );
}

/** A publish on its way: the same card, a spinner where the mark
 *  goes, the step it's on, and a bar along its foot that fills as it goes —
 *  measured, on a hosted site, against how long the last build took. Its ✕
 *  hides it; the publish goes on and says when it's done. */
function PublishingRow({ p }: { p: Publishing }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, []);
  const fraction = publishProgress(p, now);
  const pct = Math.round(fraction * 100);
  const label = publishLabel(p);
  return (
    <div className="dock__notice is-progress" role="status" aria-label={`Publishing “${p.name}”: ${label}`}>
      <span className="dock__notice-mark" aria-hidden="true">
        <span className="spinner" />
      </span>
      <p className="dock__notice-t">
        <span className="dock__notice-step">{label}…</span>
      </p>
      <span className="dock__notice-pct" aria-hidden="true">
        {pct}%
      </span>
      <span className="dock__notice-end">
        <Tip text="Hide">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn dock__notice-x" onClick={() => store.set({ publishing: { ...p, hidden: true } })}>
              <Close size={11} />
            </button>
          )}
        </Tip>
      </span>
      <span className="dock__notice-bar" role="progressbar" aria-label="Publishing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span style={{ transform: `scaleX(${fraction})` }} />
      </span>
    </div>
  );
}
