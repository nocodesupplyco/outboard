// Publishing, step by step. Publish is one request that reports each
// step as the server takes it — the content check, the release marked
// published, its changes merged into the live branch — and on a hosted site
// the live site's build follows, read from what the host reports to GitHub
// and what the live site says it serves. The dock shows where it is: a
// sentence and a bar, measured against how long the last build took. Nothing
// is stored anywhere new: the steps ride the publish's own answer, and the
// build is asked of what already says (`GET /outboard/api/published`).

import type { PublishedBuild, PublishStep } from "../server/types.js";
import { ApiError } from "./api.js";
import { announce, awaitBuild, flash, followPublished, getApi, poll, refreshSession } from "./actions.js";
import { GENERAL_NAME } from "./format.js";
import { store } from "./store.js";

/** Where a publish is: a server step, then (hosted) the live site's build. */
export type PublishPhase = PublishStep | "waiting" | "building" | "going-live";

export interface Publishing {
  slug: string;
  name: string;
  phase: PublishPhase;
  /** When this phase began here (ms). */
  since: number;
  /** A hosted site: a build follows the merge, so the server steps are the bar's first part. */
  hosted: boolean;
  /** The live branch's commit the build is of, once merged. */
  commit?: string;
  /** When the changes reached the live branch (ms): what its build starts from. */
  merged?: number;
  /** When the host started the build (ms), and how long the last one took. */
  startedAt?: number;
  typicalMs?: number;
  /** Hidden by its ✕: it goes on, and says when it's done. */
  hidden?: boolean;
}

/** How often the build is asked after; how long before giving up asking. */
const ASK_EVERY = 3000;
const GIVE_UP = 15 * 60_000;
/** A build with nothing to measure against: about a minute (the measure of a Workers Build). */
const TYPICAL = 60_000;
/** A host that says nothing of its builds (a token that can't read its
 *  checks): after this long waiting, the build the merge set off is taken
 *  as under way, so the bar keeps moving until the live site serves it. */
const UNREPORTED = 9000;
const KEY = "outboard-publishing";
/** How long this site's last publish took to go live, kept by the browser:
 *  what the next is measured against when the host gives no measure. */
const TOOK_KEY = "outboard-publish-took";

function lastTook(): number | undefined {
  try {
    const ms = Number(localStorage.getItem(TOOK_KEY));
    return ms >= 5000 && ms <= GIVE_UP ? ms : undefined;
  } catch {
    return undefined;
  }
}

/** A publish still waiting on a host that reports no build: the build it
 *  is taken to be in, from the merge and against the last publish. */
export function unreportedBuild(p: Publishing, now: number, took: number | undefined = lastTook()): Pick<Publishing, "startedAt" | "typicalMs"> | null {
  if (p.phase !== "waiting" || now - p.since < UNREPORTED) return null;
  return { startedAt: p.merged ?? p.since, ...(took ? { typicalMs: took } : {}) };
}

const LABEL: Record<PublishPhase, string> = {
  check: "Checking the content",
  save: "Saving the release",
  merge: "Publishing the changes",
  switch: `Back to ${GENERAL_NAME}`,
  waiting: "Waiting for the site to start building",
  building: "Building the live site",
  "going-live": "Putting the new build live",
};

/** The sentence the dock shows for a phase. */
export function publishLabel(p: Publishing): string {
  return LABEL[p.phase];
}

// Each phase's span of the bar. With a build to follow, the server's steps
// are its first quarter — they take seconds, the build a minute or two.
const SPANS: Record<"local" | "hosted", Partial<Record<PublishPhase, [number, number]>>> = {
  local: { check: [0, 0.3], save: [0.3, 0.5], merge: [0.5, 0.85], switch: [0.85, 0.97] },
  hosted: { check: [0, 0.1], save: [0.1, 0.16], merge: [0.16, 0.24], switch: [0.24, 0.26], waiting: [0.26, 0.32], building: [0.32, 0.95], "going-live": [0.95, 0.99] },
};

/** How far along it is, 0–1: a phase's share fills as its time goes, never
 *  past its end — the build's measured against the last one, the rest
 *  easing toward their end, so the bar always moves and never jumps back. */
export function publishProgress(p: Publishing, now: number): number {
  const [from, to] = SPANS[p.hosted ? "hosted" : "local"][p.phase] ?? [0, 1];
  let share: number;
  if (p.phase === "building") {
    const elapsed = now - (p.startedAt ?? p.since);
    const typical = p.typicalMs ?? TYPICAL;
    // Linear to 90% of the usual time, then easing: a slow build slows down, never stops.
    const t = elapsed / typical;
    share = t < 0.9 ? t : 0.9 + 0.1 * (1 - Math.exp(-(t - 0.9) * 3));
  } else share = 1 - Math.exp(-(now - p.since) / (p.phase === "waiting" ? 8000 : 1500));
  return from + (to - from) * Math.max(0, Math.min(0.98, share));
}

function set(next: Publishing | null): void {
  store.set({ publishing: next });
  try {
    if (next?.commit) sessionStorage.setItem(KEY, JSON.stringify({ ...next, at: Date.now() }));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage refused: it just won't resume on another page */
  }
}

function to(phase: PublishPhase, extra: Partial<Publishing> = {}): void {
  const p = store.get().publishing;
  if (!p) return;
  if (p.phase === phase && Object.keys(extra).length === 0) return;
  set({ ...p, ...extra, phase, since: p.phase === phase ? p.since : Date.now() });
}

/** Publish a release, its progress in the dock until the live site shows it.
 *  Resolves once the server has published it; a refusal throws, the dock
 *  saying why. */
export async function publishRelease(slug: string, name: string): Promise<void> {
  const session = store.get().session;
  set({ slug, name, phase: "check", since: Date.now(), hosted: !!session?.hosted });
  announce(`Publishing ${name}.`);
  let commit: string | null | undefined;
  try {
    const res = await getApi().publish(slug, (step) => to(step));
    commit = res.commit;
    if (res.note) flash(res.note);
  } catch (e) {
    set(null);
    store.set({ notice: e instanceof Error ? e.message : "Couldn’t publish." });
    throw e;
  }
  await refreshSession().catch(() => undefined);
  void poll();
  if (!session?.hosted || !commit) return done(name, false);
  to("waiting", { commit, merged: Date.now() });
  void follow(Date.now());
}

/** A publish this tab was following when it left the page: picked up again. */
export function resumePublishing(): void {
  let saved: (Publishing & { at: number }) | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as (Publishing & { at: number }) | null;
  } catch {
    saved = null;
  }
  if (!saved?.commit || Date.now() - saved.at > GIVE_UP) return set(null);
  const { at: _at, ...p } = saved;
  set(p);
  void follow(saved.at);
}

/** Ask after the build until the live site shows it. */
async function follow(began: number): Promise<void> {
  for (;;) {
    const p = store.get().publishing;
    if (!p?.commit) return;
    let answer: PublishedBuild | null = null;
    try {
      answer = await getApi().published(p.commit);
    } catch (e) {
      // Signed out, or the commit unknown: nothing more to follow.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) return done(p.name, false);
    }
    if (answer?.state === "live") return done(p.name, true, p.merged);
    if (answer?.state === "failed") {
      set(null);
      store.set({ notice: `“${p.name}” published, but the live site’s build failed, so it still shows the version before. The host’s build log says why.` });
      return;
    }
    if (answer?.state === "building") {
      const startedAt = answer.startedAt ? Date.parse(answer.startedAt) : undefined;
      to("building", { ...(startedAt ? { startedAt } : {}), ...(answer.typicalMs ? { typicalMs: answer.typicalMs } : {}) });
    }
    // No word of a build, and the live site will say when it serves it: building.
    const assumed = answer?.state === "waiting" ? unreportedBuild(p, Date.now()) : null;
    if (assumed) to("building", assumed);
    // Built, the live site not serving it yet: the last step.
    if (answer?.state === "built") to("going-live");
    if (Date.now() - began > GIVE_UP) {
      set(null);
      flash(`Published “${p.name}”. The site hasn’t said it’s live yet; it will be once its build finishes.`);
      return;
    }
    await new Promise((r) => setTimeout(r, ASK_EVERY));
  }
}

function done(name: string, built: boolean, merged?: number): void {
  set(null);
  if (built && merged) {
    try {
      localStorage.setItem(TOOK_KEY, String(Date.now() - merged));
    } catch {
      /* storage refused: the next is measured against a minute */
    }
  }
  flash(built ? `Published “${name}”. It’s live.` : `Published “${name}”`);
  announce(`${name} is published.`);
  // On the live site itself: its page reloads into the new build.
  if (built) {
    awaitBuild();
    void followPublished();
  }
}
