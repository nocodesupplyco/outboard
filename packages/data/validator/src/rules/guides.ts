import type { Finding } from "../findings.js";
import type { RuleContext } from "../context.js";

// Guide rules (guides amendment §4). Duplicate ids are errors — every
// consumer resolves guides by id first-match. Unknown `relates` ids are
// warnings only: knowledge may legitimately lead the structure it
// describes.

export function guideRules(ctx: RuleContext): Finding[] {
  const findings: Finding[] = [];

  const knownIds = new Set<string>();
  for (const segment of ctx.corpus.segments.values()) knownIds.add(segment.id);
  for (const guide of ctx.corpus.guides.values()) knownIds.add(guide.id);
  for (const [slug, page] of ctx.corpus.pages) {
    knownIds.add(page.content.id);
    knownIds.add(`page.${slug}`);
  }

  const seenIds = new Map<string, string>();
  for (const [base, guide] of ctx.corpus.guides) {
    const prior = seenIds.get(guide.id);
    if (prior !== undefined) {
      findings.push({
        severity: "error",
        rule: "guides/duplicate-id",
        file: `guides/${base}.json`,
        path: guide.id,
        message: `guide id ${guide.id} is already defined in guides/${prior}.json`,
      });
    } else {
      seenIds.set(guide.id, base);
    }

    const expectedBase = guide.id.slice("guide.".length);
    if (base !== expectedBase) {
      findings.push({
        severity: "warning",
        rule: "guides/file-name",
        file: `guides/${base}.json`,
        path: guide.id,
        message: `guide ${guide.id} should live in guides/${expectedBase}.json`,
      });
    }

    for (const ref of guide.relates ?? []) {
      if (!knownIds.has(ref)) {
        findings.push({
          severity: "warning",
          rule: "guides/relates-exist",
          file: `guides/${base}.json`,
          path: ref,
          message: `relates entry ${ref} does not match any known segment, page, or guide id`,
        });
      }
    }
  }

  return findings;
}
