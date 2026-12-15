// Device preview, the stage around the frame (device.ts holds the
// arithmetic, app.tsx the frame itself). Above the frame, a size bar: the
// device, a pop-up of common ones, the width and height, the zoom. On a
// desktop: a phone-sized frame on a quiet backdrop, shrunk to fit when it
// must; its left, right and bottom edges drag it out to a larger phone or a
// tablet. On a phone: a desktop-sized frame shrunk to fit; two fingers
// pinch it closer, one drags it around once it is larger than the screen
// (and scrolls its page past the frame's edge), a double tap goes between
// fit and full size, and the zoom fits it again. Taps reach the page, so
// links, pins and Edit mode work as they do anywhere.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { useApp } from "./store.js";
import { backToCanvas, setPreview, showDevice } from "./actions.js";
import { beginDrag } from "./dock.js";
import { clampCamera, clampSize, DESKTOP_PRESETS, fitCamera, framePlacement, MAX_ZOOM, pannable, panBy, PHONE_PRESETS, PHONE_TOP, phoneZoom, presetOf, zoomAt, type Camera, type Device, type Preview, type Size, type Stage } from "./device.js";
import { onPageChange, page } from "./page.js";
import { prefersReducedMotion } from "./layers.js";
import { ArrowLeft, ChevronDown, Close, Reload } from "./ui/icons.js";
import { Menu, Tip, type MenuItem } from "./ui/primitives.js";

/** The gap between a phone frame's edge and its resize handle's bar. */
const HANDLE_GAP = 8;

export function DeviceStage({ preview, stage, bottom, frame }: { preview: Preview; stage: Stage; bottom: number; frame: HTMLIFrameElement | null }) {
  return preview.device === "phone" ? <PhoneStage preview={preview} stage={stage} bottom={bottom} frame={frame} /> : <DesktopStage preview={preview} stage={stage} bottom={bottom} frame={frame} />;
}

// ------------------------------------------------------------ the size bar
// Above the frame, as a browser's device toolbar has it: the device, a
// pop-up of common ones, then the width and height, each typed (Return or
// leaving the field sets it, Escape puts it back, ↑ ↓ step by 1, 10 with
// Shift), and how much the frame is shrunk to fit when it is.

/** One dimension, typed. */
function SizeField({ label, value, onCommit }: { label: string; value: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = Number.parseInt(draft, 10);
    setDraft(null);
    if (Number.isFinite(v) && v !== value) onCommit(v);
  };
  return (
    <input
      className="stage__num"
      type="text"
      inputMode="numeric"
      aria-label={label}
      value={draft ?? String(value)}
      size={4}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.currentTarget.value.replace(/[^0-9]/g, "").slice(0, 4))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          e.currentTarget.select();
        } else if (e.key === "Escape" && draft !== null) {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          setDraft(null);
          onCommit((draft !== null ? Number.parseInt(draft, 10) || value : value) + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
        }
      }}
    />
  );
}

function SizeBar({ device, size, zoom, top, centre, onSize, onFit, typed, frame }: { device: Device; size: Size; zoom: number; top: number; centre: number; onSize: (s: Size) => void; onFit?: (() => void) | undefined; typed: boolean; frame: HTMLIFrameElement | null }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const preset = presetOf(size, device);
  const presets = device === "phone" ? PHONE_PRESETS : DESKTOP_PRESETS;
  const items: MenuItem[] = presets.map((p) => ({ label: p.name, sub: `${p.width} × ${p.height}`, checked: p === preset, onSelect: () => onSize(p) }));
  if (device === "phone") items.splice(5, 0, { kind: "separator" });
  if (!preset) items.unshift({ kind: "status", label: "Custom", sub: `${size.width} × ${size.height}` }, { kind: "separator" });
  const percent = Math.round(zoom * 100);
  return (
    <div className="stage__bar" style={{ left: centre, top }} role="group" aria-label="Preview size">
      <button ref={btn} type="button" className="stage__preset" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{preset?.name ?? "Custom"}</span>
        <ChevronDown size={12} />
      </button>
      {typed ? (
        <span className="stage__dims">
          <SizeField label="Width" value={size.width} onCommit={(width) => onSize({ width, height: size.height })} />
          <span aria-hidden="true">×</span>
          <SizeField label="Height" value={size.height} onCommit={(height) => onSize({ width: size.width, height })} />
        </span>
      ) : (
        <span className="stage__dims stage__dims--read">
          {size.width} × {size.height}
        </span>
      )}
      {percent < 100 || onFit ? (
        onFit ? (
          <button type="button" className="stage__zoom" onClick={onFit} aria-label={`At ${percent}%. Fit to the screen`}>
            {percent}%
          </button>
        ) : (
          <span className="stage__zoom" aria-label={`Shown at ${percent}% to fit`}>
            {percent}%
          </span>
        )
      ) : null}
      <ReloadEntry frame={frame} />
      <CloseEntry device={device} />
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} gap={6} prefer="bottom" align="start" label="Devices" items={items} />
    </div>
  );
}

/**
 * Reload the page in the frame: the preview's own refresh, so a
 * change that landed elsewhere shows without reloading the whole tab (and
 * Outboard with it). The frame keeps its place in the page as a browser does.
 */
function ReloadEntry({ frame }: { frame: HTMLIFrameElement | null }) {
  const [turns, setTurns] = useState(0);
  return (
    <Tip text="Reload the page">
      {(t) => (
        <button
          {...t}
          type="button"
          className="stage__reload"
          aria-label="Reload the page in the preview"
          disabled={!frame}
          onClick={() => {
            setTurns((n) => n + 1);
            try {
              frame?.contentWindow?.location.reload();
            } catch {
              if (frame) frame.src = frame.src;
            }
          }}
        >
          <Reload style={{ transform: `rotate(${turns * 360}deg)` }} />
        </button>
      )}
    </Tip>
  );
}

/**
 * Close the preview: back to this device's own view — a desktop
 * from the phone preview, a phone from the desktop one. The canvas is
 * reached from the dock's view menu alone — but a page opened from a
 * touch device's canvas goes back to it.
 */
function CloseEntry({ device }: { device: Device }) {
  const behind = useApp((s) => !!s.behind);
  const back = behind ? "Canvas" : device === "phone" ? "Desktop" : "Mobile";
  return (
    <Tip text={`Back to ${back}`}>
      {(t) => (
        <button {...t} type="button" className="stage__close" aria-label={`Close the preview, back to ${back}`} onClick={() => (behind ? backToCanvas() : showDevice(device === "phone" ? "desktop" : "phone"))}>
          {behind ? <ArrowLeft /> : <Close />}
        </button>
      )}
    </Tip>
  );
}

// ------------------------------------------------------------ a phone, on a desktop

type Edge = "left" | "right" | "bottom";

function PhoneStage({ preview, stage, bottom, frame }: { preview: Preview; stage: Stage; bottom: number; frame: HTMLIFrameElement | null }) {
  const { box, scale } = framePlacement(preview, stage, bottom);
  const size = { width: preview.width, height: preview.height };
  // The frame as it shows, shrunk to fit when it must.
  const shown = { left: box.left, top: box.top, width: box.width * scale, height: box.height * scale };
  const [dragging, setDragging] = useState<Edge | null>(null);
  const resize = (next: Size) => setPreview({ ...preview, ...clampSize(next) });

  const startEdge = (edge: Edge) => (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const start = size;
    const z = scale;
    const end = beginDrag(edge === "bottom" ? "ns-resize" : "ew-resize");
    setDragging(edge);
    // The frame follows the pointer at once; its glide is for entering and leaving.
    if (frame) frame.style.transition = "none";
    const move = (ev: PointerEvent) => {
      // The frame stays centred, so an edge that follows the pointer widens it twice as much (in the page's pixels, unshrunk).
      if (edge === "bottom") resize({ width: start.width, height: start.height + (ev.clientY - sy) / z });
      else resize({ width: start.width + ((edge === "right" ? 2 : -2) * (ev.clientX - sx)) / z, height: start.height });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      end();
      setDragging(null);
      if (frame) frame.style.transition = "";
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const edgeKey = (edge: Edge) => (e: RKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 40 : 8;
    const horizontal = edge !== "bottom";
    const grow = horizontal ? (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0) * (edge === "left" ? -1 : 1) : e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!grow) return;
    e.preventDefault();
    resize(horizontal ? { width: size.width + grow * step * 2, height: size.height } : { width: size.width, height: size.height + grow * step });
  };
  const edge = (which: Edge) => {
    // Each handle stands just off the frame: its bar HANDLE_GAP from the edge, its 12px hit region around the bar.
    const off = HANDLE_GAP + 2 - 6;
    const style: React.CSSProperties =
      which === "bottom"
        ? { left: shown.left + 24, top: shown.top + shown.height + off, width: shown.width - 48 }
        : { left: which === "left" ? shown.left - off - 12 : shown.left + shown.width + off, top: shown.top + 24, height: shown.height - 48 };
    const label = which === "bottom" ? "Frame height" : "Frame width";
    return (
      <div
        key={which}
        className={`stage__edge stage__edge--${which}${dragging === which ? " is-dragging" : ""}`}
        style={style}
        role="separator"
        aria-orientation={which === "bottom" ? "horizontal" : "vertical"}
        aria-label={label}
        aria-valuenow={which === "bottom" ? size.height : size.width}
        aria-valuetext={`${size.width} by ${size.height}`}
        tabIndex={0}
        onPointerDown={startEdge(which)}
        onKeyDown={edgeKey(which)}
      >
        <span className="stage__handle" aria-hidden="true" />
      </div>
    );
  };

  return (
    <>
      {/* Only the frame scrolls its page: the backdrop around it is still (the window under it is held, app.tsx). */}
      <div className="stage" style={stage} aria-hidden="true" />
      <div className={`stage__chrome${dragging ? " is-resizing" : ""}`}>
        <SizeBar device="phone" size={size} zoom={scale} top={stage.top + 12} centre={stage.left + stage.width / 2} onSize={resize} typed frame={frame} />
        {edge("left")}
        {edge("right")}
        {edge("bottom")}
      </div>
    </>
  );
}

// ------------------------------------------------------------ a desktop, on a phone

function DesktopStage({ preview, stage, bottom, frame }: { preview: Preview; stage: Stage; bottom: number; frame: HTMLIFrameElement | null }) {
  const { box, inner } = framePlacement(preview, stage, bottom);
  const size: Size = { width: preview.width, height: preview.height };
  const cam = useRef<Camera>(fitCamera(size, inner));
  const [zoom, setZoom] = useState(cam.current.z);
  const backdrop = useRef<HTMLDivElement>(null);
  const geometry = useRef({ box, inner, size });
  geometry.current = { box, inner, size };

  /** Show the camera: the frame moves, and everything drawn over the page follows in the same frame. */
  const apply = useRef<(c: Camera) => void>(() => undefined);
  apply.current = (c: Camera) => {
    const { inner: room, size: frameSize } = geometry.current;
    cam.current = clampCamera(c, frameSize, room);
    if (frame) frame.style.transform = `translate(${cam.current.x}px, ${cam.current.y}px) scale(${cam.current.z})`;
    setZoom(cam.current.z);
    window.dispatchEvent(new Event("outboard-layout"));
  };

  // Leaving, the frame stands unshrunk again (split keeps it).
  useLayoutEffect(
    () => () => {
      if (frame) frame.style.transform = "";
    },
    [frame],
  );

  // A new size, or a new stage (a turned phone): fit again.
  useLayoutEffect(() => {
    apply.current(fitCamera(size, inner));
  }, [frame, size.width, size.height, inner.width, inner.height]); // eslint-disable-line react-hooks/exhaustive-deps

  // The gestures, on the page in the frame and on the backdrop around it.
  useEffect(() => {
    if (!frame) return;
    let pointers = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; mx: number; my: number; cam: Camera } | null = null;
    let last: { x: number; y: number; t: number } | null = null;
    let velocity = { x: 0, y: 0 };
    let moved = 0;
    let lastTap = { t: 0, x: 0, y: 0 };
    let glide = 0;
    const stopGlide = () => {
      if (glide) cancelAnimationFrame(glide);
      glide = 0;
    };
    /** A touch, in the top window's pixels: one inside the frame is in the frame's own, shrunk by the camera. */
    const point = (t: Touch, inFrame: boolean) => {
      if (!inFrame) return { x: t.clientX, y: t.clientY };
      const r = frame.getBoundingClientRect();
      return { x: r.left + t.clientX * cam.current.z, y: r.top + t.clientY * cam.current.z };
    };
    /** A point in the top window, in the stage the camera moves in. */
    const local = (p: { x: number; y: number }) => ({ x: p.x - geometry.current.box.left, y: p.y - geometry.current.box.top });
    const scrollPage = (dy: number) => {
      if (!dy) return;
      try {
        frame.contentWindow?.scrollBy({ top: dy, behavior: "instant" as ScrollBehavior });
      } catch {
        /* not ours to scroll */
      }
    };
    const pan = (dx: number, dy: number) => {
      const { camera, scroll } = panBy(cam.current, dx, dy, geometry.current.size, geometry.current.inner);
      apply.current(camera);
      scrollPage(scroll);
    };
    const read = (e: TouchEvent, inFrame: boolean) => {
      pointers = new Map(Array.from(e.touches, (t) => [t.identifier, point(t, inFrame)] as const));
    };
    const pinchState = () => {
      const [a, b] = Array.from(pointers.values());
      if (!a || !b) return null;
      const m = local({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: m.x, my: m.y };
    };

    const onStart = (inFrame: boolean) => (e: TouchEvent) => {
      stopGlide();
      read(e, inFrame);
      if (pointers.size >= 2) {
        const p = pinchState();
        pinch = p ? { ...p, cam: { ...cam.current } } : null;
        last = null;
      } else {
        const p = Array.from(pointers.values())[0]!;
        last = { ...p, t: e.timeStamp };
        velocity = { x: 0, y: 0 };
        moved = 0;
      }
    };
    const onMove = (inFrame: boolean) => (e: TouchEvent) => {
      // A held finger drawing an area (pagelayer.tsx) has already claimed this move.
      if (e.defaultPrevented) return;
      read(e, inFrame);
      if (pointers.size >= 2 && pinch) {
        if (e.cancelable) e.preventDefault();
        const p = pinchState();
        if (!p) return;
        const z = Math.min(MAX_ZOOM, Math.max(0.01, pinch.cam.z * (p.d / pinch.d)));
        // The point under the fingers stays under them as they spread and move.
        const zoomed = zoomAt(pinch.cam, z, pinch.mx, pinch.my);
        apply.current({ z: zoomed.z, x: zoomed.x + (p.mx - pinch.mx), y: zoomed.y + (p.my - pinch.my) });
        return;
      }
      const p = Array.from(pointers.values())[0];
      if (!p || !last) return;
      const dx = p.x - last.x;
      const dy = p.y - last.y;
      moved += Math.hypot(dx, dy);
      // Shrunk to fit, the page scrolls itself; larger than the screen, the frame moves first.
      if (!inFrame || pannable(cam.current, geometry.current.size, geometry.current.inner)) {
        if (e.cancelable) e.preventDefault();
        pan(dx, dy);
      }
      const dt = Math.max(1, e.timeStamp - last.t);
      velocity = { x: dx / dt, y: dy / dt };
      last = { ...p, t: e.timeStamp };
    };
    const onEnd = (inFrame: boolean) => (e: TouchEvent) => {
      const ended = Array.from(e.changedTouches, (t) => point(t, inFrame))[0];
      read(e, inFrame);
      if (pointers.size >= 2) return;
      if (pinch) {
        pinch = null;
        const p = Array.from(pointers.values())[0];
        last = p ? { ...p, t: e.timeStamp } : null;
        return;
      }
      if (pointers.size > 0) return;
      // A double tap goes between fit and full size, around the tap.
      if (ended && moved < 10) {
        const now = e.timeStamp;
        if (now - lastTap.t < 300 && Math.hypot(ended.x - lastTap.x, ended.y - lastTap.y) < 30) {
          if (e.cancelable) e.preventDefault();
          lastTap = { t: 0, x: 0, y: 0 };
          const at = local(ended);
          const fit = fitCamera(geometry.current.size, geometry.current.inner);
          apply.current(cam.current.z < 0.95 ? zoomAt(cam.current, 1, at.x, at.y) : fit);
          return;
        }
        lastTap = { t: now, x: ended.x, y: ended.y };
        return;
      }
      // Let go moving: it glides to a stop, as a page scrolls.
      if (!(inFrame && !pannable(cam.current, geometry.current.size, geometry.current.inner)) && Math.hypot(velocity.x, velocity.y) > 0.1 && !prefersReducedMotion()) {
        let v = { x: velocity.x * 16, y: velocity.y * 16 };
        const step = () => {
          v = { x: v.x * 0.94, y: v.y * 0.94 };
          if (Math.hypot(v.x, v.y) < 0.3) return stopGlide();
          pan(v.x, v.y);
          glide = requestAnimationFrame(step);
        };
        glide = requestAnimationFrame(step);
      }
    };
    /** A trackpad's pinch is a wheel with Control held; a plain wheel moves the frame once it is larger than the screen. */
    const onWheel = (inFrame: boolean) => (e: WheelEvent) => {
      const at = local(inFrame ? (() => {
        const r = frame.getBoundingClientRect();
        return { x: r.left + e.clientX * cam.current.z, y: r.top + e.clientY * cam.current.z };
      })() : { x: e.clientX, y: e.clientY });
      if (e.ctrlKey) {
        e.preventDefault();
        apply.current(zoomAt(cam.current, Math.min(MAX_ZOOM, cam.current.z * Math.exp(-e.deltaY * 0.01)), at.x, at.y));
        return;
      }
      if (!inFrame || pannable(cam.current, geometry.current.size, geometry.current.inner)) {
        e.preventDefault();
        pan(-e.deltaX, -e.deltaY);
      }
    };
    const noGesture = (e: Event) => e.preventDefault();

    const handlers = (inFrame: boolean) => ({ start: onStart(inFrame), move: onMove(inFrame), end: onEnd(inFrame), wheel: onWheel(inFrame) });
    const attach = (target: EventTarget, h: ReturnType<typeof handlers>) => {
      target.addEventListener("touchstart", h.start as EventListener, { passive: true });
      target.addEventListener("touchmove", h.move as EventListener, { passive: false });
      target.addEventListener("touchend", h.end as EventListener, { passive: false });
      target.addEventListener("touchcancel", h.end as EventListener, { passive: false });
      target.addEventListener("wheel", h.wheel as EventListener, { passive: false });
      target.addEventListener("gesturestart", noGesture, { passive: false });
      target.addEventListener("gesturechange", noGesture, { passive: false });
      return () => {
        target.removeEventListener("touchstart", h.start as EventListener);
        target.removeEventListener("touchmove", h.move as EventListener);
        target.removeEventListener("touchend", h.end as EventListener);
        target.removeEventListener("touchcancel", h.end as EventListener);
        target.removeEventListener("wheel", h.wheel as EventListener);
        target.removeEventListener("gesturestart", noGesture);
        target.removeEventListener("gesturechange", noGesture);
      };
    };

    const outside = backdrop.current ? attach(backdrop.current, handlers(false)) : () => {};
    // The page in the frame changes with every navigation: follow it.
    let inside = () => {};
    const follow = () => {
      inside();
      inside = () => {};
      const ctx = page();
      if (!ctx.framed) return;
      // The browser's own pinch would zoom the whole screen, the dock with it: the page pans, and the pinch is ours.
      const style = ctx.doc.createElement("style");
      style.textContent = "html{touch-action:pan-x pan-y!important}";
      (ctx.doc.head ?? ctx.doc.documentElement).appendChild(style);
      const detach = attach(ctx.win, handlers(true));
      inside = () => {
        detach();
        style.remove();
      };
    };
    follow();
    const off = onPageChange(follow);
    return () => {
      stopGlide();
      off();
      inside();
      outside();
    };
  }, [frame]);

  const fit = fitCamera(size, inner);
  return (
    <>
      <div ref={backdrop} className="stage stage--desktop" style={stage} aria-hidden="true" />
      <div className="stage__chrome">
        <SizeBar device="desktop" size={size} zoom={zoom} top={stage.top + 12} centre={stage.left + stage.width / 2} onSize={(next) => setPreview({ ...preview, ...clampSize(next) })} onFit={Math.abs(zoom - fit.z) < 0.005 ? undefined : () => apply.current(fit)} typed={false} frame={frame} />
      </div>
    </>
  );
}
