import type { Block, ContentDoc, GroupBlock, ItemBlock, SectionBlock } from "@nocodesupplyco/outboard-schema";
import { fingerprint, keyIsDistinguishing } from "./fingerprint.js";
import { corroborates, diceSimilarity, tokenizer } from "./similarity.js";
import { type WalkNode, isContainer, walk } from "./walk.js";

/**
 * Which pass carried a stored id across.
 *
 * - `fingerprint` — exact content fingerprint. Survives reordering, indenting
 *   and moving between containers, because identical content is identical
 *   wherever it sits.
 * - `fingerprint-retype` — same prose, different block type. Exists only to
 *   satisfy the retype rule (list → text preserves the id), which the
 *   typed fingerprint cannot see. Container-scoped: a retype is a type change
 *   *in place, on the same block*.
 * - `subtree-anchor` — a container identified by the children it already
 *   holds: most of the stored children of one stored container turned up
 *   inside this fresh container, so it *is* that container however it was
 *   retitled or moved. Evidence, not position.
 * - `nearest-position` — same type, corresponding container, nearest
 *   order-preserving position. Survives renaming and rewording, including
 *   both at once. Backed by a content-similarity floor whenever the container's
 *   child count changed.
 */
export type MatchPass = "fingerprint" | "fingerprint-retype" | "subtree-anchor" | "nearest-position";

/** Where a pass was allowed to look. */
export type MatchScope = "document" | "container";

export interface MatchRecord {
  /** The id of record, carried onto the fresh block. */
  readonly storedId: string;
  /** The id the fresh document arrived with (discarded). */
  readonly freshId: string;
  /**
   * The id the block actually wears in the reconciled document. Equal to
   * `storedId` except when the stored document carried duplicate ids and this
   * block lost the race for one (see `renamed`).
   */
  readonly finalId: string;
  readonly pass: MatchPass;
  readonly scope: MatchScope;
  /** Location in the reconciled document, e.g. `blocks[1].items[0]`. */
  readonly path: string;
  /**
   * Content similarity (0–1) measured for this pair, or `null` when the pass
   * matched on an exact key and never needed one.
   */
  readonly similarity: number | null;
  /**
   * `true` when this match had to clear the similarity floor to be made.
   * `false` marks a match carried on position alone — allowed only where the
   * container's child count was unchanged, so no slot could have shifted. A
   * caller auditing risk should read the `false` rows with a low `similarity`:
   * those are the matches that "renamed and rewrote in place" and "replaced in
   * place" are indistinguishable at.
   */
  readonly corroborated: boolean;
  /**
   * `true` when the block's stored parent is not the block that now holds it —
   * an ordinary move, and the one place parent/child incoherence can show
   * up: a container matched by position holding a child matched by
   * content from somewhere else.
   */
  readonly reparented: boolean;
}

export type UnresolvedReason = "ambiguous-fingerprint" | "no-confident-candidate";

/**
 * A fresh block the matcher declined to resolve. It KEEPS its fresh id — the
 * reconciler never attaches a stored id to content it is not confident about
 * (a sliding id is worse than a clean retirement).
 */
export interface UnresolvedRecord {
  readonly freshId: string;
  /** The id it ends up with in the reconciled document (fresh, or de-collided). */
  readonly finalId: string;
  readonly path: string;
  readonly reason: UnresolvedReason;
  /** Stored ids that were considered and rejected, in document order. */
  readonly candidates: string[];
}

/**
 * A fresh id that could not be kept as it arrived.
 *
 * - `collision` — it is somewhere in the stored id space, which is reserved in
 *   full: §3.1 retires a removed block's id *permanently*, so a retired id may
 *   never be handed to new content either.
 * - `duplicate-stored-id` — two fresh blocks both matched stored blocks that
 *   share an id (a malformed stored document). The first keeps it; the second
 *   is de-collided so the output cannot fail `content/duplicate-block-id`.
 */
export interface RenameRecord {
  readonly from: string;
  readonly to: string;
  readonly reason: "collision" | "duplicate-stored-id";
}

export interface ReconcileReport {
  /** Stored ids carried across, and by which pass. */
  readonly matched: MatchRecord[];
  /** Fresh ids kept because no stored block was even a candidate — new content. */
  readonly minted: string[];
  /**
   * Stored ids with no counterpart in the fresh document. Callers need these:
   * manifests, comments and analytics anchor on block ids and must be told
   * what stopped existing rather than silently retargeted. Retired ids never
   * reappear anywhere else in the output.
   */
  readonly retired: string[];
  /** Residue: fresh blocks with plausible candidates that were not resolved. */
  readonly unresolved: UnresolvedRecord[];
  readonly renamed: RenameRecord[];
  readonly counts: {
    readonly stored: number;
    readonly fresh: number;
    readonly matched: number;
    readonly minted: number;
    readonly retired: number;
    readonly unresolved: number;
    /** Matches carried on position alone (unchanged child count, no floor). */
    readonly positionOnly: number;
    /** Matches whose block now sits under a different parent. */
    readonly reparented: number;
  };
}

export interface ReconcileResult {
  /** The fresh document, structurally unchanged, wearing the stored ids. */
  readonly doc: ContentDoc;
  readonly report: ReconcileReport;
}

export interface ReconcileOptions {
  /**
   * How far the nearest-position pass may reach, measured in sibling indices.
   * `Infinity` (the default) lets a block survive being moved anywhere inside
   * its container; a finite value trades recall for caution.
   */
  readonly maxPositionDrift?: number;
  /**
   * The content-similarity (Sørensen–Dice over word tokens, 0–1) a match must
   * clear when position alone cannot be trusted — that is, whenever a
   * container's child count changed, or a weak container key wants to carry an
   * id across the document. Below it the reconciler retires cleanly and mints
   * rather than retargeting silently. Default 0.34.
   */
  readonly similarityFloor?: number;
}

/**
 * Default similarity floor: roughly "one content word in three is shared".
 *
 * Chosen from both sides of the trade. Rewording keeps far more than a third
 * of its words in practice (and where it does not, the *relative* similarity
 * ordering still steers the alignment to the right pair before the floor ever
 * bites). Unrelated blocks share function words at most, which normalization
 * leaves at a handful of tokens against two full texts — well under a third.
 */
export const DEFAULT_SIMILARITY_FLOOR = 0.34;

interface Candidate {
  readonly storedId: string;
  readonly reason: UnresolvedReason;
}

interface Link {
  readonly stored: WalkNode;
  readonly pass: MatchPass;
  readonly scope: MatchScope;
  readonly similarity: number | null;
  readonly corroborated: boolean;
}

/**
 * Carry the ids of record from `stored` onto `fresh`.
 *
 * `fresh` is a re-derivation of the same page whose ids are arbitrary — what a
 * markdown lens or a re-import produces. The result is `fresh` verbatim except
 * for ids, plus a report of every decision.
 *
 * Pure and deterministic: no clock, no randomness, no I/O. The same two inputs
 * always produce the same output, byte for byte.
 */
export function reconcile(
  stored: ContentDoc,
  fresh: ContentDoc,
  options: ReconcileOptions = {},
): ReconcileResult {
  const maxDrift = options.maxPositionDrift ?? Number.POSITIVE_INFINITY;
  const floor = options.similarityFloor ?? DEFAULT_SIMILARITY_FLOOR;

  const storedTree = walk(stored);
  const freshTree = walk(fresh);

  const tokensOf = tokenizer();
  const simOf = (s: WalkNode, f: WalkNode): number => diceSimilarity(tokensOf(s), tokensOf(f));
  /** Is there enough shared content to back a match these two did not earn? */
  const backed = (s: WalkNode, f: WalkNode): boolean =>
    corroborates(tokensOf(s), tokensOf(f), floor);

  /** fresh node order -> the stored node it matched, and how. */
  const matchOf = new Map<number, Link>();
  const storedTaken = new Set<number>();
  /** fresh node order -> stored ids considered but not confidently matched. */
  const candidates = new Map<number, Candidate[]>();

  const isFree = (node: WalkNode, side: "stored" | "fresh"): boolean =>
    side === "stored" ? !storedTaken.has(node.order) : !matchOf.has(node.order);

  const link = (s: WalkNode, f: WalkNode, rest: Omit<Link, "stored">): void => {
    matchOf.set(f.order, { stored: s, ...rest });
    storedTaken.add(s.order);
  };

  const noteCandidates = (f: WalkNode, ids: string[], reason: UnresolvedReason): void => {
    if (ids.length === 0) return;
    const existing = candidates.get(f.order) ?? [];
    for (const storedId of ids) {
      if (!existing.some((c) => c.storedId === storedId)) existing.push({ storedId, reason });
    }
    candidates.set(f.order, existing);
  };

  // -------------------------------------------------------------------------
  // Pass 1 — exact content fingerprint, document-wide.
  //
  // Only fingerprints that are unique on BOTH sides match here. For a LEAF, a
  // globally unique fingerprint means "this exact content exists once in each
  // document", so carrying the id across cannot land it on different content
  // no matter how far the block travelled. For a CONTAINER the fingerprint
  // covers its own fields only, and for a weak-keyed container (a group, whose
  // whole key is a six-value enum; an untitled section or item) that is not
  // evidence of anything — so such a match must additionally be corroborated
  // by subtree similarity. Duplicates are deliberately left to the
  // container-scoped pass below, where a parent correspondence exists to
  // disambiguate them.
  // -------------------------------------------------------------------------
  const groupBy = (nodes: WalkNode[], key: (n: WalkNode) => string): Map<string, WalkNode[]> => {
    const out = new Map<string, WalkNode[]>();
    for (const node of nodes) {
      const k = key(node);
      if (k === "") continue;
      const bucket = out.get(k);
      if (bucket) bucket.push(node);
      else out.set(k, [node]);
    }
    return out;
  };

  const typedKey = (n: WalkNode): string => fingerprint(n.block).typed;
  const textKey = (n: WalkNode): string => fingerprint(n.block).text;

  const storedTyped = groupBy(storedTree.nodes, typedKey);
  const freshTyped = groupBy(freshTree.nodes, typedKey);

  for (const key of [...freshTyped.keys()].sort()) {
    const freshBucket = freshTyped.get(key) ?? [];
    const storedBucket = storedTyped.get(key);
    if (!storedBucket || storedBucket.length === 0) continue;
    const s = storedBucket[0];
    const f = freshBucket[0];
    if (storedBucket.length === 1 && freshBucket.length === 1 && s && f) {
      if (keyIsDistinguishing(s.block)) {
        link(s, f, { pass: "fingerprint", scope: "document", similarity: null, corroborated: true });
        continue;
      }
      // Weak key: ask the subtree whether these are the same container at all.
      const similarity = simOf(s, f);
      if (backed(s, f)) {
        link(s, f, { pass: "fingerprint", scope: "document", similarity, corroborated: true });
      } else {
        noteCandidates(f, [s.id], "no-confident-candidate");
      }
      continue;
    }
    // Identical content appearing more than once: ambiguous at document scope.
    // Record the tie and let the scoped pass resolve it under a matched parent.
    for (const node of freshBucket) {
      noteCandidates(
        node,
        storedBucket.map((n) => n.id),
        "ambiguous-fingerprint",
      );
    }
  }

  // -------------------------------------------------------------------------
  // Pass 1b — subtree anchor. A container that changed its own fields (a
  // retitled section, a group whose role changed) is unrecognisable to pass 1,
  // and position cannot tell two swapped siblings apart without crossing —
  // which the alignment refuses to do, and should. But the children already
  // matched by exact content say where the container went: if most of one
  // stored container's children now sit inside this fresh container, and most
  // of this fresh container's matched children came from there, it IS that
  // container. Evidence beats position, so this runs before pass 2 and may
  // cross the whole document.
  // -------------------------------------------------------------------------
  const liftOnce = (): boolean => {
    let changed = false;
    for (const f of freshTree.nodes) {
      if (!isContainer(f.block) || !isFree(f, "fresh")) continue;
      const tally = new Map<number, number>();
      let evidence = 0;
      for (const kid of f.children) {
        const m = matchOf.get(kid.order);
        const sParent = m?.stored.parent;
        if (!sParent) continue;
        evidence += 1;
        tally.set(sParent.order, (tally.get(sParent.order) ?? 0) + 1);
      }
      if (evidence === 0) continue;
      let bestOrder = -1;
      let bestCount = 0;
      let tied = false;
      for (const order of [...tally.keys()].sort((a, b) => a - b)) {
        const count = tally.get(order) ?? 0;
        if (count > bestCount) {
          bestOrder = order;
          bestCount = count;
          tied = false;
        } else if (count === bestCount) tied = true;
      }
      if (tied) continue;
      const sParent = storedTree.nodes[bestOrder];
      if (!sParent || !isFree(sParent, "stored") || sParent.type !== f.type) continue;
      // A strict majority on BOTH sides: most of what this fresh container
      // holds came from there, and most of what lived there is now here. One
      // paragraph dragged into a brand-new section is not an inheritance.
      if (bestCount * 2 <= evidence) continue;
      if (bestCount * 2 <= sParent.children.length) continue;
      link(sParent, f, {
        pass: "subtree-anchor",
        scope: "document",
        similarity: simOf(sParent, f),
        corroborated: true,
      });
      changed = true;
    }
    return changed;
  };
  // Bottom-up to a fixpoint: an anchored container is itself evidence for its
  // own parent. Every round links at least one pair, so this terminates.
  let lifting = true;
  while (lifting) lifting = liftOnce();

  // -------------------------------------------------------------------------
  // Pass 2 — container-scoped. Runs only between containers that already
  // correspond, which is what stops an id sliding out of one container and
  // onto unrelated content in another: a fuzzy match never crosses a boundary,
  // and a container that failed to match simply has no scope to match inside.
  // -------------------------------------------------------------------------
  const ROOT = -1;
  const queue: Array<[WalkNode | null, WalkNode | null]> = [[null, null]];
  const seen = new Set<string>([`${ROOT}:${ROOT}`]);

  const enqueueMatchedContainers = (): void => {
    // Deterministic order: stored pre-order.
    const pairs = [...matchOf.entries()]
      .map(([freshOrder, m]) => ({ freshOrder, m }))
      .filter(({ m }) => isContainer(m.stored.block))
      .sort((a, b) => a.m.stored.order - b.m.stored.order);
    for (const { freshOrder, m } of pairs) {
      const f = freshTree.nodes[freshOrder];
      if (!f || !isContainer(f.block)) continue;
      const key = `${m.stored.order}:${f.order}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push([m.stored, f]);
    }
  };

  enqueueMatchedContainers();

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const pair = queue[cursor];
    if (!pair) continue;
    const [sParent, fParent] = pair;
    const storedKids = (sParent ? sParent.children : storedTree.roots).filter((n) => isFree(n, "stored"));
    const freshKids = (fParent ? fParent.children : freshTree.roots).filter((n) => isFree(n, "fresh"));
    if (storedKids.length === 0 || freshKids.length === 0) {
      enqueueMatchedContainers();
      continue;
    }

    // 2a — duplicate fingerprints, now disambiguated by a shared parent.
    // Identical content under corresponding containers pairs in document
    // order; that is still an exact-content match, just scoped.
    const sByFp = groupBy(storedKids, typedKey);
    const fByFp = groupBy(freshKids, typedKey);
    for (const key of [...fByFp.keys()].sort()) {
      const sBucket = (sByFp.get(key) ?? []).filter((n) => isFree(n, "stored"));
      const fBucket = (fByFp.get(key) ?? []).filter((n) => isFree(n, "fresh"));
      const n = Math.min(sBucket.length, fBucket.length);
      for (let i = 0; i < n; i += 1) {
        const s = sBucket[i];
        const f = fBucket[i];
        if (!s || !f) continue;
        // A weak container key is no more evidence here than it was at
        // document scope: "the logos group in this section" is a slot, not an
        // identity. Corroborate it, or leave it to the position pass, which
        // will at least report what it did.
        if (!keyIsDistinguishing(s.block) && !backed(s, f)) continue;
        link(s, f, {
          pass: "fingerprint",
          scope: "container",
          similarity: keyIsDistinguishing(s.block) ? null : simOf(s, f),
          corroborated: true,
        });
      }
    }

    // 2b — retype: same prose, different block type, IN PLACE. Scoped to
    // this pair of corresponding containers and unique on both sides within
    // it — a type-agnostic key loosed on the whole document would hand a
    // deleted action's label to a new paragraph in another section.
    const sByText = groupBy(
      storedKids.filter((n) => isFree(n, "stored")),
      textKey,
    );
    const fByText = groupBy(
      freshKids.filter((n) => isFree(n, "fresh")),
      textKey,
    );
    for (const key of [...fByText.keys()].sort()) {
      const sBucket = (sByText.get(key) ?? []).filter((n) => isFree(n, "stored"));
      const fBucket = (fByText.get(key) ?? []).filter((n) => isFree(n, "fresh"));
      const s = sBucket[0];
      const f = fBucket[0];
      if (sBucket.length === 1 && fBucket.length === 1 && s && f) {
        link(s, f, {
          pass: "fingerprint-retype",
          scope: "container",
          similarity: null,
          corroborated: true,
        });
      }
    }

    // 2c — same-type nearest position, order preserving.
    //
    // Position is only trustworthy when nothing was inserted or deleted. When
    // the two runs are the same length, every slot still means what it meant,
    // and a full 1:1 alignment may carry ids on position alone — this is what
    // makes rename-and-reword survive, where similarity is 0 by
    // construction. When the lengths differ, a slot shift is possible, so
    // every pair must clear the similarity floor; similarity also *orders* the
    // alignment, so a deletion pulls the ids onto the right survivors instead
    // of sliding them all by one.
    const remainingStored = storedKids.filter((n) => isFree(n, "stored"));
    const remainingFresh = freshKids.filter((n) => isFree(n, "fresh"));
    const types = new Set<string>([...remainingStored, ...remainingFresh].map((n) => n.type));
    for (const type of [...types].sort()) {
      const sList = remainingStored.filter((n) => n.type === type);
      const fList = remainingFresh.filter((n) => n.type === type);
      if (sList.length === 0 || fList.length === 0) {
        // Nothing on the other side of this type: no candidates to note.
        continue;
      }
      const sameLength = sList.length === fList.length;
      let corroborated = !sameLength;
      let aligned = alignMonotone(sList, fList, {
        maxDrift,
        corroborate: !sameLength,
        simOf,
        backed,
      });
      if (sameLength && aligned.length !== sList.length) {
        // A same-length run that could not align 1:1 (drift limits, say) is no
        // longer "nothing moved": fall back to corroborated matching.
        corroborated = true;
        aligned = alignMonotone(sList, fList, { maxDrift, corroborate: true, simOf, backed });
      }
      const matchedFresh = new Set<number>();
      for (const [si, fi] of aligned) {
        const s = sList[si];
        const f = fList[fi];
        if (!s || !f) continue;
        link(s, f, {
          pass: "nearest-position",
          scope: "container",
          similarity: simOf(s, f),
          corroborated,
        });
        matchedFresh.add(fi);
      }
      // Fresh blocks of a type that had same-type stored siblings going spare
      // are residue, not new content — report them, never guess.
      const leftoverStored = sList.filter((_, i) => !aligned.some(([si]) => si === i)).map((n) => n.id);
      if (leftoverStored.length > 0) {
        fList.forEach((f, fi) => {
          if (!matchedFresh.has(fi)) noteCandidates(f, leftoverStored, "no-confident-candidate");
        });
      }
    }

    enqueueMatchedContainers();
  }

  // -------------------------------------------------------------------------
  // Assign ids and de-collide.
  //
  // THE WHOLE STORED ID SPACE IS RESERVED, not just the ids carried across.
  // §3.1: "removing a block retires its ID permanently" — so a retired id may
  // not be re-minted onto new content that happens to derive the same slug,
  // and the `-rN` escape hatch may not land on a stored id either.
  // -------------------------------------------------------------------------
  // Indexed by fresh pre-order, NOT by id: a fresh document is not required to
  // have arrived with unique ids, and remapping by id would then fuse blocks.
  const finalIds: string[] = new Array<string>(freshTree.nodes.length).fill("");
  const used = new Set<string>(storedTree.nodes.map((n) => n.id));
  const renamed: RenameRecord[] = [];

  const decollide = (id: string): string => {
    let n = 2;
    while (used.has(`${id}-r${n}`)) n += 1;
    return `${id}-r${n}`;
  };

  // Carried ids first, in fresh pre-order. A stored document with duplicate
  // ids cannot hand the same id to two blocks: the output would fail the
  // validator (`content/duplicate-block-id`), so the second claim is renamed.
  const claimed = new Set<string>();
  for (const node of freshTree.nodes) {
    const m = matchOf.get(node.order);
    if (!m) continue;
    if (claimed.has(m.stored.id)) {
      const next = decollide(m.stored.id);
      renamed.push({ from: m.stored.id, to: next, reason: "duplicate-stored-id" });
      finalIds[node.order] = next;
      used.add(next);
      continue;
    }
    finalIds[node.order] = m.stored.id;
    claimed.add(m.stored.id);
    used.add(m.stored.id);
  }
  for (const node of freshTree.nodes) {
    if (finalIds[node.order] !== "") continue;
    let id = node.id;
    if (used.has(id)) {
      const next = decollide(id);
      renamed.push({ from: id, to: next, reason: "collision" });
      id = next;
    }
    finalIds[node.order] = id;
    used.add(id);
  }
  const finalIdOf = (node: WalkNode): string => finalIds[node.order] ?? node.id;

  const doc = remapIds(fresh, finalIds);

  // -------------------------------------------------------------------------
  // Report.
  // -------------------------------------------------------------------------
  const matched: MatchRecord[] = [];
  const minted: string[] = [];
  const unresolved: UnresolvedRecord[] = [];
  for (const node of freshTree.nodes) {
    const m = matchOf.get(node.order);
    if (m) {
      const storedParentId = m.stored.parent?.id ?? null;
      const freshParentId = node.parent ? finalIdOf(node.parent) : null;
      matched.push({
        storedId: m.stored.id,
        freshId: node.id,
        finalId: finalIdOf(node),
        pass: m.pass,
        scope: m.scope,
        path: node.path,
        similarity: m.similarity,
        corroborated: m.corroborated,
        reparented: storedParentId !== freshParentId,
      });
      continue;
    }
    const cands = candidates.get(node.order) ?? [];
    if (cands.length === 0) {
      minted.push(finalIdOf(node));
      continue;
    }
    const reason: UnresolvedReason = cands.some((c) => c.reason === "ambiguous-fingerprint")
      ? "ambiguous-fingerprint"
      : "no-confident-candidate";
    unresolved.push({
      freshId: node.id,
      finalId: finalIdOf(node),
      path: node.path,
      reason,
      candidates: cands.map((c) => c.storedId),
    });
  }
  // An id is retired when NOTHING in the reconciled document wears it. With a
  // well-formed stored document that is exactly "no fresh block matched it";
  // the `claimed` test also keeps a duplicated stored id off the list when one
  // of its two blocks survived.
  const retiredSeen = new Set<string>();
  const retired: string[] = [];
  for (const node of storedTree.nodes) {
    if (storedTaken.has(node.order) || claimed.has(node.id) || retiredSeen.has(node.id)) continue;
    retiredSeen.add(node.id);
    retired.push(node.id);
  }

  return {
    doc,
    report: {
      matched,
      minted,
      retired,
      unresolved,
      renamed,
      counts: {
        stored: storedTree.nodes.length,
        fresh: freshTree.nodes.length,
        matched: matched.length,
        minted: minted.length,
        retired: retired.length,
        unresolved: unresolved.length,
        positionOnly: matched.filter((m) => !m.corroborated).length,
        reparented: matched.filter((m) => m.reparented).length,
      },
    },
  };
}

interface AlignOptions {
  readonly maxDrift: number;
  /** When false, every in-drift pair is eligible; when true, `backed` decides. */
  readonly corroborate: boolean;
  readonly simOf: (s: WalkNode, f: WalkNode) => number;
  readonly backed: (s: WalkNode, f: WalkNode) => boolean;
}

interface Cell {
  readonly matches: number;
  /** Summed similarity, quantized to integer thousandths so the DP is exact. */
  readonly similarity: number;
  readonly drift: number;
}

const ZERO: Cell = { matches: 0, similarity: 0, drift: 0 };

/**
 * Order-preserving alignment of two same-type sibling runs.
 *
 * Maximises the number of matches first, then total content similarity, then
 * minimises positional drift. Similarity is the middle term for a reason: when
 * a sibling is deleted, several alignments tie on match count and only
 * similarity distinguishes "the ids slid down one slot" from "the ids stayed
 * with their content".
 *
 * Order preserving matters: a crossing match would mean two blocks swapped
 * identity, which is exactly the "sliding" failure, one
 * level below containers. (A genuine sibling swap is recovered by the subtree
 * anchor pass instead, which has evidence rather than a guess.)
 *
 * All comparisons are over integers, so no floating-point accumulation order
 * can make the result depend on anything but the inputs.
 *
 * Returns pairs of indices into `sList` / `fList`, ascending.
 */
function alignMonotone(sList: WalkNode[], fList: WalkNode[], opts: AlignOptions): Array<[number, number]> {
  const m = sList.length;
  const n = fList.length;

  // Eligibility and score of pairing sList[i] with fList[j].
  const pairDrift: number[][] = [];
  const pairSim: number[][] = [];
  for (let i = 0; i < m; i += 1) {
    const driftRow: number[] = [];
    const simRow: number[] = [];
    for (let j = 0; j < n; j += 1) {
      const s = sList[i];
      const f = fList[j];
      if (!s || !f) {
        driftRow.push(Number.POSITIVE_INFINITY);
        simRow.push(-1);
        continue;
      }
      const drift = Math.abs(s.index - f.index);
      const similarity = Math.round(opts.simOf(s, f) * 1000);
      const admissible = drift <= opts.maxDrift && (!opts.corroborate || opts.backed(s, f));
      driftRow.push(drift);
      simRow.push(admissible ? similarity : -1);
    }
    pairDrift.push(driftRow);
    pairSim.push(simRow);
  }
  const eligible = (i: number, j: number): boolean => (pairSim[i]?.[j] ?? -1) >= 0;

  const better = (a: Cell, b: Cell): boolean => {
    if (a.matches !== b.matches) return a.matches > b.matches;
    if (a.similarity !== b.similarity) return a.similarity > b.similarity;
    return a.drift < b.drift;
  };

  // best[i][j] — the best alignment of the suffixes starting at i, j.
  const best: Cell[][] = Array.from({ length: m + 1 }, () =>
    Array.from({ length: n + 1 }, () => ZERO),
  );
  const cell = (i: number, j: number): Cell => best[i]?.[j] ?? ZERO;

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      const skipS = cell(i + 1, j);
      const skipF = cell(i, j + 1);
      let choice = better(skipS, skipF) ? skipS : skipF;
      if (eligible(i, j)) {
        const rest = cell(i + 1, j + 1);
        const take: Cell = {
          matches: rest.matches + 1,
          similarity: rest.similarity + (pairSim[i]?.[j] ?? 0),
          drift: rest.drift + (pairDrift[i]?.[j] ?? 0),
        };
        if (better(take, choice)) choice = take;
      }
      const row = best[i];
      if (row) row[j] = choice;
    }
  }

  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const here = cell(i, j);
    const rest = cell(i + 1, j + 1);
    if (
      eligible(i, j) &&
      here.matches === rest.matches + 1 &&
      here.similarity === rest.similarity + (pairSim[i]?.[j] ?? 0) &&
      here.drift === rest.drift + (pairDrift[i]?.[j] ?? 0)
    ) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
      continue;
    }
    if (better(cell(i + 1, j), cell(i, j + 1))) i += 1;
    else j += 1;
  }
  return pairs;
}

/**
 * Clone a document, replacing every block id from `ids`, which is indexed by
 * pre-order position — the same traversal `walk` uses. Structure untouched.
 */
function remapIds(doc: ContentDoc, ids: readonly string[]): ContentDoc {
  let cursor = 0;
  const rewrite = (block: Block): Block => {
    const id = ids[cursor++] || block.id;
    switch (block.type) {
      case "section": {
        const next: SectionBlock = { ...block, id, blocks: block.blocks.map(rewrite) };
        return next;
      }
      case "item": {
        const next: ItemBlock = { ...block, id, blocks: block.blocks.map(rewrite) };
        return next;
      }
      case "group": {
        const next: GroupBlock = {
          ...block,
          id,
          items: block.items.map((item) => rewrite(item) as ItemBlock),
        };
        return next;
      }
      default:
        return { ...block, id };
    }
  };
  return { ...doc, blocks: doc.blocks.map(rewrite) };
}
