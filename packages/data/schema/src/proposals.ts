import { z } from "zod";
import { RuleSchema } from "./rules.js";

// Proposals: the inbox's filed state, in the
// corpus. A rule Claude composed waits here, open, for a person to
// accept in Plan's Decisions card; a suggestion a person set aside is
// recorded here with the evidence it had, so it stays quiet until the
// case is stronger. Accepting a proposal is a promotion and
// removes the entry: rules.json is the record of what was accepted,
// this file of what waits and what was declined — together, the
// inbox's accept rate and unread age read from files alone.

export const ProposalStatusSchema = z.enum(["open", "set-aside"]);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

export const ProposalSchema = z.strictObject({
  rule: RuleSchema,
  /** Who filed it: "Claude", or a person. */
  by: z.string().min(1),
  at: z.iso.datetime(),
  reasoning: z.string().min(1).optional(),
  status: ProposalStatusSchema,
  /** How many blocks decided it that way when it was set aside; a stronger case re-surfaces it. */
  evidence: z.number().int().min(0).optional(),
  statusAt: z.iso.datetime().optional(),
  statusBy: z.string().min(1).optional(),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export const ProposalsDocSchema = z
  .strictObject({
    $schema: z.literal("corpus/proposals/v0.1"),
    proposals: z.array(ProposalSchema),
  })
  .refine((doc) => new Set(doc.proposals.map((p) => p.rule.id)).size === doc.proposals.length, { message: "one proposal per rule id" });
export type ProposalsDoc = z.infer<typeof ProposalsDocSchema>;

export const EMPTY_PROPOSALS: ProposalsDoc = { $schema: "corpus/proposals/v0.1", proposals: [] };

/** What the agent may file: a shape, the expression to prefer, an optional scope, and why. */
export const RuleProposalSchema = z.strictObject({
  shape: z.string().regex(/^[a-z]+:[a-z-]+$/, "expected a shape key like `group:item-list`"),
  prefer: z.string().min(1),
  archetype: z.string().min(1).optional(),
  reasoning: z.string().min(1),
});
export type RuleProposal = z.infer<typeof RuleProposalSchema>;
