import type { Block } from "@nocodesupplyco/outboard-schema";
import type { Finding } from "../findings.js";
import type { RuleContext } from "../context.js";
import { walkBlocks } from "../walk.js";

// Asset rules. The index is the registry of what a media block may
// name; a ref it does not know is a warning, not an error — the site still
// renders (a placeholder where the visual will go, the content model lets content
// omit the asset entirely), and the page should not be held back from a
// publish for a picture. Two ids for one asset is an error: the index
// would answer the ref two ways.

export function assetRules(ctx: RuleContext): Finding[] {
  const findings: Finding[] = [];
  const index = ctx.corpus.assets;
  const known = new Set<string>();
  if (index) {
    for (const asset of index.assets) {
      if (known.has(asset.id)) {
        findings.push({
          severity: "error",
          rule: "assets/duplicate-id",
          file: "assets/assets.json",
          path: asset.id,
          message: `${asset.id} is listed more than once`,
        });
      }
      known.add(asset.id);
    }
  }
  for (const page of ctx.corpus.pages.values()) {
    const file = `pages/${page.slug}/content.json`;
    // A page's own share picture: unknown, previews fall back to the site's.
    const image = page.content.meta.image;
    if (image !== undefined && !known.has(image)) {
      findings.push({ severity: "warning", rule: "assets/unknown-ref", file, path: "meta.image", message: `${image} is not in assets/assets.json; link previews use the site’s picture` });
    }
    walkBlocks(page.content.blocks, (block: Block) => {
      if (block.type !== "media" || block.assetRef === undefined || known.has(block.assetRef)) return;
      findings.push({
        severity: "warning",
        rule: "assets/unknown-ref",
        file,
        path: block.id,
        message: index
          ? `${block.assetRef} is not in assets/assets.json; the site shows a placeholder`
          : `${block.assetRef} names an asset, but the corpus has no assets/assets.json; the site shows a placeholder`,
      });
    });
  }
  return findings;
}
