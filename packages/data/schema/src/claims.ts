import { z } from "zod";
import { ClaimIdSchema, DateStringSchema, SegmentIdSchema } from "./ids.js";

export const CLAIM_KINDS = ["market", "product", "pricing", "compliance"] as const;
export const ClaimKindSchema = z.enum(CLAIM_KINDS);
export type ClaimKind = z.infer<typeof ClaimKindSchema>;

/** A claim's value as a page shows it: "12,000+", 49, true. */
export const ClaimValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type ClaimValue = z.infer<typeof ClaimValueSchema>;

export const ClaimSchema = z.strictObject({
  id: ClaimIdSchema,
  statement: z.string(),
  kind: ClaimKindSchema,
  /** The figure the statement carries, as shown wherever the claim is
   *  cited by an attribute: one place to change a price. */
  value: ClaimValueSchema.optional(),
  evidence: z.string(), // e.g. "internal://research/2026-q2-usage.pdf"
  approvedBy: z.string(),
  approvedAt: DateStringSchema,
  expires: DateStringSchema.optional(),
  // Short surface names ("web", "email") or "*" for all.
  surfaces: z.union([z.literal("*"), z.array(z.string()).min(1)]),
  segments: z.union([z.literal("*"), z.array(SegmentIdSchema).min(1)]),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const ClaimsRegistrySchema = z.strictObject({
  $schema: z.literal("corpus/claims/v0.1"),
  claims: z.array(ClaimSchema),
});
export type ClaimsRegistry = z.infer<typeof ClaimsRegistrySchema>;
