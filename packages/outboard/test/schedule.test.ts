// Schedules: a task's words go to General updates on their own. No
// store records a run: a run is a thread carrying the slot it filled, so a
// tick works out what's due from the threads, and a second tick finds it done.

import { afterEach, describe, expect, it, vi } from "vitest";
import { patchConfig } from "../src/server/config.js";
import { describeSchedule, dueSlot, lastSlot, nextSlot, parseSchedule, sameSchedule, upcomingSlots, type Schedule } from "../src/server/schedule.js";
import type { EditableSettings, Thread } from "../src/server/types.js";
import { ORIGIN, client, signIn, testOutboard } from "./helpers.js";

const at = (iso: string) => Date.parse(iso);
const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());

describe("a schedule's slots", () => {
  it("parses what outboard.json may hold and says what's wrong with the rest", () => {
    expect(parseSchedule({ every: "day", at: "09:00", tz: "Europe/London" })).toEqual({ ok: true, schedule: { every: "day", at: "09:00", tz: "Europe/London" } });
    expect(parseSchedule({ every: "week", at: "09:00", days: [5, 1, 1], tz: "UTC", date: 4 })).toEqual({ ok: true, schedule: { every: "week", days: [1, 5], at: "09:00", tz: "UTC" } });
    // One day, as a first draft wrote it, reads as a list of one.
    expect(parseSchedule({ every: "week", at: "09:00", day: 1, tz: "UTC" })).toMatchObject({ ok: true, schedule: { days: [1] } });
    // An interval of 1 is left out.
    expect(parseSchedule({ every: "day", interval: 1, start: "2026-11-09", at: "09:00", tz: "UTC" })).toEqual({ ok: true, schedule: { every: "day", start: "2026-11-09", at: "09:00", tz: "UTC" } });
    expect(parseSchedule({ every: "day", interval: 2, start: "2026-11-09", at: "09:00", tz: "UTC" })).toEqual({ ok: true, schedule: { every: "day", interval: 2, start: "2026-11-09", at: "09:00", tz: "UTC" } });
    expect(parseSchedule({ every: "day", interval: 0, at: "09:00", tz: "UTC" })).toMatchObject({ ok: false });
    expect(parseSchedule({ every: "day", interval: 1.5, at: "09:00", tz: "UTC" })).toMatchObject({ ok: false });
    expect(parseSchedule({ every: "week", days: [], at: "09:00", tz: "UTC" })).toMatchObject({ ok: false });
    expect(parseSchedule({ once: "2026-11-13T08:00", tz: "UTC" }).ok).toBe(true);
    expect(parseSchedule({ every: "day", at: "9am", tz: "UTC" })).toMatchObject({ ok: false });
    expect(parseSchedule({ every: "day", at: "09:00", tz: "Mars/Olympus" })).toMatchObject({ ok: false });
    expect(parseSchedule({ every: "month", at: "09:00", date: 31, tz: "UTC" })).toMatchObject({ ok: false });
    expect(parseSchedule({ every: "week", at: "09:00", days: [7], tz: "UTC" })).toMatchObject({ ok: false });
    expect(parseSchedule({ every: "hour", at: "09:00", tz: "UTC" })).toMatchObject({ ok: false });
  });

  it("finds the slot before and after now, daily, weekly and monthly", () => {
    const daily: Schedule = { every: "day", at: "09:00", tz: "UTC" };
    expect(iso(lastSlot(daily, at("2026-11-09T08:59:00Z")))).toBe("2026-11-08T09:00:00.000Z");
    expect(iso(lastSlot(daily, at("2026-11-09T09:00:00Z")))).toBe("2026-11-09T09:00:00.000Z");
    expect(iso(nextSlot(daily, at("2026-11-09T09:00:00Z")))).toBe("2026-11-10T09:00:00.000Z");
    // 9 November 2026 is a Monday.
    const mondays: Schedule = { every: "week", at: "09:00", days: [1], tz: "UTC" };
    expect(iso(lastSlot(mondays, at("2026-11-12T12:00:00Z")))).toBe("2026-11-09T09:00:00.000Z");
    expect(iso(nextSlot(mondays, at("2026-11-12T12:00:00Z")))).toBe("2026-11-16T09:00:00.000Z");
    const monthly: Schedule = { every: "month", at: "06:30", date: 1, tz: "UTC" };
    expect(iso(lastSlot(monthly, at("2026-11-07T00:00:00Z")))).toBe("2026-11-01T06:30:00.000Z");
    expect(iso(nextSlot(monthly, at("2026-12-31T23:00:00Z")))).toBe("2027-01-01T06:30:00.000Z");
    const once: Schedule = { once: "2026-11-13T08:00", tz: "UTC" };
    expect(iso(nextSlot(once, at("2026-11-07T00:00:00Z")))).toBe("2026-11-13T08:00:00.000Z");
    expect(nextSlot(once, at("2026-11-14T00:00:00Z"))).toBeNull();
    expect(lastSlot(once, at("2026-11-07T00:00:00Z"))).toBeNull();
  });

  it("repeats every so many days, weeks or months, counted from its start, on any days of the week", () => {
    // Every other day from Monday 9 November: the 9th, 11th, 13th…
    const other: Schedule = { every: "day", interval: 2, start: "2026-11-09", at: "09:00", tz: "UTC" };
    expect(iso(lastSlot(other, at("2026-11-12T12:00:00Z")))).toBe("2026-11-11T09:00:00.000Z");
    expect(iso(nextSlot(other, at("2026-11-11T09:00:00Z")))).toBe("2026-11-13T09:00:00.000Z");
    // Nothing before its start.
    expect(iso(nextSlot(other, at("2026-11-01T00:00:00Z")))).toBe("2026-11-09T09:00:00.000Z");
    expect(lastSlot(other, at("2026-11-08T12:00:00Z"))).toBeNull();
    // Mondays and Fridays.
    const monFri: Schedule = { every: "week", days: [1, 5], at: "09:00", tz: "UTC" };
    expect(iso(nextSlot(monFri, at("2026-11-10T00:00:00Z")))).toBe("2026-11-13T09:00:00.000Z");
    expect(iso(nextSlot(monFri, at("2026-11-13T10:00:00Z")))).toBe("2026-11-16T09:00:00.000Z");
    // Every other week, on Tuesday, set on Thursday 12 November: the first
    // Tuesday after is the 17th, then 1 December.
    const fortnight: Schedule = { every: "week", days: [2], interval: 2, start: "2026-11-12", at: "09:00", tz: "UTC" };
    expect(iso(nextSlot(fortnight, at("2026-11-12T00:00:00Z")))).toBe("2026-11-17T09:00:00.000Z");
    expect(iso(nextSlot(fortnight, at("2026-11-17T10:00:00Z")))).toBe("2026-12-01T09:00:00.000Z");
    expect(iso(lastSlot(fortnight, at("2026-11-30T00:00:00Z")))).toBe("2026-11-17T09:00:00.000Z");
    // Set on a Sunday, every 2 weeks on Monday and Friday begins the next day.
    const sunday: Schedule = { every: "week", days: [1, 5], interval: 2, start: "2026-11-08", at: "09:00", tz: "UTC" };
    expect(iso(nextSlot(sunday, at("2026-11-08T12:00:00Z")))).toBe("2026-11-09T09:00:00.000Z");
    expect(iso(nextSlot(sunday, at("2026-11-13T10:00:00Z")))).toBe("2026-11-23T09:00:00.000Z");
    // Every three months on the 1st, from November: February, May…
    const quarterly: Schedule = { every: "month", date: 1, interval: 3, start: "2026-11-01", at: "09:00", tz: "UTC" };
    expect(iso(nextSlot(quarterly, at("2026-11-02T00:00:00Z")))).toBe("2027-02-01T09:00:00.000Z");
    expect(iso(lastSlot(quarterly, at("2027-04-15T00:00:00Z")))).toBe("2027-02-01T09:00:00.000Z");
    // Every day, from a day chosen: nothing before it.
    const later: Schedule = { every: "day", start: "2026-11-20", at: "09:00", tz: "UTC" };
    expect(iso(nextSlot(later, at("2026-11-08T12:00:00Z")))).toBe("2026-11-20T09:00:00.000Z");
    expect(lastSlot(later, at("2026-11-19T12:00:00Z"))).toBeNull();
    expect(upcomingSlots(monFri, at("2026-11-10T00:00:00Z"), 3).map(iso)).toEqual(["2026-11-13T09:00:00.000Z", "2026-11-16T09:00:00.000Z", "2026-11-20T09:00:00.000Z"]);
    expect(sameSchedule(other, { ...other, start: "2026-11-10" })).toBe(false);
  });

  it("keeps 9:00 at 9:00 in its own zone across daylight saving", () => {
    const london: Schedule = { every: "day", at: "09:00", tz: "Europe/London" };
    // British Summer Time ended on 25 October 2026.
    expect(iso(lastSlot(london, at("2026-10-24T12:00:00Z")))).toBe("2026-10-24T08:00:00.000Z");
    expect(iso(lastSlot(london, at("2026-10-26T12:00:00Z")))).toBe("2026-10-26T09:00:00.000Z");
    // 2:30 doesn't exist in New York on 8 March 2026: it runs just after the gap.
    const gap: Schedule = { every: "day", at: "02:30", tz: "America/New_York" };
    const t = lastSlot(gap, at("2026-03-08T12:00:00Z"))!;
    expect(t).toBeGreaterThanOrEqual(at("2026-03-08T07:00:00Z"));
    expect(t).toBeLessThanOrEqual(at("2026-03-08T07:30:00Z"));
    // 1:30 comes twice on 1 November 2026 there: it runs on the first.
    const twice: Schedule = { every: "day", at: "01:30", tz: "America/New_York" };
    expect(iso(lastSlot(twice, at("2026-11-01T12:00:00Z")))).toBe("2026-11-01T05:30:00.000Z");
  });

  it("is due once for the newest slot after it was set, and never for one a run filled", () => {
    const daily: Schedule = { every: "day", at: "09:00", tz: "UTC" };
    const now = at("2026-11-12T10:00:00Z");
    expect(dueSlot(daily, "2026-11-09T12:00:00Z", now, new Set())).toBe("2026-11-12T09:00:00.000Z");
    // Days missed run once, late: only the newest.
    expect(dueSlot(daily, "2026-11-01T00:00:00Z", now, new Set())).toBe("2026-11-12T09:00:00.000Z");
    expect(dueSlot(daily, "2026-11-12T09:30:00Z", now, new Set())).toBeNull();
    expect(dueSlot(daily, undefined, now, new Set(["2026-11-12T09:00:00.000Z"]))).toBeNull();
  });

  it("reads as a line", () => {
    expect(describeSchedule({ every: "week", at: "09:00", days: [1], tz: "UTC" })).toBe("Mondays at 9:00");
    expect(describeSchedule({ every: "week", at: "09:00", days: [5, 1], tz: "UTC" })).toBe("Mondays and Fridays at 9:00");
    expect(describeSchedule({ every: "week", at: "09:00", days: [1, 2, 3, 4, 5], tz: "UTC" })).toBe("Weekdays at 9:00");
    expect(describeSchedule({ every: "week", at: "09:00", days: [0, 1, 3], interval: 2, tz: "UTC" })).toBe("Every 2 weeks on Monday, Wednesday and Sunday at 9:00");
    expect(describeSchedule({ every: "day", interval: 2, at: "06:00", tz: "UTC" })).toBe("Every 2 days at 6:00");
    expect(describeSchedule({ every: "month", interval: 3, at: "09:00", date: 1, tz: "UTC" })).toBe("Every 3 months on the 1st at 9:00");
    expect(describeSchedule({ every: "day", at: "06:00", tz: "UTC" })).toBe("Every day at 6:00");
    expect(describeSchedule({ every: "month", at: "09:00", date: 2, tz: "UTC" })).toBe("Monthly on the 2nd at 9:00");
    expect(describeSchedule({ once: "2026-11-13T08:00", tz: "UTC" })).toBe("Once, 13 Nov at 8:00");
  });
});

const AUDIT = { id: "daily-audit", name: "Daily audit", prompt: "Check every price against the claims.", agent: "claude" };
const DAILY = { every: "day", at: "09:00", tz: "UTC" } as const;
const AGENTS = { agents: [{ id: "claude", name: "Claude" }] };

describe("saving a schedule", () => {
  it("belongs to whoever made the task, counts from when it was set; left out keeps it, null takes it away", () => {
    const set = patchConfig(AGENTS, { tasks: [{ ...AUDIT, schedule: DAILY }] }, [], { by: "cobie", now: "2026-11-09T08:00:00.000Z" });
    // It starts today, as nothing chose a day.
    const FROM = { ...DAILY, start: "2026-11-09" };
    expect(set.ok && set.raw.tasks).toEqual([{ ...AUDIT, schedule: FROM, owner: "cobie", since: "2026-11-09T08:00:00.000Z" }]);
    const raw = set.ok ? set.raw : {};
    // Someone else renames it, sending what Settings read: it stays Cobie's.
    const renamed = patchConfig(raw, { tasks: [{ ...AUDIT, name: "Audit", schedule: DAILY, owner: "ana", since: "2020-01-01T00:00:00.000Z" }] }, [], { by: "ana" });
    expect(renamed.ok && renamed.raw.tasks).toEqual([{ ...AUDIT, name: "Audit", schedule: FROM, owner: "cobie", since: "2026-11-09T08:00:00.000Z" }]);
    const kept = patchConfig(raw, { tasks: [AUDIT] }, [], { by: "ana" });
    expect(kept.ok && kept.raw.tasks).toEqual([{ ...AUDIT, schedule: FROM, owner: "cobie", since: "2026-11-09T08:00:00.000Z" }]);
    // A change of time counts from then, and stays Cobie's: whoever made a task owns it.
    const moved = patchConfig(raw, { tasks: [{ ...AUDIT, schedule: { ...DAILY, at: "10:00" } }] }, [], { by: "ana", now: "2026-11-10T00:00:00.000Z" });
    expect(moved.ok && moved.raw.tasks).toEqual([{ ...AUDIT, schedule: { ...FROM, at: "10:00" }, owner: "cobie", since: "2026-11-10T00:00:00.000Z" }]);
    const off = patchConfig(raw, { tasks: [{ ...AUDIT, schedule: null }] }, [], { by: "ana" });
    expect(off.ok && off.raw.tasks).toEqual([{ ...AUDIT, owner: "cobie" }]);
    expect(patchConfig(AGENTS, { tasks: [{ ...AUDIT, schedule: { every: "day", at: "25:00", tz: "UTC" } }] }, [], { by: "cobie" }).ok).toBe(false);
    expect(patchConfig(AGENTS, { tasks: [{ ...AUDIT, schedule: DAILY }] }, []).ok).toBe(false);
    // It starts on the day chosen; one already past, or none, is today in its own zone.
    const first = (r: ReturnType<typeof patchConfig>) => r.ok && (r.raw.tasks as { schedule: unknown }[])[0]!.schedule;
    const past = patchConfig(AGENTS, { tasks: [{ ...AUDIT, schedule: { every: "day", interval: 2, start: "2020-01-01", at: "09:00", tz: "Pacific/Auckland" } }] }, [], { by: "cobie", now: "2026-11-09T20:00:00.000Z" });
    expect(first(past)).toEqual({ every: "day", interval: 2, start: "2026-11-10", at: "09:00", tz: "Pacific/Auckland" });
    const chosen = patchConfig(AGENTS, { tasks: [{ ...AUDIT, schedule: { ...DAILY, start: "2026-12-01" } }] }, [], { by: "cobie", now: "2026-11-09T20:00:00.000Z" });
    expect(first(chosen)).toEqual({ every: "day", start: "2026-12-01", at: "09:00", tz: "UTC" });
    // Saved again as it was, a start now past stays.
    const again = patchConfig({ ...AGENTS, tasks: [{ ...AUDIT, schedule: { ...DAILY, start: "2026-11-01" }, owner: "cobie", since: "2026-11-01T00:00:00.000Z" }] }, { tasks: [{ ...AUDIT, name: "Renamed", schedule: { ...DAILY, start: "2026-11-01" } }] }, [], { by: "ana", now: "2026-11-09T20:00:00.000Z" });
    expect(first(again)).toEqual({ ...DAILY, start: "2026-11-01" });
  });
});

describe("the tick", () => {
  afterEach(() => vi.useRealTimers());

  it("posts a due task's words to General updates as its owner, once per slot", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-11-09T08:00:00Z"));
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const saved = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { tasks: [{ ...AUDIT, schedule: DAILY }] });
    expect(saved.status).toBe(200);
    expect(saved.body.tasks[0]).toMatchObject({ schedule: DAILY, owner: "cobie", since: "2026-11-09T08:00:00.000Z" });
    expect(await outboard.tick()).toEqual([]);

    vi.setSystemTime(at("2026-11-09T09:05:00Z"));
    const opened = await outboard.tick();
    expect(opened).toHaveLength(1);
    const { body } = await cobie.json<{ threads: Thread[] }>("GET", "/outboard/api/threads?scope=main");
    const run = body.threads.find((t) => t.id === opened[0])!;
    expect(run.anchor).toBeNull();
    expect(run.task).toEqual({ id: "daily-audit", name: "Daily audit", slot: "2026-11-09T09:00:00.000Z" });
    expect(run.comments[0]).toMatchObject({ author: "cobie", body: "@claude Check every price against the claims." });
    expect(run.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
    // The slot is filled: nothing more until tomorrow's.
    expect(await outboard.tick()).toEqual([]);
    vi.setSystemTime(at("2026-11-10T09:01:00Z"));
    expect(await outboard.tick()).toHaveLength(1);
  });

  it("answers anyone at its URL, opening only what's due", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-11-09T08:00:00Z"));
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("PUT", "/outboard/api/settings", { tasks: [{ ...AUDIT, schedule: DAILY }] });
    vi.setSystemTime(at("2026-11-09T09:05:00Z"));
    const res = await client(outboard).json<{ opened: string[] }>("POST", "/outboard/api/tasks/tick");
    expect(res.status).toBe(200);
    expect(res.body.opened).toHaveLength(1);
    expect((await client(outboard).json<{ opened: string[] }>("POST", "/outboard/api/tasks/tick")).body.opened).toEqual([]);
    const elsewhere = await outboard.handle(new Request(`${ORIGIN}/outboard/api/tasks/tick`, { method: "POST", headers: { origin: "https://evil.example" } }));
    expect(elsewhere?.status).toBe(403);
  });

  it("skips a task whose owner can no longer ask agents for work", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-11-09T08:00:00Z"));
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("PUT", "/outboard/api/settings", { tasks: [{ ...AUDIT, schedule: DAILY }] });
    // Bo, a commenter, owns it now: their role asks agents for nothing.
    const raw = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/outboard.json"))!));
    raw.tasks[0].owner = "bo";
    raw.roles = { admin: {}, editor: {}, commenter: { agent: "none" } };
    await store.commit("main", [{ path: "outboard/outboard.json", content: new TextEncoder().encode(JSON.stringify(raw)) }], "test", { name: "t", email: "t@example.com" });
    vi.setSystemTime(at("2026-11-09T09:05:00Z"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await outboard.tick()).toEqual([]);
    warn.mockRestore();
  });
});
