// Device preview: the site as the other kind of device shows it,
// without changing the window — on a desktop, a phone-sized frame whose
// edges drag out to a larger phone or a tablet; on a phone, a desktop-sized
// frame shrunk to fit, which pinches and pans. The frame is the split
// layout's same-origin frame (app.tsx), so the site's own media queries
// answer to its width, and everything Outboard does on a page — pins,
// comments, Edit mode — works inside it. The arithmetic lives here, apart
// from the DOM, so it can be tested.

export type Device = "phone" | "desktop";

export interface Size {
  width: number;
  height: number;
}

/** What the preview shows: which device, at what size (CSS px), and the page it opens on. */
export interface Preview extends Size {
  device: Device;
  /** Where the frame opens, when that isn't this page (a comment made at another size, elsewhere). */
  src?: string;
}

/** A common phone, which a preview opens at and goes back to. */
export const PHONE: Size = { width: 390, height: 844 };
/** A common laptop's window. */
export const DESKTOP: Size = { width: 1440, height: 900 };
/** The narrowest a phone preview goes, and the shortest. */
export const PHONE_MIN: Size = { width: 320, height: 480 };
/** As wide as Outboard's compact layout reaches (layers.ts › isCompact): a phone, not a tablet. */
const PHONE_MAX_WIDTH = 600;

/** The kind of device a page this wide was seen on. */
export function deviceOf(width: number): Device {
  return width <= PHONE_MAX_WIDTH ? "phone" : "desktop";
}

/** A fresh preview of `device`, at its common size. */
export function freshPreview(device: Device): Preview {
  return { device, ...(device === "phone" ? PHONE : DESKTOP) };
}

/**
 * Opening a comment: the preview that shows it at the size it was made at.
 * A comment made on the kind of device on screen needs nothing (undefined);
 * one made on this browser's own kind closes the preview (null); one made on
 * the other kind opens the preview at its size.
 */
export function previewForComment(viewport: Size | undefined, compact: boolean, current: Preview | null): Preview | null | undefined {
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0)) return undefined;
  const made = deviceOf(viewport.width);
  const shown = current?.device ?? (compact ? "phone" : "desktop");
  if (made === shown) return undefined;
  if (made === (compact ? "phone" : "desktop")) return null;
  return { device: made, width: Math.round(viewport.width), height: Math.round(viewport.height) };
}

// ------------------------------------------------------------ sizes to pick

export interface Preset extends Size {
  name: string;
}

/** Phones and tablets, as browsers' device toolbars list them (CSS px, portrait). */
export const PHONE_PRESETS: Preset[] = [
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "iPhone 14", ...PHONE },
  { name: "iPhone 16 Pro Max", width: 440, height: 956 },
  { name: "Pixel 8", width: 412, height: 915 },
  { name: "Galaxy S24", width: 360, height: 780 },
  { name: "iPad mini", width: 744, height: 1133 },
  { name: "iPad Air", width: 820, height: 1180 },
  { name: "iPad Pro 12.9″", width: 1024, height: 1366 },
];

/** Desktop windows. */
export const DESKTOP_PRESETS: Preset[] = [
  { name: "Laptop", width: 1280, height: 800 },
  { name: "Desktop", ...DESKTOP },
  { name: "Large desktop", width: 1920, height: 1080 },
];

/** The preset a size is, if it is one. */
export function presetOf(size: Size, device: Device): Preset | null {
  return (device === "phone" ? PHONE_PRESETS : DESKTOP_PRESETS).find((p) => p.width === size.width && p.height === size.height) ?? null;
}

/** The largest a typed or dragged size goes, either way. */
export const MAX_SIZE = 2560;

/** A size typed or dragged, kept between a small phone and MAX_SIZE, in whole pixels. */
export function clampSize(size: Size): Size {
  const fit = (v: number, min: number) => Math.round(Math.min(MAX_SIZE, Math.max(min, Number.isFinite(v) ? v : min)));
  return { width: fit(size.width, PHONE_MIN.width), height: fit(size.height, PHONE_MIN.height) };
}

// ------------------------------------------------------------ the phone, on a desktop

/** Room above a phone frame for its size bar. */
export const PHONE_TOP = 48;
/** Room either side of a phone frame for its resize handles. */
export const PHONE_SIDE = 32;

/** How much a phone frame shrinks to stand in its stage: never larger than 1, as a browser's device toolbar does with a tablet on a laptop. */
export function phoneZoom(size: Size, stage: Size, bottom: number): number {
  const room = { width: stage.width - PHONE_SIDE * 2, height: stage.height - PHONE_TOP - bottom };
  return Math.max(0.1, Math.min(1, room.width / size.width, room.height / size.height));
}

// ------------------------------------------------------------ the desktop, on a phone

/** Where a desktop frame sits in its stage: shrunk by `z`, its corner at (x, y). */
export interface Camera {
  z: number;
  x: number;
  y: number;
}

/** As close as a pinch goes: a little past the desktop's own size. */
export const MAX_ZOOM = 1.5;
/** The gap kept around a desktop frame shrunk to fit. */
export const GUTTER = 8;

/** The zoom that fits the frame's width to the stage. */
export function fitZoom(frame: Size, stage: Size): number {
  return Math.min(1, Math.max(0.05, (stage.width - GUTTER * 2) / frame.width));
}

/** The camera kept in bounds: a frame smaller than the stage centres on that axis; a larger one never leaves a gap at an edge. */
export function clampCamera(c: Camera, frame: Size, stage: Size): Camera {
  const z = Math.min(MAX_ZOOM, Math.max(fitZoom(frame, stage), c.z));
  const axis = (pos: number, length: number, room: number) => {
    const shown = length * z;
    if (shown <= room) return (room - shown) / 2;
    return Math.min(0, Math.max(room - shown, pos));
  };
  return { z, x: axis(c.x, frame.width, stage.width), y: axis(c.y, frame.height, stage.height) };
}

/** The camera that shows the whole frame. */
export function fitCamera(frame: Size, stage: Size): Camera {
  return clampCamera({ z: fitZoom(frame, stage), x: 0, y: 0 }, frame, stage);
}

/** Zoom to `z`, keeping the point at (px, py) in the stage where it is. */
export function zoomAt(c: Camera, z: number, px: number, py: number): Camera {
  const k = z / c.z;
  return { z, x: px - (px - c.x) * k, y: py - (py - c.y) * k };
}

/** Whether a drag moves the frame (it is larger than the stage) rather than scrolling its page. */
export function pannable(c: Camera, frame: Size, stage: Size): boolean {
  return frame.width * c.z > stage.width + 0.5 || frame.height * c.z > stage.height + 0.5;
}

/**
 * A drag by (dx, dy) screen px: the frame moves as far as it can, and what
 * is left of the vertical drag scrolls the frame's page (in its own px).
 */
export function panBy(c: Camera, dx: number, dy: number, frame: Size, stage: Size): { camera: Camera; scroll: number } {
  const camera = clampCamera({ ...c, x: c.x + dx, y: c.y + dy }, frame, stage);
  const left = dy - (camera.y - c.y);
  return { camera, scroll: Math.abs(left) < 0.01 ? 0 : -left / c.z };
}

/** The site's area in the top window, where a preview's frame stands. */
export interface Stage {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Room a desktop frame keeps above it for its size bar. */
const DESK_TOP = 44;

/**
 * Where the frame stands for a preview, in the top window: its corner and
 * its own size (the page's viewport), how much it is shrunk there, and —
 * for a desktop — the room its camera moves in.
 */
export function framePlacement(preview: Preview, stage: Stage, bottom: number): { box: Stage; scale: number; inner: Size } {
  if (preview.device === "phone") {
    const z = phoneZoom(preview, stage, bottom);
    const shown = { width: preview.width * z, height: preview.height * z };
    return { box: { left: Math.round(stage.left + (stage.width - shown.width) / 2), top: stage.top + PHONE_TOP, width: preview.width, height: preview.height }, scale: z, inner: shown };
  }
  const inner = { width: stage.width, height: Math.max(100, stage.height - DESK_TOP - bottom) };
  return { box: { left: stage.left, top: stage.top + DESK_TOP, width: preview.width, height: preview.height }, scale: 1, inner };
}
