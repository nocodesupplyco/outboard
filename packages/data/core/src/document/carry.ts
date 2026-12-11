import { type Block, type ContentDoc, type InlineRun, type ListEntry, listEntryChildren, listEntryRuns } from "@nocodesupplyco/outboard-schema";
import type { DeriveNote } from "./derive.js";

/**
 * Annotation carry-over — the third step of derive → reconcile → CARRY.
 *
 * Markdown cannot express everything the corpus holds: roles on
 * sections, groups and text; claim bindings on runs and quotes; media
 * intent. Derive produces the plain reading; the reconciler says which
 * fresh block IS which stored block; this step copies the stored
 * annotations back onto the matched fresh blocks.
 *
 * Rules, all conservative — an annotation is carried only where the content
 * it annotated is still recognisably there, and every drop is a warning:
 *
 * - role (section, group, text, list, media, quote, action, embed, code):
 *   copied when the fresh block has none.
 * - media intent: copied (derive defaults to "illustration").
 * - claimRef on a run: copied onto the fresh run with the same text and
 *   marks; a stored binding whose run text no longer appears is dropped
 *   with a warning naming the claim.
 * - claimRef on a quote: copied when the block keeps its type.
 * - quote attribution: kept from derive (it IS in the Markdown).
 *
 * Nothing here touches ids, order, or structure — those are the
 * reconciler's alone (identity is not proposable).
 */

export interface CarryResult {
  doc: ContentDoc;
  notes: DeriveNote[];
}

export function indexBlocks(blocks: readonly Block[], into = new Map<string, Block>()): Map<string, Block> {
  for (const block of blocks) {
    into.set(block.id, block);
    if (block.type === "section" || block.type === "item") indexBlocks(block.blocks, into);
    if (block.type === "group") indexBlocks(block.items, into);
  }
  return into;
}

function runKey(run: InlineRun): string {
  return JSON.stringify([run.t, run.marks ?? [], run.target ?? null]);
}

function sameMarks(a: InlineRun, b: InlineRun): boolean {
  const x = a.marks ?? [];
  const y = b.marks ?? [];
  return x.length === y.length && x.every((m, i) => m === y[i]) && a.target === b.target;
}

function carryRuns(fresh: InlineRun[], stored: InlineRun[], notes: DeriveNote[]): InlineRun[] {
  const bound = stored.filter((run) => run.claimRef !== undefined);
  if (bound.length === 0) return fresh;
  // The fresh runs merged adjacent same-shape text (canonical form);
  // a stored claim-bound run is a sub-span of one fresh run. Split the
  // fresh run around it so the binding lands on exactly the claimed text.
  let out = fresh;
  for (const claimed of bound) {
    const key = runKey(claimed);
    let placed = false;
    const next: InlineRun[] = [];
    for (const run of out) {
      if (placed || run.claimRef !== undefined) {
        next.push(run);
        continue;
      }
      const idx = runKey(run) === key ? 0 : sameMarks(run, claimed) ? run.t.indexOf(claimed.t) : -1;
      if (idx === -1) {
        next.push(run);
        continue;
      }
      const before = run.t.slice(0, idx);
      const after = run.t.slice(idx + claimed.t.length);
      if (before !== "") next.push({ ...run, t: before });
      next.push({ ...run, t: claimed.t, claimRef: claimed.claimRef! });
      if (after !== "") next.push({ ...run, t: after });
      placed = true;
    }
    out = next;
    if (!placed) {
      notes.push({
        severity: "warning",
        code: "claim/dropped",
        message: `claim ${claimed.claimRef} was bound to “${claimed.t}”, which is no longer in the text — the binding was dropped`,
      });
    }
  }
  return out;
}

function carryBlock(fresh: Block, stored: Block, notes: DeriveNote[]): Block {
  if (fresh.type !== stored.type) return fresh;
  const role = "role" in stored && stored.role !== undefined && !("role" in fresh && fresh.role !== undefined) ? { role: stored.role } : {};

  switch (fresh.type) {
    case "section":
      return { ...fresh, ...(role as { role?: string }) };
    case "group":
      return stored.type === "group" && stored.role !== undefined && fresh.role === undefined ? { ...fresh, role: stored.role } : fresh;
    case "text":
      return stored.type === "text" ? { ...fresh, ...(role as { role?: string }), content: carryRuns(fresh.content, stored.content, notes) } : fresh;
    case "list": {
      if (stored.type !== "list") return fresh;
      // Entries pair by position at each depth; a stored binding whose entry
      // is gone (or moved to another depth) is reported, not guessed at.
      const dropped = (entries: ListEntry[]): void => {
        for (const entry of entries) {
          for (const run of listEntryRuns(entry)) {
            if (run.claimRef !== undefined) {
              notes.push({ severity: "warning", code: "claim/dropped", message: `claim ${run.claimRef} was bound to a list item that no longer exists in ${fresh.id}` });
            }
          }
          dropped(listEntryChildren(entry));
        }
      };
      const carryEntries = (freshEntries: ListEntry[], storedEntries: ListEntry[]): ListEntry[] => {
        const out = freshEntries.map((entry, i): ListEntry => {
          const counterpart = storedEntries[i];
          if (counterpart === undefined) return entry;
          const runs = carryRuns(listEntryRuns(entry), listEntryRuns(counterpart), notes);
          const children = listEntryChildren(entry);
          if (children.length === 0) {
            dropped(listEntryChildren(counterpart));
            return runs;
          }
          return { ...(Array.isArray(entry) ? {} : entry), content: runs, items: carryEntries(children, listEntryChildren(counterpart)) };
        });
        dropped(storedEntries.slice(freshEntries.length));
        return out;
      };
      return { ...fresh, ...(role as { role?: string }), items: carryEntries(fresh.items, stored.items) };
    }
    case "quote":
      if (stored.type !== "quote") return fresh;
      return {
        ...fresh,
        ...(role as { role?: string }),
        content: carryRuns(fresh.content, stored.content, notes),
        ...(stored.claimRef !== undefined ? { claimRef: stored.claimRef } : {}),
      };
    case "media":
      return stored.type === "media" ? { ...fresh, ...(role as { role?: string }), intent: stored.intent } : fresh;
    case "action":
    case "embed":
    case "code":
      return { ...fresh, ...(role as { role?: string }) };
    case "item":
      return fresh;
  }
}

/**
 * Carry stored annotations onto a reconciled document. `reconciled` wears
 * stored ids where the reconciler matched, so a shared id means "the same
 * block" — minted ids have no stored counterpart and pass through as
 * derived.
 */
export function carryAnnotations(stored: ContentDoc, reconciled: ContentDoc): CarryResult {
  const storedById = indexBlocks(stored.blocks);
  const notes: DeriveNote[] = [];
  const visit = (block: Block): Block => {
    const counterpart = storedById.get(block.id);
    const carried = counterpart ? carryBlock(block, counterpart, notes) : block;
    if (carried.type === "section" || carried.type === "item") return { ...carried, blocks: carried.blocks.map(visit) };
    if (carried.type === "group") return { ...carried, items: carried.items.map((item) => visit(item) as typeof item) };
    return carried;
  };
  return { doc: { ...reconciled, blocks: reconciled.blocks.map(visit) }, notes };
}
