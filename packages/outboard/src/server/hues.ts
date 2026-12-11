// A release's colour: the live site keeps green, and each release
// takes one of ten warm-leaning hues when it's made — the one fewest open
// releases already have, so ten can be open before any two share one. The
// hue is kept on the release (`releases/<slug>.json › hue`); a release made
// before it was recorded falls back to one drawn from its slug.

export const RELEASE_HUES = ["clay", "amber", "olive", "moss", "teal", "blue", "indigo", "violet", "plum", "rose"] as const;
export type ReleaseHue = (typeof RELEASE_HUES)[number];

export function isHue(value: unknown): value is ReleaseHue {
  return typeof value === "string" && (RELEASE_HUES as readonly string[]).includes(value);
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** The hue of a release with none recorded: drawn from its slug, so it keeps it. */
export function slugHue(slug: string): ReleaseHue {
  return RELEASE_HUES[hash(slug) % RELEASE_HUES.length]!;
}

/** A new release's hue: the one fewest of `taken` (the open releases' hues)
 *  have, in palette order from the slug's own, so two releases made at once
 *  on separate machines rarely pick the same. */
export function pickHue(slug: string, taken: readonly string[]): ReleaseHue {
  const start = hash(slug) % RELEASE_HUES.length;
  let best: ReleaseHue = RELEASE_HUES[start]!;
  let fewest = Infinity;
  for (let i = 0; i < RELEASE_HUES.length; i++) {
    const hue = RELEASE_HUES[(start + i) % RELEASE_HUES.length]!;
    const n = taken.filter((t) => t === hue).length;
    if (n < fewest) {
      fewest = n;
      best = hue;
    }
  }
  return best;
}
