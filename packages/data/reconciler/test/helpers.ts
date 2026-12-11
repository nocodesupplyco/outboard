import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Block,
  type ContentDoc,
  ContentDocSchema,
  type GroupRole,
  type InlineRun,
  type ItemBlock,
  flattenList,
} from "@nocodesupplyco/outboard-schema";

const CORPUS = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));

export function pricingFixture(): ContentDoc {
  return ContentDocSchema.parse(
    JSON.parse(readFileSync(join(CORPUS, "pages", "pricing", "content.json"), "utf8")),
  );
}

export function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Direct children of a container block, as a mutable array. */
export function childList(block: Block): Block[] | null {
  if (block.type === "section" || block.type === "item") return block.blocks;
  if (block.type === "group") return block.items as unknown as Block[];
  return null;
}

/** Pre-order block ids — the same order `walk` produces. */
export function idsOf(doc: ContentDoc): string[] {
  const out: string[] = [];
  const visit = (block: Block): void => {
    out.push(block.id);
    for (const child of childList(block) ?? []) visit(child);
  };
  doc.blocks.forEach(visit);
  return out;
}

export function findBlock(doc: ContentDoc, id: string): Block {
  const found = findIn(doc.blocks, id);
  if (!found) throw new Error(`no block ${id}`);
  return found;
}

function findIn(blocks: Block[], id: string): Block | null {
  for (const block of blocks) {
    if (block.id === id) return block;
    const nested = findIn(childList(block) ?? [], id);
    if (nested) return nested;
  }
  return null;
}

/** The array a block lives in, plus its index. */
export function siblingsOf(doc: ContentDoc, id: string): { list: Block[]; index: number } {
  const search = (list: Block[]): { list: Block[]; index: number } | null => {
    const index = list.findIndex((b) => b.id === id);
    if (index >= 0) return { list, index };
    for (const block of list) {
      const nested = search(childList(block) ?? []);
      if (nested) return nested;
    }
    return null;
  };
  const found = search(doc.blocks);
  if (!found) throw new Error(`no block ${id}`);
  return found;
}

/**
 * Replace every block id with a positional, content-independent one.
 *
 * This is the whole point of the churn suite: a derivation or re-import hands
 * the reconciler ids it minted itself, carrying no memory of the stored ones.
 * Keeping any stored id here would be cheating.
 */
export function remint(doc: ContentDoc, prefix = "b.fresh"): ContentDoc {
  let n = 0;
  const rewrite = (block: Block): Block => {
    const id = `${prefix}-${++n}`;
    if (block.type === "section" || block.type === "item") {
      return { ...block, id, blocks: block.blocks.map(rewrite) };
    }
    if (block.type === "group") {
      return { ...block, id, items: block.items.map((i) => rewrite(i) as typeof i) };
    }
    return { ...block, id };
  };
  return { ...doc, blocks: doc.blocks.map(rewrite) };
}

export function runs(text: string): InlineRun[] {
  return [{ t: text }];
}

export function text(id: string, content: string, role?: string): Block {
  return role === undefined
    ? { id, type: "text", content: runs(content) }
    : { id, type: "text", role, content: runs(content) };
}

export function list(id: string, items: string[], ordered = false): Block {
  return { id, type: "list", ordered, items: items.map(runs) };
}

export function action(id: string, label: string): Block {
  return { id, type: "action", intent: "primary-convert", label, target: "page.signup" };
}

export function section(id: string, title: string, blocks: Block[]): Block {
  return { id, type: "section", title, blocks };
}

export function doc(blocks: Block[]): ContentDoc {
  return {
    $schema: "corpus/content/v0.1",
    id: "page.test",
    meta: { title: "Test", intent: "conversion", canonicalUrl: "/test" },
    blocks,
  };
}

/** Plain text of a block, for asserting what an id ended up pointing at. */
export function plainText(block: Block): string {
  switch (block.type) {
    case "text":
    case "quote":
      return block.content.map((r) => r.t).join("");
    case "list":
      return flattenList(block.items).map((i) => i.map((r) => r.t).join("")).join(" | ");
    case "action":
      return block.label;
    case "section":
      return block.title ?? "";
    case "item":
      return block.title ?? "";
    default:
      return "";
  }
}

export function item(id: string, title: string, blocks: Block[] = []): Block {
  return { id, type: "item", title, blocks };
}

export function group(id: string, role: GroupRole, items: Block[]): Block {
  return { id, type: "group", role, items: items as ItemBlock[] };
}

export function media(id: string, alt: string): Block {
  return { id, type: "media", intent: "illustration", alt };
}

/**
 * Re-mint every id the way a real derivation does: a slug of the block's own
 * content, de-duplicated with a numeric suffix.
 *
 * This matters. `remint`'s `b.fresh-N` ids make a stored/fresh id collision
 * impossible by construction, which quietly excuses the whole de-collision
 * path from ever being exercised. Heading-slug ids are what the markdown lens
 * actually mints, and they collide with stored ids constantly — `b.plans`,
 * `b.faq`, `b.hero` are exactly what both sides produce.
 */
export function remintSlug(doc: ContentDoc): ContentDoc {
  const seen = new Map<string, number>();
  const mint = (block: Block): string => {
    const base = `b.${slug(slugSource(block)) || block.type}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };
  const rewrite = (block: Block): Block => {
    const id = mint(block);
    if (block.type === "section" || block.type === "item") {
      return { ...block, id, blocks: block.blocks.map(rewrite) };
    }
    if (block.type === "group") {
      return { ...block, id, items: block.items.map((i) => rewrite(i) as typeof i) };
    }
    return { ...block, id };
  };
  return { ...doc, blocks: doc.blocks.map(rewrite) };
}

function slugSource(block: Block): string {
  switch (block.type) {
    case "section":
      return block.title ?? block.role ?? "section";
    case "group":
      return block.role ?? "group";
    case "item":
      return block.title ?? "item";
    case "embed":
      return block.component;
    default:
      return plainTextOf(block);
  }
}

function plainTextOf(block: Block): string {
  switch (block.type) {
    case "text":
    case "quote":
      return block.content.map((r) => r.t).join(" ");
    case "list":
      return flattenList(block.items).map((i) => i.map((r) => r.t).join(" ")).join(" ");
    case "media":
      return block.alt;
    case "action":
      return block.label;
    default:
      return block.type;
  }
}

/** First few words, lowercased and hyphenated — the heading-slug convention. */
function slug(text: string): string {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "")
    .slice(0, 4)
    .join("-");
}
