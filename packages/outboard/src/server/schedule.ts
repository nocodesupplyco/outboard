// A task's schedule: when its words go to General updates on their
// own. Nothing is stored about runs: a run is a thread carrying the slot it
// filled (`task.slot`), so what's due is worked out from the threads — the
// newest slot at or before now that no thread has filled, and that came
// after the schedule was saved (`since`). A missed slot runs once, late; the
// slots before it are skipped. Times are wall-clock times in the schedule's
// own time zone, so 9:00 stays 9:00 across daylight saving.

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Every `interval` days, weeks or months (1 when left out), from `start`:
 *  the day it begins, which an interval counts from. "Every other day" is
 *  interval 2. Nothing runs before the start. */
interface Repeat {
  interval?: number;
  start?: string;
  at: string;
  tz: string;
}

export type Schedule =
  | ({ every: "day" } & Repeat)
  | ({ every: "week"; days: Weekday[] } & Repeat)
  | ({ every: "month"; date: number } & Repeat)
  | { once: string; tz: string };

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const MAX_INTERVAL = 52;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether this runtime knows the zone. */
export function knownZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz === "" || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** A schedule as outboard.json may hold it, or what's wrong with it. Written
 *  back in one order, so two the same compare the same. */
export function parseSchedule(raw: unknown): { ok: true; schedule: Schedule } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "A schedule must be an object." };
  if (!knownZone(raw.tz)) return { ok: false, error: "A schedule needs a time zone, like Europe/London." };
  const tz = raw.tz;
  if (raw.once !== undefined) {
    if (typeof raw.once !== "string" || !LOCAL.test(raw.once) || Number.isNaN(Date.parse(`${raw.once}:00Z`))) return { ok: false, error: "A one-off run needs a date and time." };
    return { ok: true, schedule: { once: raw.once, tz } };
  }
  if (typeof raw.at !== "string" || !TIME.test(raw.at)) return { ok: false, error: "A schedule needs a time, like 09:00." };
  const interval = raw.interval === undefined ? 1 : raw.interval;
  if (!Number.isInteger(interval) || (interval as number) < 1 || (interval as number) > MAX_INTERVAL) return { ok: false, error: `A schedule repeats every 1 to ${MAX_INTERVAL}.` };
  if (raw.start !== undefined && (typeof raw.start !== "string" || !DATE.test(raw.start) || Number.isNaN(Date.parse(`${raw.start}T00:00:00Z`)))) return { ok: false, error: "A schedule's start is a date, like 2026-11-09." };
  const tail = { ...((interval as number) > 1 ? { interval: interval as number } : {}), ...(raw.start ? { start: raw.start as string } : {}), at: raw.at, tz };
  if (raw.every === "day") return { ok: true, schedule: { every: "day", ...tail } };
  if (raw.every === "week") {
    const days = Array.isArray(raw.days) ? raw.days : raw.day !== undefined ? [raw.day] : [];
    if (days.length === 0 || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return { ok: false, error: "A weekly schedule needs a day of the week." };
    return { ok: true, schedule: { every: "week", days: [...new Set(days as Weekday[])].sort(), ...tail } };
  }
  if (raw.every === "month") {
    // The 29th to 31st aren't in every month: a monthly run is on the 1st to the 28th.
    if (!Number.isInteger(raw.date) || (raw.date as number) < 1 || (raw.date as number) > 28) return { ok: false, error: "A monthly schedule runs on a day from the 1st to the 28th." };
    return { ok: true, schedule: { every: "month", date: raw.date as number, ...tail } };
  }
  return { ok: false, error: "A schedule runs once, or every so many days, weeks or months." };
}

/** The calendar day in `tz` at `ms`, as `YYYY-MM-DD`. */
export function dayIn(ms: number, tz: string): string {
  const w = wall(ms, tz);
  return `${w.y}-${String(w.m).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

/** A repeating schedule with its start: its own when it has one that isn't
 *  before today (or is `keep`, the start it had), else today. */
export function startingOn(s: Schedule, now: number, keep?: string): Schedule {
  if ("once" in s) return s;
  const today = dayIn(now, s.tz);
  const start = s.start && (s.start >= today || s.start === keep) ? s.start : today;
  return { ...s, start };
}

interface Wall {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in `tz` at `ms`. */
function wall(ms: number, tz: string): Wall {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    formats.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(ms)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour! % 24, mi: p.minute! };
}

/** The moment the wall clock in `tz` reads this time. In a gap (clocks going
 *  forward) it lands just after; in an overlap, on the first of the two. */
export function zoned(w: Wall, tz: string): number {
  const guess = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
  const offsetAt = (t: number) => {
    const x = wall(t, tz);
    return Date.UTC(x.y, x.m - 1, x.d, x.h, x.mi) - t;
  };
  const a = guess - offsetAt(guess);
  const b = guess - offsetAt(a);
  const reads = (t: number) => {
    const x = wall(t, tz);
    return x.y === w.y && x.m === w.m && x.d === w.d && x.h === w.h && x.mi === w.mi;
  };
  const real = [a, b].filter(reads);
  // Neither reads it: a gap, and the later moment is the time moved forward.
  return real.length ? Math.min(...real) : Math.max(a, b);
}

const DAY_MS = 86_400_000;
/** Days since 1 January 1970, of a calendar date. */
const dayIndex = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
/** Weeks since the Monday 5 January 1970: a week runs Monday to Sunday. */
const weekIndex = (day: number) => Math.floor((day - 4) / 7);
const mod = (a: number, n: number) => ((a % n) + n) % n;

/** The start's day, or the epoch's: what an interval counts from. */
function anchor(s: { start?: string }): number {
  const m = s.start ? DATE.exec(s.start) : null;
  return m ? dayIndex(Number(m[1]), Number(m[2]), Number(m[3])) : 0;
}

/** The days a repeating schedule runs on, from `today` towards `step`
 *  (-1 back, +1 forward), at most as far as one whole cycle and a bit. */
function* runDays(s: Exclude<Schedule, { once: string }>, today: number, step: 1 | -1): Generator<number> {
  const n = s.interval ?? 1;
  const a = anchor(s);
  // Looking forward from before the start: from the start.
  if (step === 1 && s.start && today < a) today = a - 1;
  if (s.every === "month") {
    const t = new Date(today * DAY_MS);
    const month = t.getUTCFullYear() * 12 + t.getUTCMonth();
    const startDate = new Date(a * DAY_MS);
    const am = startDate.getUTCFullYear() * 12 + startDate.getUTCMonth();
    for (let k = -step; Math.abs(k) <= n + 1; k += step) {
      const mm = month + k;
      if (mod(mm - am, n) !== 0) continue;
      const day = dayIndex(Math.floor(mm / 12), mod(mm, 12) + 1, s.date);
      if (!s.start || day >= a) yield day;
    }
    return;
  }
  // Every other week counts from the week of its first run on or after the
  // start, so set on a Sunday, "every 2 weeks on Monday" begins tomorrow.
  let firstWeek = weekIndex(a);
  if (s.every === "week" && s.start) {
    for (let d = a; d < a + 7; d++) {
      if (s.days.includes(mod(d + 4, 7) as Weekday)) {
        firstWeek = weekIndex(d);
        break;
      }
    }
  }
  const span = (s.every === "week" ? 7 : 1) * n + 2;
  for (let k = -step; Math.abs(k) <= span; k += step) {
    const day = today + k;
    if (s.start && day < a) continue;
    if (s.every === "day" ? mod(day - a, n) === 0 : s.days.includes(mod(day + 4, 7) as Weekday) && mod(weekIndex(day) - firstWeek, n) === 0) yield day;
  }
}

function slotOn(day: number, at: string, tz: string): number {
  const [h, mi] = at.split(":").map(Number) as [number, number];
  const d = new Date(day * DAY_MS);
  return zoned({ y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h, mi }, tz);
}

function onceAt(s: { once: string; tz: string }): number {
  const [, y, m, d, h, mi] = LOCAL.exec(s.once)!.map(Number) as number[];
  return zoned({ y: y!, m: m!, d: d!, h: h!, mi: mi! }, s.tz);
}

/** The newest slot at or before `now`, or null. */
export function lastSlot(s: Schedule, now: number): number | null {
  if ("once" in s) {
    const t = onceAt(s);
    return t <= now ? t : null;
  }
  const w = wall(now, s.tz);
  for (const day of runDays(s, dayIndex(w.y, w.m, w.d), -1)) {
    const t = slotOn(day, s.at, s.tz);
    if (t <= now) return t;
  }
  return null;
}

/** The next slot after `now`, or null (a one-off already past). */
export function nextSlot(s: Schedule, now: number): number | null {
  if ("once" in s) {
    const t = onceAt(s);
    return t > now ? t : null;
  }
  const w = wall(now, s.tz);
  for (const day of runDays(s, dayIndex(w.y, w.m, w.d), 1)) {
    const t = slotOn(day, s.at, s.tz);
    if (t > now) return t;
  }
  return null;
}

/** The slot due now, as an ISO time: the newest one at or before `now` that
 *  came after `since` and that no run has filled. Null when nothing is due. */
export function dueSlot(s: Schedule, since: string | undefined, now: number, filled: ReadonlySet<string>): string | null {
  const t = lastSlot(s, now);
  if (t === null) return null;
  const from = since ? Date.parse(since) : NaN;
  if (Number.isFinite(from) && t <= from) return null;
  const iso = new Date(t).toISOString();
  return filled.has(iso) ? null : iso;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function clock(at: string): string {
  const [h, mi] = at.split(":") as [string, string];
  return `${Number(h)}:${mi}`;
}

function ordinal(n: number): string {
  const s = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th";
  return `${n}${s}`;
}

function list(words: string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** "Every day at 6:00", "Every 2 days at 6:00", "Mondays and Fridays at 9:00",
 *  "Weekdays at 9:00", "Every 2 weeks on Monday at 9:00", "Monthly on the 1st
 *  at 9:00", "Every 3 months on the 1st at 9:00", "Once, 13 Nov at 8:00". */
export function describeSchedule(s: Schedule): string {
  if ("once" in s) {
    const [, y, m, d, h, mi] = LOCAL.exec(s.once)!;
    const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
    return `Once, ${date} at ${clock(`${h}:${mi}`)}`;
  }
  const n = s.interval ?? 1;
  const at = `at ${clock(s.at)}`;
  if (s.every === "day") return n === 1 ? `Every day ${at}` : `Every ${n} days ${at}`;
  if (s.every === "month") return `${n === 1 ? "Monthly" : `Every ${n} months`} on the ${ordinal(s.date)} ${at}`;
  // Monday first, as a week reads.
  const days = [...s.days].sort((a, b) => mod(a - 1, 7) - mod(b - 1, 7));
  const key = days.join("");
  if (n === 1) {
    if (key === "1234560") return `Every day ${at}`;
    if (key === "12345") return `Weekdays ${at}`;
    if (key === "60") return `Weekends ${at}`;
    return `${list(days.map((d) => `${DAYS[d]}s`))} ${at}`;
  }
  return `Every ${n} weeks on ${list(days.map((d) => DAYS[d]!))} ${at}`;
}

/** Two schedules the same, field for field. */
export function sameSchedule(a: Schedule | undefined, b: Schedule | undefined): boolean {
  const flat = (s: Schedule | undefined) => (s ? JSON.stringify(Object.entries(s).sort(([x], [y]) => x.localeCompare(y))) : "null");
  return flat(a) === flat(b);
}

/** The next `n` slots after `now`: a preview of when it runs. */
export function upcomingSlots(s: Schedule, now: number, n: number): number[] {
  const out: number[] = [];
  let t = now;
  for (let i = 0; i < n; i++) {
    const next = nextSlot(s, t);
    if (next === null) break;
    out.push(next);
    t = next;
  }
  return out;
}
