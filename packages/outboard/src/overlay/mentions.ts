// @mentions in the composer: finding the one being typed, ranking who it
// could be, inserting the pick as one token, and splitting a posted body so
// the mentions can be drawn. Pure; the server's parseMentions decides what a
// mention is, and this follows the same rule (start of text, or after
// whitespace or an opening bracket or quote).

export interface Mentionable {
  handle: string;
  name: string;
  /** An agent sorts first and reads as one. */
  agent?: boolean;
}

const BEFORE = /[\s([{"'“‘]/;
const HANDLE_CHAR = /[a-zA-Z0-9-]/;

/** The mention under the caret: where its `@` is and what follows it, or null. */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  let i = caret - 1;
  while (i >= 0 && HANDLE_CHAR.test(text.charAt(i))) i--;
  if (i < 0 || text.charAt(i) !== "@") return null;
  if (i > 0 && !BEFORE.test(text.charAt(i - 1))) return null;
  const query = text.slice(i + 1, caret);
  if (query.length > 32) return null;
  return { start: i, query };
}

/** Who `query` could be: handle prefix first, then a word of the name, then
 *  anywhere; agents ahead of people within a rank. At most `limit`. */
export function matchMentionables(query: string, people: Mentionable[], limit = 6): Mentionable[] {
  const q = query.toLowerCase();
  const scored: { m: Mentionable; score: number }[] = [];
  for (const m of people) {
    const handle = m.handle.toLowerCase();
    const name = m.name.toLowerCase();
    let score = -1;
    if (q === "") score = 3;
    else if (handle === q) score = 0;
    else if (handle.startsWith(q)) score = 1;
    else if (name.split(/\s+/).some((w) => w.startsWith(q))) score = 2;
    else if (handle.includes(q) || name.includes(q)) score = 4;
    if (score >= 0) scored.push({ m, score });
  }
  scored.sort((a, b) => a.score - b.score || Number(!!b.m.agent) - Number(!!a.m.agent) || a.m.handle.localeCompare(b.m.handle));
  return scored.slice(0, limit).map((s) => s.m);
}

/** Replace the typed `@que` with `@handle ` and put the caret after it. */
export function insertMention(text: string, start: number, caret: number, handle: string): { text: string; caret: number } {
  const after = text.slice(caret);
  const spacer = after.startsWith(" ") ? "" : " ";
  const next = `${text.slice(0, start)}@${handle}${spacer}${after}`;
  return { text: next, caret: start + handle.length + 1 + 1 };
}

export type Segment = { text: string; mention?: undefined } | { text: string; mention: string };

/** A body split into text and the mentions of known handles, for drawing. */
export function mentionSegments(body: string, known: Iterable<string>): Segment[] {
  const names = new Set([...known].map((k) => k.toLowerCase()));
  const out: Segment[] = [];
  const re = /(^|[\s([{"'“‘])@([a-zA-Z0-9][a-zA-Z0-9-]*)/g;
  let last = 0;
  for (const m of body.matchAll(re)) {
    const handle = m[2]!.replace(/-+$/, "");
    if (!names.has(handle.toLowerCase())) continue;
    const at = m.index! + m[1]!.length;
    if (at > last) out.push({ text: body.slice(last, at) });
    out.push({ text: `@${handle}`, mention: handle.toLowerCase() });
    last = at + 1 + handle.length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}

// The field's chip padding. A textarea can't give a chip width, so
// the field shows each known mention between invisible spaces — a six-per-em
// inside the chip, a hair outside it — that the mirror draws at the same
// width. They live only in what the field shows: the text kept and sent
// never holds them.
export const PAD_IN = "\u2006";
export const PAD_OUT = "\u200a";
const PADS = /[\u2006\u200a]/g;
const isPad = (c: string) => c === PAD_IN || c === PAD_OUT;

/** The text with every pad taken out. */
export const stripPads = (shown: string): string => shown.replace(PADS, "");

/** The text as the field shows it: each known mention padded. */
export function padMentions(text: string, known: Iterable<string>): string {
  return mentionSegments(text, known)
    .map((s) => (s.mention ? `${PAD_OUT}${PAD_IN}${s.text}${PAD_IN}${PAD_OUT}` : s.text))
    .join("");
}

/** A position in the shown text, as a position in the text. */
export const toText = (shown: string, at: number): number => stripPads(shown.slice(0, at)).length;

/** A position in the text, as the earliest position in the shown text. */
export function toShown(shown: string, at: number): number {
  let n = 0;
  let i = 0;
  for (; i < shown.length && n < at; i++) if (!isPad(shown.charAt(i))) n++;
  return i;
}

/** Mentions said aloud: dictated words where "at Claude", "mention
 *  Claude" or the recogniser's own "@ Claude" names someone here become
 *  "@claude". A name is a handle, a full name or a first name, whatever the
 *  capitals; the longest fits first, so "at Cobie Moss" isn't "@cobie Moss".
 *  Anyone else's name is left as it was said. */
export function spokenMentions(said: string, people: Mentionable[]): string {
  const names = new Map<string, string>();
  const add = (name: string, handle: string) => {
    const key = name.trim().toLowerCase();
    if (key && !names.has(key)) names.set(key, handle);
  };
  for (const p of people) add(p.handle, p.handle);
  for (const p of people) add(p.name, p.handle);
  for (const p of people) add(p.name.trim().split(/\s+/)[0] ?? "", p.handle);
  if (names.size === 0) return said;
  const escaped = [...names.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  const spoken = new RegExp(`(^|[^\\p{L}\\p{N}@])(?:(?:at|mention)\\s+@?\\s*|@\\s*)(${escaped.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return said.replace(spoken, (_, lead: string, name: string) => `${lead}@${names.get(name.toLowerCase().replace(/\s+/g, " "))!}`);
}
