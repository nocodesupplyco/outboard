// Small formatting helpers: relative time, the browser line, an author's color, a word diff.

import { slugHue } from "../server/hues.js";
import type { Release } from "../server/types.js";

/** `now`, `4m`, `3h`, `Yesterday`, `Mon`, `Oct 4`, `Oct 4, 2025`. */
export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  const d = new Date(t);
  const today = new Date(now);
  const sameDay = d.toDateString() === today.toDateString();
  if (h < 24 && sameDay) return `${h}h`;
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  if (now - t < 6 * 86_400_000) return d.toLocaleDateString(undefined, { weekday: "short" });
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** `Oct 23, 3:02 PM`: when a publish went live, to the minute. */
export function publishTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function absoluteTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
}

/** `Chrome 141 · macOS`, `Safari 18 · iOS`. */
export function browserLine(ua: string): string {
  let name = "Browser";
  let version = "";
  const pick = (re: RegExp, label: string) => {
    const m = re.exec(ua);
    if (m && name === "Browser") {
      name = label;
      version = m[1] ?? "";
    }
  };
  pick(/Edg(?:A|iOS)?\/(\d+)/, "Edge");
  pick(/Firefox\/(\d+)/, "Firefox");
  pick(/FxiOS\/(\d+)/, "Firefox");
  pick(/CriOS\/(\d+)/, "Chrome");
  pick(/OPR\/(\d+)/, "Opera");
  pick(/Chrome\/(\d+)/, "Chrome");
  pick(/Version\/(\d+)[\d.]* .*Safari/, "Safari");
  let os = "";
  if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
  else if (/Android/.test(ua)) os = "Android";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/CrOS/.test(ua)) os = "ChromeOS";
  else if (/Linux/.test(ua)) os = "Linux";
  return [version ? `${name} ${version}` : name, os].filter(Boolean).join(" · ");
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** The author's color token pair (design-brief §1): agents share Claude's,
 *  people get one of eight drawn from their handle. */
export function peer(author: string, isAgent: boolean): { bg: string; ink: string } {
  if (isAgent) return { bg: "var(--peer-agent)", ink: "var(--peer-agent-ink)" };
  const n = (hash(author) % 8) + 1;
  return { bg: `var(--peer-${n})`, ink: `var(--peer-${n}-ink)` };
}

/** The standing lane for everyday changes, outside any release. */
export const GENERAL_NAME = "General updates";

/** A release's colour in the dock and its menu: the live site green, each
 *  release the hue it was given when it was made (`server/hues.ts`). */
export function releaseHue(scope: string, releases: readonly Pick<Release, "slug" | "hue">[] = []): string {
  if (scope === "main") return "green";
  return releases.find((r) => r.slug === scope)?.hue ?? slugHue(scope);
}
/** The custom properties that colour a dock or a dot as `scope`. An agent's
 *  avatar is mixed from `--rel` again here, where the release is set, since a
 *  custom property resolves its `var()`s where it is declared. */
export function relVars(scope: string, releases: readonly Pick<Release, "slug" | "hue">[] = []): Record<string, string> {
  const hue = releaseHue(scope, releases);
  return {
    "--rel": `var(--rel-${hue})`, "--rel-ink": `var(--rel-${hue}-ink)`,
    "--peer-agent": "color-mix(in oklab, var(--rel) 55%, var(--ink))", "--peer-agent-ink": "color-mix(in oklab, var(--rel) 13%, var(--paper))",
  };
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]!.charAt(0) + words[words.length - 1]!.charAt(0)).toUpperCase();
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export interface Segment {
  text: string;
  op: "same" | "del" | "ins";
}

/** A word-level diff, for "before → after" a person can read at a glance. */
export function wordDiff(before: string, after: string): Segment[] {
  // Words, spaces and punctuation are separate tokens, so "open" → "open," reads as a comma added.
  const tokens = (t: string) => t.split(/(\s+|[.,;:!?…"“”()[\]—–])/).filter(Boolean);
  const a = tokens(before);
  const b = tokens(after);
  if (a.length * b.length > 250_000) return [{ text: before, op: "del" }, { text: after, op: "ins" }];
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Segment[] = [];
  const push = (text: string, op: Segment["op"]) => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text;
    else out.push({ text, op });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push(a[i]!, "same");
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push(a[i++]!, "del");
    else push(b[j++]!, "ins");
  }
  while (i < a.length) push(a[i++]!, "del");
  while (j < b.length) push(b[j++]!, "ins");
  return out;
}

// While an agent works: a word for what it's up to that changes
// every few seconds, so the line reads as alive. The clock retired.
const WORKING_WORDS = ["working", "reading", "pondering", "tinkering", "sketching", "arranging", "measuring", "polishing", "tidying", "composing", "untangling", "fiddling"];
export const WORD_MS = 3500;

/** The word for the `n`th few seconds of a run on `thread`: a different order per thread, never the same twice running. */
export function workingWord(seed: number, n: number): string {
  if (n === 0) return WORKING_WORDS[0]!;
  const pick = (k: number) => 1 + ((((seed * 7 + k * 5) % 11) + 11) % 11);
  return WORKING_WORDS[pick(n)]!;
}

