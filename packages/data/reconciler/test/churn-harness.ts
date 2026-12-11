import type { ContentDoc } from "@nocodesupplyco/outboard-schema";
import { expect } from "vitest";
import { DEFAULT_SIMILARITY_FLOOR, reconcile } from "../src/index.js";
import { clone, idsOf, pricingFixture } from "./helpers.js";

/**
 * The shared churn harness.
 *
 * For each edit: start from the stored fixture, apply the edit, then RE-MINT
 * every id — that is the point, it simulates a derivation or re-import that
 * has no memory of the ids of record. Reconcile, and count the ids that
 * changed but should not have.
 *
 * A block that the edit *created* is marked with a `b.new-…` id in the
 * expected document and is excluded from the count: any id is correct for it.
 * Every other position must come back wearing the id it started with.
 *
 * Two numbers are measured, not one. `unintended` is the headline: an id that
 * should have survived and did not. `unbacked` is the number that keeps the
 * headline honest: matches carried on position alone onto content that
 * resembles the stored block not at all. Those cost nothing in the id count —
 * the block they landed on is new, so it is excluded — and they are exactly
 * the silent retargets a churn suite is otherwise blind to.
 */
export interface Edit {
  readonly name: string;
  readonly apply: (doc: ContentDoc) => void;
}

export interface Row {
  readonly edit: string;
  readonly blocks: number;
  readonly carried: number;
  readonly unintended: number;
  readonly withoutReconciler: number;
  readonly faithful: string;
  readonly retired: number;
  readonly unresolved: number;
  readonly unbacked: number;
  readonly slipped: string[];
}

export type Reminter = (doc: ContentDoc) => ContentDoc;

export function runEdit(edit: Edit, remintFn: Reminter): Row {
  const stored = pricingFixture();
  const expected = clone(stored);
  edit.apply(expected);

  // Derivation hands us ids it minted itself; nothing of the stored ids leaks.
  const fresh = remintFn(clone(expected));
  const { doc: reconciled, report } = reconcile(stored, fresh);

  const expectedIds = idsOf(expected);
  const actualIds = idsOf(reconciled);
  expect(actualIds).toHaveLength(expectedIds.length);

  // The output must always be a legal document, whatever the edit was.
  expect(new Set(actualIds).size, `duplicate ids after "${edit.name}"`).toBe(actualIds.length);
  const live = new Set(actualIds);
  for (const retired of report.retired) {
    expect(live.has(retired), `retired ${retired} is still in the document`).toBe(false);
  }

  const slipped: string[] = [];
  let carriable = 0;
  let carried = 0;
  expectedIds.forEach((want, i) => {
    if (want.startsWith("b.new-")) return; // created by this edit; any id is fine
    carriable += 1;
    if (actualIds[i] === want) carried += 1;
    else slipped.push(`${want} -> ${actualIds[i] ?? "?"}`);
  });

  return {
    edit: edit.name,
    blocks: expectedIds.length,
    carried,
    unintended: carriable - carried,
    // Without a reconciler every surviving block would wear a fresh id.
    withoutReconciler: carriable,
    faithful: `${((carried / carriable) * 100).toFixed(1)}%`,
    retired: report.retired.length,
    unresolved: report.unresolved.length,
    unbacked: report.matched.filter(
      (m) => !m.corroborated && (m.similarity ?? 1) < DEFAULT_SIMILARITY_FLOOR,
    ).length,
    slipped,
  };
}

export function table(title: string, rows: Row[], budget: number): string {
  const carriable = rows.reduce((sum, r) => sum + r.withoutReconciler, 0);
  const carried = rows.reduce((sum, r) => sum + r.carried, 0);
  const unintended = rows.reduce((sum, r) => sum + r.unintended, 0);
  const unbacked = rows.reduce((sum, r) => sum + r.unbacked, 0);
  const pad = Math.max(...rows.map((r) => r.edit.length));
  return [
    "",
    `  ${title}`,
    "",
    `  | # | ${"edit".padEnd(pad)} | blocks | faithful ids | unintended | unbacked | naive |`,
    `  |---|-${"-".repeat(pad)}-|--------|--------------|------------|----------|-------|`,
    ...rows.map(
      (r, i) =>
        `  | ${String(i + 1)} | ${r.edit.padEnd(pad)} | ${String(r.blocks).padStart(6)} | ${r.faithful.padStart(12)} | ${String(r.unintended).padStart(10)} | ${String(r.unbacked).padStart(8)} | ${String(r.withoutReconciler).padStart(5)} |`,
    ),
    `  | * | ${"total".padEnd(pad)} | ${String(carriable).padStart(6)} | ${`${((carried / carriable) * 100).toFixed(1)}%`.padStart(12)} | ${String(unintended).padStart(10)} | ${String(unbacked).padStart(8)} | ${String(carriable).padStart(5)} |`,
    "",
    `  budget: <= ${budget} unintended id change per edit.`,
    "",
    ...rows.flatMap((r) => r.slipped.map((s) => `  slipped in "${r.edit}": ${s}`)),
  ].join("\n");
}
