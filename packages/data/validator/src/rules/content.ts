import type { Finding } from "../findings.js";
import { type RuleContext, claimAllowsSegment } from "../context.js";
import { collectClaimRefs, collectLinkTargets, collectText, walkBlocks } from "../walk.js";
import { assertionsIn, factAttrs, saysClaimFigure } from "../figures.js";

export function contentRules(ctx: RuleContext): Finding[] {
  const findings: Finding[] = [];
  const pageIds = new Set([...ctx.corpus.pages.values()].map((p) => p.content.id));

  for (const page of ctx.corpus.pages.values()) {
    const file = `pages/${page.slug}/content.json`;
    const { content } = page;

    if (content.id !== `page.${page.slug}`) {
      findings.push({
        severity: "warning",
        rule: "content/page-dir",
        file,
        message: `page id ${content.id} does not match its directory (expected page.${page.slug})`,
      });
    }

    // Block IDs are load-bearing: unique within the page.
    const seen = new Set<string>();
    walkBlocks(content.blocks, (block) => {
      if (seen.has(block.id)) {
        findings.push({
          severity: "error",
          rule: "content/duplicate-block-id",
          file,
          path: block.id,
          message: `duplicate block id ${block.id}`,
        });
      }
      seen.add(block.id);
    });

    // A figure nobody stands behind: prose that asserts a
    // number in a block with no claimRef. A warning — the lint's review
    // list, never a gate: the sentence may be true, but nothing says so.
    const claimSites = collectClaimRefs(content.blocks);
    const bound = new Set(claimSites.map((site) => site.blockId));
    // Words that cite a claim but no longer say its figure: a
    // sentence keeps its own words, so a changed claim can leave it behind.
    for (const site of claimSites) {
      const claim = site.text ? ctx.claimById.get(site.claimRef) : undefined;
      if (!claim || saysClaimFigure(site.text!, claim.value)) continue;
      findings.push({
        severity: "warning",
        rule: "claims/stale-figure",
        file,
        path: site.blockId,
        message: `"${site.text}" cites ${claim.id} but doesn't say its figure (${String(claim.value)}) — bring the words in line with the claim`,
      });
    }
    for (const site of collectText(content)) {
      if (site.blockId !== null && bound.has(site.blockId)) continue;
      for (const sentence of assertionsIn(site.text)) {
        findings.push({
          severity: "warning",
          rule: "claims/unbound-figure",
          file,
          path: site.blockId ?? site.path,
          message: `"${sentence}" states a figure no claim stands behind — cite one with claimRef, or register it`,
        });
      }
    }
    // An attribute that states a fact — a price, a figure — as a literal:
    // the path names the block and the key, so the lint can
    // offer the claim to register and cite.
    for (const fact of factAttrs(content)) {
      findings.push({
        severity: "warning",
        rule: "claims/unbound-figure",
        file,
        path: `${fact.blockId}#${fact.key}`,
        message: `${fact.title ? `"${fact.title}": ` : ""}${fact.key} ${String(fact.value)} states a fact no claim stands behind — register it and cite it`,
      });
    }

    // Claim references: must exist, be unexpired, and permit the
    // baseline segment (baseline content is what every segment inherits).
    for (const site of claimSites) {
      const claim = ctx.claimById.get(site.claimRef);
      if (!claim) {
        findings.push({
          severity: "error",
          rule: "claims/unknown-ref",
          file,
          path: site.blockId,
          message: `claimRef ${site.claimRef} is not in the claims registry`,
        });
        continue;
      }
      if (claim.expires && claim.expires < ctx.now) {
        findings.push({
          severity: "error",
          rule: "claims/expired-ref",
          file,
          path: site.blockId,
          message: `claim ${claim.id} expired ${claim.expires} (validating as of ${ctx.now})`,
        });
      }
      if (!claimAllowsSegment(claim, ctx.baselineSegmentId)) {
        findings.push({
          severity: "error",
          rule: "claims/segment-scope",
          file,
          path: site.blockId,
          message: `claim ${claim.id} is restricted to segments [${
            claim.segments === "*" ? "*" : claim.segments.join(", ")
          }] and may not appear in baseline content`,
        });
      }
      if (claim.surfaces !== "*" && ctx.surfaceShortNames.size > 0) {
        const usable = claim.surfaces.some((s) => ctx.surfaceShortNames.has(s));
        if (!usable) {
          findings.push({
            severity: "error",
            rule: "claims/surface-scope",
            file,
            path: site.blockId,
            message: `claim ${claim.id} permits no configured surface (allows: ${claim.surfaces.join(", ")})`,
          });
        }
      }
    }

    walkBlocks(content.blocks, (block) => {
      // Diagrams carry information — an empty alt would drop content.
      if (block.type === "media" && block.intent === "diagram" && block.alt.trim() === "") {
        findings.push({
          severity: "error",
          rule: "content/media-alt",
          file,
          path: block.id,
          message: "media with intent \"diagram\" is content and requires non-empty alt",
        });
      }

      // Embeds must reference a registered component — in a corpus
      // with the registry layer. Without one, the component an
      // embed names is the site's own, and the site resolves it.
      if (block.type === "embed" && ctx.corpus.registryLayer) {
        if (!ctx.corpus.registry) {
          findings.push({
            severity: "error",
            rule: "content/embed-component",
            file,
            path: block.id,
            message: `embed references ${block.component} but components/registry.json is missing`,
          });
        } else if (!(block.component in ctx.corpus.registry.affordances)) {
          findings.push({
            severity: "error",
            rule: "content/embed-component",
            file,
            path: block.id,
            message: `embed component ${block.component} is not in the affordance registry`,
          });
        } else {
          // The props an embed carries are the ones its affordance
          // declares, typed as declared, the required ones present. An
          // undeclared key never reaches a component; a wrong type would
          // render as nothing or as the wrong thing.
          const declared = ctx.corpus.registry.affordances[block.component]?.props ?? {};
          const given = block.props ?? {};
          const bad = (name: string, message: string) =>
            findings.push({ severity: "error", rule: "content/embed-props", file, path: `${block.id}.props.${name}`, message });
          for (const [name, value] of Object.entries(given)) {
            const spec = declared[name];
            if (!spec) bad(name, `${block.component} declares no prop named ${name}`);
            else if (typeof value !== spec.type) bad(name, `${block.component}.${name} is a ${spec.type}, got ${JSON.stringify(value)}`);
            else if (spec.values !== undefined && !spec.values.some((v) => v === value)) bad(name, `${JSON.stringify(value)} is not among ${block.component}.${name}'s declared values`);
          }
          for (const [name, spec] of Object.entries(declared)) {
            if (spec.required === true && given[name] === undefined && spec.default === undefined) bad(name, `${block.component} requires prop ${name}`);
          }
        }
      }

      // Page-reference targets must resolve within the corpus.
      if (block.type === "action" && block.target.startsWith("page.") && !pageIds.has(block.target)) {
        findings.push({
          severity: "error",
          rule: "content/action-target",
          file,
          path: block.id,
          message: `action target ${block.target} does not match any page in the corpus`,
        });
      }
    });

    // Run-level link targets follow the same convention as action.target
    //: a dangling page.* reference is a broken link at render time.
    for (const site of collectLinkTargets(content.blocks)) {
      if (site.target.startsWith("page.") && !pageIds.has(site.target)) {
        findings.push({
          severity: "error",
          rule: "content/link-target",
          file,
          path: site.blockId,
          message: `link target ${site.target} does not match any page in the corpus`,
        });
      }
    }
  }

  return findings;
}
