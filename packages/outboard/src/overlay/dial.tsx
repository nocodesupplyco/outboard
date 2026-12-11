// The Dial (themes): the dock as a ring. The mode sits in the middle — a tap
// turns it on and off, its small arrow lists the modes — and the view and the
// tools sit round it in wedges, split by thin lines, each filling when it is
// hovered or open, in the order every theme keeps (the view first, then
// Chat, Content, Search, Inbox, Settings). The release isn't on the ring: a
// slim bar across the top of the window says which it is and what state it's
// in, and the window is outlined in its colour (dock.tsx › ReleaseShape,
// ReleaseOutline). Pinned in a corner, or dragged anywhere, where it settles
// with a small bounce.

import { useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { panelOf, setPrefs } from "./actions.js";
import { beginDrag, useDockVars } from "./dock.js";
import { isCompact, useViewport } from "./layers.js";
import { shortcutOf, usePill } from "./panel-registry.js";
import { FoldedTools, PanelTool, Pill, ViewMenu } from "./pill.js";
import { u } from "./scale.js";
import { useApp } from "./store.js";
import { useThemeSettings } from "./themes/index.js";

/** The dial's size and how many wedges it has room for, in the design's px. */
export const DIAL = 116;
const MOST = 7;
/** A phone's dial: tucked into the corner with part of it past the window's edge, small enough to leave the page
 *  alone — the view, two tools and ⋯ on the arc that shows, from low on its left, over the top, to just
 *  past it on the right, each wedge still 44px along its middle. */
const TUCK = { size: 156, out: 40, from: -116, to: 26, most: 4, inner: 30 };

/** One wedge of the ring as a clip path, in the dial's own box: from `a0` to `a1` degrees, clockwise from the top. */
function wedge(size: number, outer: number, inner: number, a0: number, a1: number): string {
  const c = size / 2;
  const pt = (r: number, a: number) => {
    const t = ((a - 90) * Math.PI) / 180;
    return `${(c + r * Math.cos(t)).toFixed(2)} ${(c + r * Math.sin(t)).toFixed(2)}`;
  };
  const large = a1 - a0 > 180 ? 1 : 0;
  return `path("M ${pt(outer, a0)} A ${outer} ${outer} 0 ${large} 1 ${pt(outer, a1)} L ${pt(inner, a1)} A ${inner} ${inner} 0 ${large} 0 ${pt(inner, a0)} Z")`;
}

/** Where the dial stands: its box's left and top, in the window. Tucked (a phone), part of the box is past the window's corner. */
export function useDialBox(): { left: number; top: number; size: number; tucked: boolean } {
  const vp = useViewport();
  const set = useThemeSettings();
  const at = useApp((s) => s.prefs.dialAt);
  const compact = isCompact(vp);
  if (compact) {
    const size = u(TUCK.size);
    return { left: vp.w - size + u(TUCK.out), top: vp.h - size + u(TUCK.out), size, tucked: true };
  }
  const size = u(DIAL);
  const inset = u(14);
  const bottom = vp.h - inset - size;
  if (set.placement === "free" && at) {
    const left = Math.round(Math.max(inset, Math.min(vp.w - inset - size, at.x * vp.w - size / 2)));
    const top = Math.round(Math.max(u(48), Math.min(bottom, at.y * vp.h - size / 2)));
    return { left, top, size, tucked: false };
  }
  return { left: set.corner === "left" ? inset : vp.w - inset - size, top: bottom, size, tucked: false };
}

export function Dial() {
  const vars = useDockVars();
  const compact = isCompact(useViewport());
  const set = useThemeSettings();
  const box = useDialBox();
  const free = !box.tucked && set.placement === "free";
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const view = useApp((s) => s.view);
  const open = sidebarOpen ? panelOf(view) : null;
  const { shown, over } = usePill(compact);
  // The view, then the tools; past the ring's room, the rest behind ⋯.
  const tucked = box.tucked;
  const room = (tucked ? TUCK.most : MOST) - 1;
  const tools = shown.length > room ? shown.slice(0, room - 1) : shown;
  const folded = [...(shown.length > room ? shown.slice(room - 1) : []), ...over];
  const n = 1 + tools.length + (folded.length > 0 ? 1 : 0);
  const size = box.size;
  const outer = size / 2 - u(2);
  const inner = u(tucked ? TUCK.inner : 26);
  // Round the whole ring from the top; tucked, along the arc that shows, first wedge lowest.
  const step = tucked ? (TUCK.to - TUCK.from) / Math.max(1, n - 1) : 360 / n;
  const first = tucked ? TUCK.from : 0;
  const mid = (outer + inner) / 2;
  const slot = (i: number): CSSProperties => {
    const a = first + i * step;
    const t = ((a - 90) * Math.PI) / 180;
    return { "--clip": wedge(size, outer, inner, a - step / 2, a + step / 2), "--x": `${(mid * Math.cos(t)).toFixed(1)}px`, "--y": `${(mid * Math.sin(t)).toFixed(1)}px` } as CSSProperties;
  };
  const lines = tucked ? n + 1 : n;
  const row = useRef<HTMLDivElement>(null);

  // ------------------------------------------------ dragged anywhere
  const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
  const [settling, setSettling] = useState(false);
  const moved = useRef(false);
  const start = (e: RPointerEvent) => {
    if (!free || e.button !== 0) return;
    const sx = e.clientX;
    const sy = e.clientY;
    moved.current = false;
    let end: (() => void) | null = null;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!end && Math.hypot(dx, dy) < u(6)) return;
      if (!end) {
        end = beginDrag("grabbing");
        moved.current = true;
        setSettling(false);
      }
      setDrag({ left: box.left + dx, top: box.top + dy });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!end) return;
      end();
      const cx = box.left + ev.clientX - sx + size / 2;
      const cy = box.top + ev.clientY - sy + size / 2;
      setSettling(true);
      setDrag(null);
      setPrefs({ dialAt: { x: Math.min(1, Math.max(0, cx / window.innerWidth)), y: Math.min(1, Math.max(0, cy / window.innerHeight)) } });
      window.setTimeout(() => setSettling(false), 500);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  // A drag that moved isn't a press of whatever it started on.
  const swallow = (e: React.MouseEvent) => {
    if (!moved.current) return;
    moved.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  const at = drag ?? box;
  return (
    <div
      ref={row}
      className={`dock dial${tucked ? " dial--tucked" : ""}${free ? " is-free" : ""}${drag ? " is-dragging" : ""}${settling ? " is-settling" : ""}`}
      style={{ ...vars, left: at.left, top: at.top, width: size, height: size } as CSSProperties}
      onPointerDownCapture={start}
      onClickCapture={swallow}
      role="group"
      aria-label="Outboard"
    >
      <div className="dial__ring" role="toolbar" aria-label="Tools">
        <div className="dial__slot" style={slot(0)}>
          <ViewMenu side="top" />
        </div>
        {tools.map(({ panel: p, label }, i) => (
          <div key={p.id} className="dial__slot" style={slot(i + 1)}>
            <PanelTool panel={p} label={label} open={open === p.id} shortcut={shortcutOf(p)} labelled={false} />
          </div>
        ))}
        {folded.length > 0 && (
          <div className="dial__slot" style={slot(n - 1)}>
            <FoldedTools tools={folded} open={open} row={row} keyOf={shortcutOf} side="top" />
          </div>
        )}
        <svg className="dial__lines" viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          {Array.from({ length: lines }, (_, i) => {
            const t = ((first + i * step - step / 2 - 90) * Math.PI) / 180;
            const c = size / 2;
            return <line key={i} x1={c + inner * Math.cos(t)} y1={c + inner * Math.sin(t)} x2={c + outer * Math.cos(t)} y2={c + outer * Math.sin(t)} />;
          })}
        </svg>
      </div>
      <div className="dial__core" style={{ width: inner * 2 - u(4), height: inner * 2 - u(4) }}>
        <Pill part="mode" />
      </div>
    </div>
  );
}
