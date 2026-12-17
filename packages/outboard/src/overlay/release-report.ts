// The release view's report, kept like the index: one copy
// per release, read once however many ask at the same moment, and
// remembered in this browser with the server's ETag. Review opens on what
// it showed last — going to another panel and back, or to another page of
// the site — and checks behind it; the server answers 304 unless the
// release, its base, its comments or its record moved, so an unchanged
// release costs one small request and no work. Storage off (a private
// window) just means a new visit reads before it shows.

import { useEffect, useState } from "react";
import { getApi } from "./actions.js";
import type { ReleaseReport } from "./release.js";
import { useApp } from "./store.js";

/** `.2`: a change carries its group; a report remembered without them is read again. */
const KEY = "outboard.releaseReport.2";
/** Releases remembered: the few someone reviews in turn. */
const KEEP = 4;

interface Kept {
  report: ReleaseReport;
  etag: string | null;
  /** The summary someone asked for, kept while the changes it was written from stand. */
  summary?: string;
}

/** What a summary was written from: each change, its state and its size. */
const changesOf = (r: ReleaseReport) => JSON.stringify([r.content.map((c) => [c.file, c.status, c.items.length]), r.code.map((c) => [c.file, c.status, c.added, c.removed, c.bytes ?? 0])]);

const known = new Map<string, Kept>();
let stored = false;
const reading = new Map<string, Promise<ReleaseReport>>();
const listeners = new Set<() => void>();

function fromStorage(): void {
  if (stored) return;
  stored = true;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as [string, Kept][];
    if (Array.isArray(raw)) for (const [slug, k] of raw) if (typeof slug === "string" && k?.report && Array.isArray(k.report.content) && !known.has(slug)) known.set(slug, k);
  } catch {
    /* nothing remembered */
  }
}

function remember(slug: string, kept: Kept): void {
  known.delete(slug);
  known.set(slug, kept);
  while (known.size > KEEP) known.delete(known.keys().next().value!);
  try {
    localStorage.setItem(KEY, JSON.stringify([...known]));
  } catch {
    /* too big, or storage off: kept for this visit */
  }
}

/** The report last read for a release, if any. */
export function peekReport(slug: string): ReleaseReport | null {
  fromStorage();
  return known.get(slug)?.report ?? null;
}

/** The summary kept for a release's changes as they stand, if one was asked for. */
export function peekSummary(slug: string): string | null {
  fromStorage();
  return known.get(slug)?.summary ?? null;
}

/** Keep a summary with the report it was written from. */
export function keepSummary(slug: string, summary: string): void {
  const had = known.get(slug);
  if (!had) return;
  remember(slug, { ...had, summary });
  for (const l of listeners) l();
}

/** Check a release's report against the server; asks made while one is out share it. Rejects with the server's reason. */
export function loadReport(slug: string): Promise<ReleaseReport> {
  const out = reading.get(slug);
  if (out) return out;
  fromStorage();
  const p = getApi()
    .releaseReport(slug, known.get(slug)?.etag ?? null)
    .then((res) => {
      const had = known.get(slug);
      if (res === null && had) return had.report;
      if (res === null) throw new Error("Couldn’t read the release.");
      remember(slug, { ...res, ...(had?.summary && changesOf(had.report) === changesOf(res.report) ? { summary: had.summary } : {}) });
      for (const l of listeners) l();
      return res.report;
    })
    .finally(() => reading.delete(slug));
  reading.set(slug, p);
  return p;
}

/**
 * A release's report: the one last read at once, then a check — when the
 * view opens, and while it is open whenever the release's comments or its
 * changed files move (an agent's reply, a save, a poll that saw someone
 * else's). `reload` checks now, after a change of the view's own.
 */
export function useReleaseReport(slug: string): { report: ReleaseReport | null; error: string | null; reload: () => Promise<void> } {
  const [, bump] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Only the active release's comments and files are polled; another's is checked when its view opens.
  const threads = useApp((s) => (s.scope === slug ? s.threads : null));
  const changed = useApp((s) => (s.scope === slug ? (s.session?.changed ?? null) : null));
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  const reload = async () => {
    try {
      await loadReport(slug);
      setError(null);
    } catch (e) {
      // A check that fails behind a report already shown keeps it quietly; the next one tries again.
      if (!peekReport(slug)) setError(e instanceof Error ? e.message : "Couldn’t read the release.");
    }
  };
  useEffect(() => {
    setError(null);
  }, [slug]);
  useEffect(() => {
    void reload();
  }, [slug, threads, changed]); // eslint-disable-line react-hooks/exhaustive-deps
  return { report: peekReport(slug), error, reload };
}
