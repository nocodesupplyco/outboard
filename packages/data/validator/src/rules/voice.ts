import type { ContentDoc } from "@nocodesupplyco/outboard-schema";
import type { Finding } from "../findings.js";
import type { RuleContext } from "../context.js";
import { collectText } from "../walk.js";

// Voice rules: voice profiles "are inputs to generation and
// gates in validation (lintable rules enforced at PR time; judgment rules
// surfaced to reviewers)". Banned terms are the canonical lintable rule —
// mechanical to check, so an error. Register, reading level, and sentence
// length need judgment and stay out of the validator.

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Word-bounded, case-insensitive pattern for a banned term. `\b` is
 *  ASCII-only — it never matches next to "ü" and misfires around
 *  punctuation edges like "e.g." — so boundaries are Unicode lookarounds
 *  on [\p{L}\p{N}], enforced only where the term's own edge is a word
 *  character (same semantics as corpus-search's isWordChar guard). */
function termPattern(lowered: string): RegExp {
  const prefix = WORD_CHAR.test(lowered[0] ?? "") ? "(?<![\\p{L}\\p{N}])" : "";
  const suffix = WORD_CHAR.test(lowered[lowered.length - 1] ?? "") ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(`${prefix}${escapeRegExp(lowered)}${suffix}`, "iu");
}

export function voiceRules(ctx: RuleContext): Finding[] {
  const findings: Finding[] = [];

  // A voice doc governs (surface × segment); text does not vary by
  // surface, so per segment we check the UNION of banned terms across
  // that segment's voice docs, remembering EVERY governing id per term
  // for the message. The segment part of a voice id may itself be dotted
  // (voice.web.emea.enterprise governs segment part "emea.enterprise").
  const bannedBySegment = new Map<string, Map<string, Set<string>>>();
  for (const voice of ctx.corpus.voices.values()) {
    const part = voice.id.split(".").slice(2).join(".");
    if (!part) continue;
    const terms = bannedBySegment.get(part) ?? new Map<string, Set<string>>();
    for (const term of voice.banned ?? []) {
      const lowered = term.toLowerCase();
      const ids = terms.get(lowered) ?? new Set<string>();
      ids.add(voice.id);
      terms.set(lowered, ids);
    }
    bannedBySegment.set(part, terms);
  }
  if (bannedBySegment.size === 0) return findings;

  // The baseline view is governed by whichever segment declares
  // `baseline: true` — not a segment literally named "baseline".
  const baselinePart = ctx.baselineSegmentId
    ? ctx.baselineSegmentId.replace(/^seg\./, "")
    : "baseline";

  const check = (
    content: ContentDoc,
    segmentPart: string,
    file: string,
    alreadyReported: Set<string> | null,
    reportInto: Set<string> | null,
  ) => {
    const terms = bannedBySegment.get(segmentPart);
    if (!terms || terms.size === 0) return;
    const compiled = [...terms].map(
      ([lowered, voiceIds]) =>
        [lowered, voiceIds, termPattern(lowered)] as const,
    );
    for (const site of collectText(content)) {
      for (const [lowered, voiceIds, pattern] of compiled) {
        if (!pattern.test(site.text)) continue;
        const key = `${site.blockId ?? "meta"}|${site.path}|${lowered}`;
        // An overlay view repeats most of the baseline text; only report
        // what the baseline check did not already flag.
        if (alreadyReported?.has(key)) continue;
        reportInto?.add(key);
        findings.push({
          severity: "error",
          rule: "voice/banned-term",
          file,
          path: site.blockId ? `${site.blockId}.${site.path}` : site.path,
          message: `"${lowered}" is banned by ${[...voiceIds].sort().join(", ")}`,
        });
      }
    }
  };

  for (const [slug, page] of ctx.corpus.pages) {
    const baselineReported = new Set<string>();
    check(
      page.content,
      baselinePart,
      `pages/${slug}/content.json`,
      null,
      baselineReported,
    );
    // A segment's own words, when the caller reads overlays.
    const effective = ctx.effective;
    if (!effective) continue;
    for (const [base, overlay] of page.overlays) {
      const part = overlay.segment.startsWith("seg.")
        ? overlay.segment.slice("seg.".length)
        : overlay.segment;
      check(effective(page.content, overlay), part, `pages/${slug}/overlays/${base}.json`, baselineReported, null);
    }
  }

  return findings;
}
