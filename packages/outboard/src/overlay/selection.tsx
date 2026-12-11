// Comment on selected words: select text anywhere on the site — with
// a mouse, a long press on a phone, or the keyboard — and a small Comment
// button appears just below the selection's end; it opens the composer with
// the words quoted. ⌘⌥M (Ctrl+Alt+M) does the same, as in a document editor.
// While Commenting with a mouse, a drag that selects words goes straight to
// the composer (pagelayer.tsx); this button covers every other way in.

import { u } from "./scale.js";
import { useEffect, useRef, useState } from "react";
import { siteSelection, startQuoteDraft } from "./pagelayer.js";
import { onPageChange, onTop, page } from "./page.js";
import { host } from "./layers.js";
import { useApp } from "./store.js";
import { CommentAdd } from "./ui/icons.js";

const GAP = 8;
const HEIGHT = 36;

export function SelectionButton() {
  // Not while editing in place: there a selection is part of typing.
  const draftOpen = useApp((s) => !!s.draft?.open || s.mode === "editing");
  const [range, setRange] = useState<Range | null>(null);
  const [ctx, setCtx] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const frame = useRef(0);

  useEffect(() => onPageChange(() => setCtx((v) => v + 1)), []);

  useEffect(() => {
    const { doc, win } = page();
    let pressed = false;
    let timer = 0;
    const read = () => setRange(pressed ? null : siteSelection());
    // Wait for the selection to settle: a drag or a handle is still moving it.
    const onChange = () => {
      clearTimeout(timer);
      timer = window.setTimeout(read, 160);
    };
    const onDown = (e: PointerEvent) => {
      // A press on the overlay (this button among it) keeps the selection.
      if (e.composedPath().includes(host())) return;
      pressed = true;
      setRange(null);
    };
    const onUp = () => {
      pressed = false;
      onChange();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.altKey || e.code !== "KeyM") return;
      const r = siteSelection();
      if (!r) return;
      e.preventDefault();
      startQuoteDraft(r);
    };
    doc.addEventListener("selectionchange", onChange);
    doc.addEventListener("pointerdown", onDown, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", onUp, true);
    win.addEventListener("keydown", onKey, true);
    if (win !== window) window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(timer);
      doc.removeEventListener("selectionchange", onChange);
      doc.removeEventListener("pointerdown", onDown, true);
      doc.removeEventListener("pointerup", onUp, true);
      doc.removeEventListener("pointercancel", onUp, true);
      win.removeEventListener("keydown", onKey, true);
      if (win !== window) window.removeEventListener("keydown", onKey, true);
    };
  }, [ctx]);

  // Follow the words while the page scrolls or reflows.
  useEffect(() => {
    if (!range || draftOpen) return;
    const place = () => {
      frame.current = 0;
      const b = btn.current;
      if (!b) return;
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
      const last = rects[rects.length - 1];
      const first = rects[0];
      if (!last || !first) {
        b.style.visibility = "hidden";
        return;
      }
      const end = onTop(last);
      const start = onTop(first);
      const width = b.offsetWidth || u(112);
      const height = b.offsetHeight || u(HEIGHT);
      // Below the end of the selection, where the system's own menu isn't (iOS
      // shows its callout above); above the start when there's no room below.
      let top = end.bottom + u(GAP);
      if (top + height > window.innerHeight - u(8)) top = start.top - u(GAP) - height;
      const left = Math.min(Math.max(u(8), end.right - width), window.innerWidth - width - u(8));
      b.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
      b.style.visibility = "";
    };
    const schedule = () => {
      if (!frame.current) frame.current = requestAnimationFrame(place);
    };
    place();
    const { win } = page();
    win.addEventListener("scroll", schedule, { capture: true, passive: true });
    win.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      win.removeEventListener("scroll", schedule, { capture: true });
      win.removeEventListener("resize", schedule);
    };
  }, [range, draftOpen, ctx]);

  if (!range || draftOpen) return null;
  return (
    <button
      ref={btn}
      type="button"
      className="selbtn"
      style={{ visibility: "hidden" }}
      aria-label="Comment on selection"
      aria-keyshortcuts="Meta+Alt+M Control+Alt+M"
      // Keep the selection: a press on the button must not clear it.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (startQuoteDraft(range)) setRange(null);
      }}
    >
      <CommentAdd size={16} />
      Comment
    </button>
  );
}
