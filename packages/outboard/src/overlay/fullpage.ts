// A page at its full length in a frame. A frame as tall as its page
// is a viewport as tall as its page, so anything sized by the viewport — a
// hero at 100vh, a section at 80svh — would stretch with it, and the page
// would grow again each time. So before the frame grows, every viewport
// height in the page's styles is written as the pixels it is in a desktop
// window (900px tall), and the page is measured at that height.

const VH = /(-?\d*\.?\d+)(?:s|l|d)?(vh|vb|vmin|vmax)\b/g;
const HAS = /\d(?:s|l|d)?(?:vh|vb|vmin|vmax)\b/;

/** `100vh` → `900px` for a `width` × `height` window; anything else unchanged. */
export function freezeValue(value: string, width: number, height: number): string {
  return value.replace(VH, (_, n: string, unit: string) => {
    const per = unit === "vmin" ? Math.min(width, height) : unit === "vmax" ? Math.max(width, height) : height;
    return `${Math.round(Number(n) * per) / 100}px`;
  });
}

function freezeStyle(style: CSSStyleDeclaration, width: number, height: number): void {
  for (let i = 0; i < style.length; i++) {
    const prop = style[i]!;
    const value = style.getPropertyValue(prop);
    if (HAS.test(value)) style.setProperty(prop, freezeValue(value, width, height), style.getPropertyPriority(prop));
  }
}

function freezeRules(rules: CSSRuleList, width: number, height: number): void {
  for (const rule of Array.from(rules)) {
    const style = (rule as CSSStyleRule).style;
    if (style) freezeStyle(style, width, height);
    // Media and supports blocks, layers, nesting.
    if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) freezeRules((rule as CSSGroupingRule).cssRules, width, height);
  }
}

/** Write the document's viewport heights as pixels: its style sheets (those it may read) and its inline styles. */
export function freezeViewport(doc: Document, width: number, height: number): void {
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // another origin's sheet: its rules can't be read
    }
    freezeRules(rules, width, height);
  }
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>("[style]"))) if (HAS.test(el.getAttribute("style") ?? "")) freezeStyle(el.style, width, height);
}

/**
 * How tall the frame's page is, measured with the frame at `viewport`
 * pixels tall — a page whose root is "100% tall" is never shorter than its
 * frame, so it's measured short and set back in the same task, before
 * anything paints.
 */
export function measurePage(frame: HTMLIFrameElement, viewport: number): number {
  const doc = frame.contentDocument;
  if (!doc?.documentElement) return viewport;
  const was = frame.style.height;
  frame.style.height = `${viewport}px`;
  const h = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0, viewport);
  frame.style.height = was;
  return Math.min(Math.ceil(h), 60_000);
}
