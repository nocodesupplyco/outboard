import { type Block, attrText } from "@nocodesupplyco/outboard-schema";
import { textFingerprint } from "./fingerprint.js";
import { type WalkNode, isContainer } from "./walk.js";

/**
 * Content similarity — the corroboration the position pass needs.
 *
 * Position alone is only trustworthy when nothing was inserted or deleted
 * (a correction to the first design). The moment the child count differs, "slot 2" on one side
 * and "slot 2" on the other may be different blocks, so a positional match has
 * to be backed by evidence that the two blocks are *about the same thing*.
 * That evidence is deliberately fuzzy, not exact: rewording must survive it,
 * and adding a bullet to a section must cost a container almost nothing.
 *
 * The measure is the Sørensen–Dice coefficient over the set of normalized word
 * tokens: `2·|A∩B| / (|A|+|B|)`. Pure, symmetric, order-insensitive, and free
 * of any iteration-order dependence.
 */

/** Lowercased alphanumeric word tokens. Deterministic, locale-independent. */
export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (token !== "") out.add(token);
  }
  return out;
}

/**
 * Dice over two token sets.
 *
 * Two empty texts are treated as identical (there is nothing to disagree
 * about); one empty and one not scores 0, because there is no evidence at all
 * that they are the same block.
 */
export function diceSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/**
 * Everything a reader perceives as *this* block's own words.
 *
 * Closed-enum discriminators — a group's `role`, a section's `role`, a media
 * `intent` — are deliberately left out. They are drawn from a handful of
 * values, so every block of a kind shares them; counting them as evidence
 * would mean two unrelated logo strips "agree" simply by both being logo
 * strips, which is the S3 failure in miniature. They already carry their
 * full weight in the exact key.
 */
export function ownText(block: Block): string {
  switch (block.type) {
    case "section":
      return [block.title ?? "", block.subtitle ?? ""].join(" ");
    case "group":
      return "";
    case "item":
      return [
        block.title ?? "",
        ...Object.entries(block.attrs ?? {})
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, value]) => `${key} ${attrText(value)}`),
      ].join(" ");
    case "quote":
      return [
        textFingerprint(block),
        block.attribution.name,
        block.attribution.role ?? "",
        block.attribution.org ?? "",
      ].join(" ");
    case "embed":
      return block.component;
    default:
      return textFingerprint(block);
  }
}

/**
 * A container's own words plus every descendant's, joined.
 *
 * Containers are compared on their subtree even though they *fingerprint* on
 * their own fields only. The reason the fingerprint excludes the subtree is
 * brittleness — one added bullet would change an exact hash and retire the
 * whole ancestry. A similarity is not brittle: the same added bullet moves it
 * by a percent, while a wholesale replacement drops it to nothing. That is
 * exactly the discrimination a container needs and an exact key cannot give.
 */
export function subtreeText(node: WalkNode): string {
  const parts: string[] = [ownText(node.block)];
  const visit = (n: WalkNode): void => {
    for (const child of n.children) {
      parts.push(ownText(child.block));
      visit(child);
    }
  };
  visit(node);
  return parts.join(" ");
}

/** The text a node is compared on: its subtree if it contains one, else its own. */
export function comparableText(node: WalkNode): string {
  return isContainer(node.block) ? subtreeText(node) : ownText(node.block);
}

/**
 * Is the similarity between two token sets strong enough to corroborate a
 * match at `floor`?
 *
 * Two conditions, not one. The Dice coefficient must clear the floor, AND the
 * two texts must share at least two tokens — because on short texts Dice is
 * noisy in exactly the direction that hurts: "Arcadia Labs logo" and "Contoso
 * logo" share one word out of two and three, which scores 0.40 while meaning
 * nothing at all. A single word in common is a coincidence; two is evidence.
 * The rule is waived when one side has fewer than two tokens to give, where
 * the single shared token is all the evidence there could be ("BBB" against
 * "BBB, rewritten").
 */
export function corroborates(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
  floor: number,
): boolean {
  if (diceSimilarity(a, b) < floor) return false;
  if (Math.min(a.size, b.size) < 2) return true;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) {
      shared += 1;
      if (shared >= 2) return true;
    }
  }
  return false;
}

/** Memoized per-node token sets, so an O(n·m) alignment stays cheap. */
export function tokenizer(): (node: WalkNode) => ReadonlySet<string> {
  const cache = new Map<WalkNode, ReadonlySet<string>>();
  return (node) => {
    const hit = cache.get(node);
    if (hit) return hit;
    const computed = tokens(comparableText(node));
    cache.set(node, computed);
    return computed;
  };
}
