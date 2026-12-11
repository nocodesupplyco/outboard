import type { ContentDoc, OverlayDoc } from "@nocodesupplyco/outboard-schema";
import type { Finding } from "./findings.js";
import type { LoadedCorpus } from "./load.js";
import { buildContext, type RuleContext } from "./context.js";
import { corpusRules } from "./rules/corpus.js";
import { contentRules } from "./rules/content.js";
import { guideRules } from "./rules/guides.js";
import { voiceRules } from "./rules/voice.js";
import { assetRules } from "./rules/assets.js";
import { collectionRules } from "./rules/collections.js";

export interface ValidateOptions {
  /** Date claim expiry is checked against. Callers supply it — the rule
   *  engine itself never reads the clock (determinism). */
  now: Date;
  /** Rules beyond a corpus's content rules: a layer that reads more of the
   *  corpus (a component registry) brings its own. */
  rules?: Rule[];
  /** A page as one segment reads it, for a corpus whose layer has overlays;
   *  without it only the page as written is read. */
  effective?: (content: ContentDoc, overlay: OverlayDoc) => ContentDoc;
}

export type Rule = (ctx: RuleContext) => Finding[];

export function validateCorpus(corpus: LoadedCorpus, options: ValidateOptions): Finding[] {
  const ctx = buildContext(corpus, options.now, options.effective);
  const findings = [
    ...corpus.findings,
    ...corpusRules(ctx),
    ...contentRules(ctx),
    ...guideRules(ctx),
    ...voiceRules(ctx),
    ...assetRules(ctx),
    ...collectionRules(ctx),
    ...(options.rules ?? []).flatMap((rule) => rule(ctx)),
  ];
  return findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) ||
      a.rule.localeCompare(b.rule),
  );
}
