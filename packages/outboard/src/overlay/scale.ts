// The overlay's size on a page laid out wider than the screen. A
// page without `<meta name="viewport" content="width=device-width">` is laid
// out about 980px wide on a phone and shrunk to fit, and the overlay, which
// lives in the same page, would shrink with it: Save at 19pt, the pill's
// words unreadable. On a touch screen whose page is wider than the device,
// every length the overlay draws is multiplied by that ratio — its
// stylesheet's pixels, and the few its code places — so it measures on the
// phone what it measures on a responsive page, and lays out as on one.
// Coordinates stay the page's: nothing is transformed, and text stays sharp.
// On a touch screen the whole design is drawn at TOUCH: the desktop
// dock, every proportion kept, 1.25 times the size — 12px type reads 15pt, a
// 28px control 35pt — with each control's hit region reaching 44pt in the
// stylesheet. With a mouse the factor is the person's text size:
// 1, the design as drawn, up to 1.4 — the whole dock drawn larger, every
// proportion kept, so nothing inside it collides. A touch screen ignores it.

let factor = 1;
let textSize = 1;

/** The text sizes a person can pick on a desktop; 1 is the design as drawn. */
export const TEXT_SIZES = [1, 1.1, 1.2, 1.3, 1.4] as const;

/** A stored text size, or 1. */
export function textSizeOf(v: unknown): number {
  return TEXT_SIZES.find((t) => t === v) ?? 1;
}

/** A touch screen draws the desktop design this much larger. */
export const TOUCH = 1.25;

/** How much larger the overlay draws than its stylesheet says: TOUCH on a touch screen, times how much wider the page is laid out than the device; the text size with a mouse. */
export function computeScale(): number {
  if (!window.matchMedia("(pointer: coarse)").matches) return textSize;
  return Math.round(TOUCH * pageRatio() * 100) / 100;
}

/** How much wider the page is laid out than the device shows it; 1 almost everywhere. */
function pageRatio(): number {
  const landscape = window.matchMedia("(orientation: landscape)").matches;
  const device = landscape ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  const laidOut = document.documentElement.clientWidth || window.innerWidth;
  const ratio = device > 0 ? laidOut / device : 1;
  // A responsive page is laid out at the device's width; small differences are scrollbars and rounding.
  return ratio > 1.15 ? Math.min(Math.round(ratio * 100) / 100, 4) : 1;
}

export function setScale(z: number): void {
  factor = z;
}

/** Set the desktop text size; the overlay redraws through `onRescale`. */
export function setTextSize(n: number): void {
  const next = textSizeOf(n);
  if (next === textSize) return;
  textSize = next;
  rescale?.();
}

let rescale: (() => void) | null = null;
/** The mount's redraw: recompute the factor and rewrite the stylesheet when it changed. */
export function onRescale(fn: () => void): void {
  rescale = fn;
}

/** The factor itself. */
export const scale = (): number => factor;

/** A length the overlay places, in the page's pixels. */
export const u = (n: number): number => n * factor;

/** The overlay's stylesheet with every pixel length multiplied. */
export function scaleCss(css: string, z: number): string {
  return z === 1 ? css : css.replace(/(-?\d*\.?\d+)px\b/g, (_, n: string) => `${Math.round(Number(n) * z * 100) / 100}px`);
}
