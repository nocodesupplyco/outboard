// The site's index (contracts §6) as every panel reads it: one
// copy for Content, Search, the canvas and the view menu, read once however
// many of them ask at the same moment, and remembered in this browser by
// scope so a panel opens on what it showed last time while a fresh read
// follows behind. Any storage failure (a private window, storage turned off)
// just means the first open of a visit reads before it shows.

import { useEffect, useState } from "react";
import type { ContentIndex } from "../server/types.js";
import { applyOps, emptyStructure, type Structure, type StructureOp } from "../server/structure.js";
import { getApi, notify } from "./actions.js";
import { store, useApp } from "./store.js";

const KEY = "outboard.index";
/** Scopes remembered: the few releases someone moves between. */
const KEEP = 4;

const known = new Map<string, ContentIndex>();
let stored = false;
const reading = new Map<string, Promise<ContentIndex | null>>();
const listeners = new Set<() => void>();

function fromStorage(): void {
  if (stored) return;
  stored = true;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as [string, ContentIndex][];
    if (Array.isArray(raw)) for (const [scope, idx] of raw) if (typeof scope === "string" && idx && Array.isArray(idx.pages) && !known.has(scope)) known.set(scope, idx);
  } catch {
    /* nothing remembered */
  }
}

function remember(scope: string, idx: ContentIndex): void {
  known.delete(scope);
  known.set(scope, idx);
  while (known.size > KEEP) known.delete(known.keys().next().value!);
  try {
    localStorage.setItem(KEY, JSON.stringify([...known]));
  } catch {
    /* too big, or storage off: kept for this visit */
  }
}

/** The index last read for a scope (the active one by default), if any. */
export function peekIndex(scope = store.get().scope): ContentIndex | null {
  fromStorage();
  return known.get(scope) ?? null;
}

/** Read the index for the active scope; asks made while one read is out share it. */
export function loadIndex(): Promise<ContentIndex | null> {
  const scope = store.get().scope;
  const out = reading.get(scope);
  if (out) return out;
  const p = getApi()
    .index()
    .then((idx) => {
      remember(scope, idx);
      // A fresh read holds every arrangement saved so far; one still saving stays shown over it.
      if (saving === 0) arranged = null;
      for (const l of listeners) l();
      return idx;
    })
    .catch(() => peekIndex(scope))
    .finally(() => reading.delete(scope));
  reading.set(scope, p);
  return p;
}

/** The index read most recently for any scope: a release's pages are mostly the site's. */
function latest(): ContentIndex | null {
  fromStorage();
  return [...known.values()].at(-1) ?? null;
}

/** The index for the active scope: what was last read at once (another scope's, on a first visit to one), then a fresh read once per mount. */
export function useIndex(): ContentIndex | null {
  const scope = useApp((s) => s.scope);
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  useEffect(() => {
    void loadIndex();
  }, [scope]);
  return withArrangement(peekIndex(scope) ?? latest());
}

// ------------------------------------------------------- arranging

// The Content panel's arrangement as this tab last changed it, shown at once
// over the index's while its saves go out one after another; null once the
// server's answer is in every index kept.
let arranged: Structure | null = null;
let saving = 0;
let queue: Promise<unknown> = Promise.resolve();
const merged = new WeakMap<ContentIndex, { s: Structure; idx: ContentIndex }>();

function withArrangement(idx: ContentIndex | null): ContentIndex | null {
  if (!idx || !arranged) return idx;
  const m = merged.get(idx);
  if (m?.s === arranged) return m.idx;
  const out = { ...idx, structure: arranged };
  merged.set(idx, { s: arranged, idx: out });
  return out;
}

/** Arrange Content: the panel changes now, the save follows; a failed one puts back what the repository holds. */
export function arrangeContent(ops: StructureOp[]): void {
  const base = arranged ?? (peekIndex() ?? latest())?.structure ?? emptyStructure();
  arranged = applyOps(base, ops);
  for (const l of listeners) l();
  saving++;
  queue = queue.then(() =>
    getApi()
      .arrange(ops)
      .then(({ structure }) => {
        if (--saving > 0) return;
        // The arrangement is the site's, whatever the release: every index kept takes it.
        for (const [scope, idx] of known) known.set(scope, { ...idx, structure });
        arranged = null;
        for (const l of listeners) l();
      })
      .catch((err: unknown) => {
        saving--;
        arranged = null;
        notify(`Couldn’t save how Content is arranged: ${err instanceof Error ? err.message : String(err)}`);
        void loadIndex();
        for (const l of listeners) l();
      }),
  );
}
