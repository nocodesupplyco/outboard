import type { Block, BlockType, ContentDoc, GroupBlock, ItemBlock, SectionBlock } from "@nocodesupplyco/outboard-schema";

/**
 * One block in a walked ContentDoc, with the structural context the matcher
 * needs: where it sits, what contains it, and what it contains.
 *
 * `children` covers BOTH container shapes — a section's / item's `blocks` and
 * a group's `items` — because the matcher treats "the things directly inside
 * this block" uniformly. `childField` records which one it was so the tree can
 * be rebuilt without guessing.
 */
export interface WalkNode {
  readonly block: Block;
  readonly id: string;
  readonly type: BlockType;
  /** Pre-order position in the whole document. Stable and deterministic. */
  readonly order: number;
  /** Index within the parent's child list (the document's own ordering). */
  readonly index: number;
  readonly parent: WalkNode | null;
  readonly children: WalkNode[];
  readonly childField: "blocks" | "items" | null;
  /** Human-readable location, e.g. `blocks[1].items[0].blocks[2]`. */
  readonly path: string;
}

export interface WalkResult {
  /** Every node, in pre-order. */
  readonly nodes: WalkNode[];
  /** The document's top-level blocks, in order. */
  readonly roots: WalkNode[];
  readonly byId: Map<string, WalkNode>;
}

export function isContainer(block: Block): block is SectionBlock | GroupBlock | ItemBlock {
  return block.type === "section" || block.type === "group" || block.type === "item";
}

function childrenOf(block: Block): { field: "blocks" | "items" | null; list: readonly Block[] } {
  if (block.type === "section" || block.type === "item") return { field: "blocks", list: block.blocks };
  if (block.type === "group") return { field: "items", list: block.items };
  return { field: null, list: [] };
}

/** Pre-order walk of a ContentDoc. Pure; allocates nothing shared with the input. */
export function walk(doc: ContentDoc): WalkResult {
  const nodes: WalkNode[] = [];
  const byId = new Map<string, WalkNode>();

  const visit = (block: Block, index: number, parent: WalkNode | null, path: string): WalkNode => {
    const { field, list } = childrenOf(block);
    const node: WalkNode = {
      block,
      id: block.id,
      type: block.type,
      order: nodes.length,
      index,
      parent,
      children: [],
      childField: field,
      path,
    };
    nodes.push(node);
    if (!byId.has(node.id)) byId.set(node.id, node);
    list.forEach((child, i) => {
      node.children.push(visit(child, i, node, `${path}.${field}[${i}]`));
    });
    return node;
  };

  const roots = doc.blocks.map((block, i) => visit(block, i, null, `blocks[${i}]`));
  return { nodes, roots, byId };
}
