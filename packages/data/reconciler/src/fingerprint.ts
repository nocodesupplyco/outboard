import {
  type AttrValue,
  type Block,
  type InlineMark,
  type InlineRun,
  type ListEntry,
  flattenList,
  listEntryChildren,
  listEntryRuns,
} from "@nocodesupplyco/outboard-schema";

/**
 * Fingerprints — deterministic functions of a block's type and its own
 * semantic content. Never of its id, never of its position.
 *
 * Two fingerprints are computed per block:
 *
 * - `typed` — type + every own field that carries meaning. This is the
 *   exact content fingerprint: equal fingerprints mean equal
 *   content, so an id may follow it anywhere in the document (that is what
 *   makes reordering, indenting, and cross-container moves free).
 * - `text` — the block's own prose, with the type erased. This exists for one
 *   normative reason: a *retype* (list → text) has to preserve the
 *   id, and a retype changes the type, so no typed fingerprint can survive it.
 *   It is only computed for non-container leaf blocks (see `textFingerprint`).
 *
 * BOTH ARE COMPUTED OVER THE CANONICAL FORM. Semantic equality
 * is defined under canonical serialization: an optional string field is
 * absent rather than empty (`"" ⇔ absent`) and inline marks serialize in the
 * order `em, strong, link`. A fingerprint that could tell those apart would
 * drop semantically identical blocks out of the exact pass and into the fuzzy
 * one, which is precisely where ids go wrong — so `""` is folded to absent,
 * marks are sorted into canonical order, empty runs are dropped, and adjacent
 * runs that differ in nothing but their text are merged before hashing.
 *
 * CONTAINERS FINGERPRINT ON THEIR OWN FIELDS ONLY — a section's title/role, a
 * group's role, an item's title/attrs — never on their subtree. That is
 * deliberate: adding a bullet inside a section must not change the section's
 * own fingerprint, otherwise every edit would retire its whole ancestry. The
 * consequence is that a container's typed fingerprint is *weak* evidence of
 * identity; see `keyIsDistinguishing`.
 */
export interface Fingerprints {
  readonly typed: string;
  /** Empty string when the block has no retype-eligible prose. */
  readonly text: string;
}

// A separator that cannot occur in corpus content (a C0 control character).
const SEP = "\u0001";

/** Canonical inline-mark order. */
const MARK_ORDER: readonly InlineMark[] = ["em", "strong", "link"];

/** An optional string field is absent rather than empty. */
function optional(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

function canonicalMarks(marks: readonly InlineMark[] | undefined): InlineMark[] {
  if (!marks || marks.length === 0) return [];
  const present = new Set(marks);
  return MARK_ORDER.filter((mark) => present.has(mark));
}

interface CanonicalRun {
  t: string;
  readonly marks: InlineMark[];
  readonly claimRef: string | null;
  readonly target: string | null;
}

function sameShape(a: CanonicalRun, b: CanonicalRun): boolean {
  return (
    a.claimRef === b.claimRef &&
    a.target === b.target &&
    a.marks.length === b.marks.length &&
    a.marks.every((mark, i) => mark === b.marks[i])
  );
}

/**
 * Canonical run list: empty runs dropped, marks in canonical order, adjacent
 * runs differing only in text merged. `[{t:"a"},{t:"b"}]` and `[{t:"ab"}]` are
 * the same prose and must hash the same.
 */
function canonicalRunList(runs: readonly InlineRun[]): CanonicalRun[] {
  const out: CanonicalRun[] = [];
  for (const run of runs) {
    if (run.t === "") continue;
    const next: CanonicalRun = {
      t: run.t,
      marks: canonicalMarks(run.marks),
      claimRef: optional(run.claimRef),
      target: optional(run.target),
    };
    const prev = out[out.length - 1];
    if (prev && sameShape(prev, next)) prev.t += next.t;
    else out.push(next);
  }
  return out;
}

function canonicalRuns(runs: readonly InlineRun[]): unknown[] {
  return canonicalRunList(runs).map((run) => [run.t, run.marks, run.claimRef, run.target]);
}

/** A list entry: its runs, then its nested entries — the bare form and an
 *  object form with no children hash identically (canonical form). */
function canonicalEntry(entry: ListEntry): unknown {
  const children = listEntryChildren(entry);
  if (children.length === 0) return canonicalRuns(listEntryRuns(entry));
  const ordered = Array.isArray(entry) ? null : (entry.ordered ?? null);
  return [canonicalRuns(listEntryRuns(entry)), ordered, children.map(canonicalEntry)];
}

/** Stable-key JSON: object key order must never change a fingerprint. */
function canonicalRecord(record: Record<string, unknown> | undefined): unknown[] {
  if (!record) return [];
  return Object.keys(record)
    .sort()
    .map((key) => [key, stable(record[key])]);
}

function stable(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stable);
  return canonicalRecord(value as Record<string, unknown>);
}

function attrs(record: Record<string, AttrValue> | undefined): unknown[] {
  return canonicalRecord(record as Record<string, unknown> | undefined);
}

function runsText(runs: readonly InlineRun[]): string {
  return runs.map((r) => r.t).join("");
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Type + own semantic content. Children are excluded for containers (see the
 * module note); everything a reader could perceive as *this* block's content
 * is included.
 */
export function typedFingerprint(block: Block): string {
  const own: unknown[] = (() => {
    switch (block.type) {
      case "section":
        return [optional(block.role), optional(block.title), optional(block.subtitle)];
      case "group":
        return [optional(block.role), block.binding === undefined ? null : canonicalRecord(block.binding)];
      case "item":
        return [optional(block.title), attrs(block.attrs)];
      case "text":
        return [optional(block.role), canonicalRuns(block.content)];
      case "list":
        return [optional(block.role), block.ordered, block.items.map(canonicalEntry)];
      case "media":
        return [optional(block.role), block.intent, optional(block.assetRef), block.alt];
      case "quote":
        return [
          optional(block.role),
          canonicalRuns(block.content),
          [block.attribution.name, optional(block.attribution.role), optional(block.attribution.org)],
          optional(block.claimRef),
        ];
      case "action":
        return [optional(block.role), block.intent, block.label, block.target];
      case "embed":
        return [optional(block.role), block.component, canonicalRecord(block.props)];
      case "code":
        return [optional(block.role), optional(block.lang), block.text];
    }
  })();
  return `${block.type}${SEP}${JSON.stringify(own)}`;
}

/**
 * Does this block's typed fingerprint carry content that could distinguish it
 * from a *different* block of the same type?
 *
 * A leaf's typed fingerprint is its whole content, so equality really does
 * mean "the same content" — always distinguishing. A container's covers only
 * its own fields, and for some containers those fields are nearly contentless:
 * a `group` has a `role` drawn from a six-value enum and nothing else, so
 * "the only `logos` group in each document" is a fingerprint two utterly
 * unrelated logo strips share. Such a key may not authorize a
 * document-wide id jump on its own; the reconciler asks for corroboration.
 */
export function keyIsDistinguishing(block: Block): boolean {
  switch (block.type) {
    case "group":
      // A binding is free-form content that names its source: it distinguishes.
      return block.binding !== undefined;
    case "section":
      return optional(block.title) !== null || optional(block.subtitle) !== null;
    case "item":
      return optional(block.title) !== null || Object.keys(block.attrs ?? {}).length > 0;
    default:
      return true;
  }
}

/**
 * The block's own prose with the type erased, for retype detection.
 *
 * Containers return "" on purpose. A section title and a paragraph often read
 * identically ("Pricing"), and a container cannot be retyped into a leaf
 * without destroying its subtree — so admitting them here would buy nothing
 * and would risk an id sliding from a heading onto an unrelated paragraph.
 */
export function textFingerprint(block: Block): string {
  switch (block.type) {
    case "section":
    case "group":
    case "item":
    case "embed":
      return "";
    case "text":
    case "quote":
      return normalize(runsText(block.content));
    case "list":
      return normalize(flattenList(block.items).map(runsText).join("\n"));
    case "media":
      return normalize(block.alt);
    case "action":
      return normalize(block.label);
    case "code":
      return normalize(block.text);
  }
}

export function fingerprint(block: Block): Fingerprints {
  return { typed: typedFingerprint(block), text: textFingerprint(block) };
}
