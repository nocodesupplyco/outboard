import { type Block, type ContentDoc, type InlineRun, type ListEntry, flattenList, isClaimRef, listEntryChildren, listEntryRuns } from "@nocodesupplyco/outboard-schema";

export function walkBlocks(blocks: Block[], visit: (block: Block, parent: Block | null) => void, parent: Block | null = null): void {
  for (const block of blocks) {
    visit(block, parent);
    if (block.type === "section" || block.type === "item") {
      walkBlocks(block.blocks, visit, block);
    } else if (block.type === "group") {
      walkBlocks(block.items, visit, block);
    }
  }
}

export function collectBlockIds(blocks: Block[]): string[] {
  const ids: string[] = [];
  walkBlocks(blocks, (b) => ids.push(b.id));
  return ids;
}

/** Child block ids of a container (section blocks / group items), else null. */
export function childIds(block: Block): string[] | null {
  if (block.type === "section") return block.blocks.map((b) => b.id);
  if (block.type === "group") return block.items.map((i) => i.id);
  if (block.type === "item") return block.blocks.map((b) => b.id);
  return null;
}

export interface ClaimRefSite {
  claimRef: string;
  /** Block id the reference sits in (or nearest known block for overlay values). */
  blockId: string;
  /** The run's own words, when the reference is a run's (a sentence citing the claim). */
  text?: string;
}

export function collectClaimRefs(blocks: Block[]): ClaimRefSite[] {
  const sites: ClaimRefSite[] = [];
  const fromRuns = (runs: InlineRun[], blockId: string) => {
    for (const run of runs) {
      if (run.claimRef) sites.push({ claimRef: run.claimRef, blockId, ...(run.t ? { text: run.t } : {}) });
    }
  };
  walkBlocks(blocks, (block) => {
    switch (block.type) {
      case "text":
        fromRuns(block.content, block.id);
        break;
      case "quote":
        fromRuns(block.content, block.id);
        if (block.claimRef) sites.push({ claimRef: block.claimRef, blockId: block.id });
        break;
      case "list":
        for (const runs of flattenList(block.items)) fromRuns(runs, block.id);
        break;
      case "item":
        // An attribute that cites a claim.
        for (const value of Object.values(block.attrs ?? {})) if (isClaimRef(value)) sites.push({ claimRef: value.claimRef, blockId: block.id });
        break;
      default:
        break;
    }
  });
  return sites;
}

export interface LinkTargetSite {
  target: string;
  blockId: string;
}

/** Every run-level link target in the document. Action targets are
 *  separate — they live on the block, not in runs. */
export function collectLinkTargets(blocks: Block[]): LinkTargetSite[] {
  const sites: LinkTargetSite[] = [];
  const fromRuns = (runs: InlineRun[], blockId: string) => {
    for (const run of runs) {
      if (run.target) sites.push({ target: run.target, blockId });
    }
  };
  walkBlocks(blocks, (block) => {
    switch (block.type) {
      case "text":
      case "quote":
        fromRuns(block.content, block.id);
        break;
      case "list":
        for (const runs of flattenList(block.items)) fromRuns(runs, block.id);
        break;
      default:
        break;
    }
  });
  return sites;
}

/** Recursively scan an unknown overlay patch value for `claimRef` strings. */
export function scanClaimRefs(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) scanClaimRefs(entry, out);
  } else if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "claimRef" && typeof entry === "string") out.push(entry);
      else scanClaimRefs(entry, out);
    }
  }
  return out;
}

/** One piece of prose in a page, and where it sits. */
export interface TextSite {
  blockId: string | null;
  path: string;
  text: string;
}

function runsText(runs: InlineRun[]): string {
  return runs.map((run) => run.t).join("");
}

/** Every piece of prose a page shows — titles, subtitles, runs, list
 *  entries, cells, labels, alt text — in reading order. */
export function collectText(content: ContentDoc): TextSite[] {
  const sites: TextSite[] = [];
  const push = (blockId: string | null, path: string, text: string | undefined) => {
    if (text) sites.push({ blockId, path, text });
  };
  push(null, "meta.title", content.meta.title);
  push(null, "meta.description", content.meta.description);
  const walk = (blocks: Block[]) => {
    for (const block of blocks) {
      switch (block.type) {
        case "section":
          push(block.id, "title", block.title);
          push(block.id, "subtitle", block.subtitle);
          walk(block.blocks);
          break;
        case "item":
          push(block.id, "title", block.title);
          walk(block.blocks);
          break;
        case "group":
          walk(block.items);
          break;
        case "text":
          push(block.id, "content", runsText(block.content));
          break;
        case "list":
          {
            const visit = (entries: ListEntry[], prefix: string): void => {
              entries.forEach((entry, i) => {
                push(block.id, `${prefix}${i}`, runsText(listEntryRuns(entry)));
                visit(listEntryChildren(entry), `${prefix}${i}.items.`);
              });
            };
            visit(block.items, "items.");
          }
          break;
        case "quote":
          push(block.id, "content", runsText(block.content));
          push(block.id, "attribution.name", block.attribution.name);
          break;
          break;
        case "action":
          push(block.id, "label", block.label);
          break;
        case "media":
          push(block.id, "alt", block.alt);
          break;
        case "embed":
        case "code":
          // Code is not prose: no spelling, voice, or figure check reads it.
          break;
      }
    }
  };
  walk(content.blocks);
  return sites;
}
