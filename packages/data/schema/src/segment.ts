import { z } from "zod";
import { SegmentIdSchema } from "./ids.js";

export const SIGNAL_EVENTS = ["pageview", "dwell", "interact", "convert"] as const;
export const SignalEventSchema = z.enum(SIGNAL_EVENTS);
export type SignalEvent = z.infer<typeof SignalEventSchema>;

export const UtmRuleSchema = z.strictObject({
  param: z.string(),
  equals: z.string(),
});
export type UtmRule = z.infer<typeof UtmRuleSchema>;

export const SignalSchema = z.strictObject({
  event: SignalEventSchema,
  // A block/page id or id-pattern, e.g. "page.pricing" or "b.security-*".
  match: z.string(),
  weight: z.number().min(0).max(1),
  minMs: z.number().int().positive().optional(),
});
export type Signal = z.infer<typeof SignalSchema>;

// Precedence is normative: declared > campaign > inferred.
export const AssignmentSchema = z.strictObject({
  declared: z
    .strictObject({ personaKeys: z.array(z.string()).min(1) })
    .optional(),
  campaign: z
    .strictObject({
      utm: z.array(UtmRuleSchema).optional(),
      referrers: z.array(z.string()).optional(),
    })
    .optional(),
  inferred: z
    .strictObject({
      signals: z.array(SignalSchema).min(1),
      threshold: z.number().min(0).max(1),
      decay: z.strictObject({ halfLifeHours: z.number().positive() }),
    })
    .optional(),
});
export type Assignment = z.infer<typeof AssignmentSchema>;

export const SegmentDocSchema = z.strictObject({
  $schema: z.literal("corpus/segment/v0.1"),
  id: SegmentIdSchema,
  label: z.string(),
  // Exactly one segment per corpus sets this true (validator rule, M1).
  baseline: z.boolean(),
  assignment: AssignmentSchema.optional(),
});
export type SegmentDoc = z.infer<typeof SegmentDocSchema>;
