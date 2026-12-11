// How a claim's change carries into words that cite it, shared by
// the save (claims.ts) and the page that shows the save at once
// (overlay/inplace.ts). No imports: the overlay bundles it.

export interface ClaimWords {
  statement: string;
  value: string;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** A value's figure: `12,000` of `12,000+`, `99.99` of `99.99%`; the validator's figureOf. */
function figure(value: string): string | null {
  return /\d[\d,.]*\d|\d/.exec(value)?.[0] ?? null;
}

/** The words with the claim's change carried in, or null when they hold nothing of it. */
export function carryClaim(text: string, before: ClaimWords, after: ClaimWords): string | null {
  if (!text.trim()) return null;
  if (before.statement !== after.statement && norm(text) === norm(before.statement)) return after.statement;
  if (before.value && before.value !== after.value && text.includes(before.value)) return text.split(before.value).join(after.value);
  const was = figure(before.value);
  const now = figure(after.value);
  if (was && now && was !== now && text.includes(was)) return text.split(was).join(now);
  return null;
}
