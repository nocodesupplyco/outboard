import { z } from "zod";
import { ArchetypeIdSchema, BlockIdSchema, PageIdSchema } from "./ids.js";
import { AcceptsSchema, RegistryKeySchema } from "./registry.js";

// Rules: the project's earned
// preferences, one per shape — "for this shape, prefer this expression".
// A rule is what a repeated per-block decision (a manifest lock) becomes
// when a person promotes it; demoting it turns the blocks it governed
// back into per-block decisions. Rules narrow, never widen: a rule
// reorders what eligibility offers and may not admit anything, override
// a lock, or touch content. `match` is the registry's own shape language
// read by shape alone — a rule keyed on `role` is refused.

export const RuleIdSchema = z.string().regex(/^rule\.[a-z0-9][a-z0-9.-]*$/, "expected a rule id like `rule.section-opener`");

/** A block on a page, as provenance names it: `page.pricing#b.plans`. */
export const BlockRefSchema = z.string().refine(
  (s) => {
    const cut = s.indexOf("#");
    return cut > 0 && PageIdSchema.safeParse(s.slice(0, cut)).success && BlockIdSchema.safeParse(s.slice(cut + 1)).success;
  },
  { message: "expected a block ref like `page.pricing#b.plans`" },
);
export type BlockRef = z.infer<typeof BlockRefSchema>;
export const blockRef = (pageId: string, blockId: string): BlockRef => `${pageId}#${blockId}`;
export const splitBlockRef = (ref: BlockRef): { pageId: string; blockId: string } => {
  const cut = ref.indexOf("#");
  return { pageId: ref.slice(0, cut), blockId: ref.slice(cut + 1) };
};

export const RuleSchema = z.strictObject({
  id: RuleIdSchema,
  /** The shape the rule governs, in the registry's accepts language. */
  match: AcceptsSchema,
  /** Scope to pages of one type; absent, the rule is project-wide. */
  archetype: ArchetypeIdSchema.optional(),
  prefer: RegistryKeySchema,
  // Provenance: the decisions that motivated the rule, who
  // promoted it, and when. A promotion is a commit; these say what it was.
  promotedFrom: z.array(BlockRefSchema).min(1).optional(),
  promotedBy: z.string().min(1).optional(),
  promotedAt: z.iso.datetime().optional(),
});
export type Rule = z.infer<typeof RuleSchema>;

export const RulesDocSchema = z
  .strictObject({
    $schema: z.literal("corpus/rules/v0.1"),
    rules: z.array(RuleSchema),
  })
  .refine((doc) => new Set(doc.rules.map((r) => r.id)).size === doc.rules.length, { message: "rule ids must be unique" });
export type RulesDoc = z.infer<typeof RulesDocSchema>;

export const EMPTY_RULES: RulesDoc = { $schema: "corpus/rules/v0.1", rules: [] };
