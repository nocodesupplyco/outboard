import { z } from "zod";
import { AssetRefSchema, BlockIdSchema, PageIdSchema, SegmentIdSchema } from "./ids.js";
import { OptionNameSchema, OptionValueSchema, RegistryKeySchema } from "./registry.js";
import { ArchetypeIdSchema } from "./archetype.js";

// `locked` is a human decision — optimizers and agents must not touch it.
// v0.2: locked sections may pin option values for their variant (amendment
// §2.1) — pinning is a human presentation decision, so it rides the lock.
// `admit` names expressions a person adds to
// the block's eligible set on their own authority — the one deliberate
// widening in the system. It overrides the shape (and the v0.2 `role`),
// never the physical gate: type, the slots the expression demands, and
// the surface's grid. An admitted key is a recorded decision that
// disagreed with the shape, which is what makes it worth reviewing.
const AdmitSchema = z.array(RegistryKeySchema).min(1).optional();

export const LockedSectionSchema = z.strictObject({
  mode: z.literal("locked"),
  variant: RegistryKeySchema,
  admit: AdmitSchema,
  /** Why this block decides otherwise: the note a lock
   *  overriding a rule carries, required when the project's authority
   *  dial says so. The record reads it; the render never does. */
  note: z.string().min(1).optional(),
  visual: AssetRefSchema.optional(),
  options: z.record(OptionNameSchema, OptionValueSchema).optional(),
});

// A lean: what an auto section takes when it is eligible, below a
// lock and below a rule, above the archetype's taste. Not a decision — the
// record never counts it, a lock releases it, a rule outranks it — but the
// one place a soft preference lives: a person's "this one, unless the
// project says otherwise", or a page-level pass (a decision model)
// arranging the page's auto sections for variety and the site's
// consistency, with the calibrated confidence it had. Written at design
// time, read by the render like any manifest field: never resolved live.
export const PreferSchema = z.strictObject({
  variant: RegistryKeySchema,
  /** Who leaned it: a person's name, or the decision model's. */
  by: z.string().min(1),
  /** The chooser's calibrated probability for this pick, when it had one. */
  confidence: z.number().min(0).max(1).optional(),
  at: z.string().optional(),
});
export type Prefer = z.infer<typeof PreferSchema>;

// `auto` is the optimizer's playground, bounded by `allowed` (or the full
// registry for the block's shape when omitted). Auto sections never pin
// options — they take resolved defaults.
export const AutoSectionSchema = z.strictObject({
  mode: z.literal("auto"),
  allowed: z.array(RegistryKeySchema).min(1).optional(),
  admit: AdmitSchema,
  prefer: PreferSchema.optional(),
  visual: AssetRefSchema.optional(),
});

export const SectionManifestSchema = z.discriminatedUnion("mode", [
  LockedSectionSchema,
  AutoSectionSchema,
]);
export type SectionManifest = z.infer<typeof SectionManifestSchema>;

// v0.1 accepted through the migration window;
// the v0.2 fields are optional so both versions share one shape.
export const ManifestDocSchema = z.strictObject({
  $schema: z.enum(["corpus/manifest/v0.1", "corpus/manifest/v0.2"]),
  page: PageIdSchema,
  segment: SegmentIdSchema,
  // The archetype that seeds auto sections (amendment §1.2). Absent →
  // v0.1 behavior: registry-order picks. Switching re-seeds auto only.
  archetype: ArchetypeIdSchema.optional(),
  // Keyed by block id. Blocks not listed default to `auto` over the full
  // registry for their shape. Keys may reference overlay-inserted blocks.
  sections: z.record(BlockIdSchema, SectionManifestSchema),
  theme: z.string().optional(),
});
export type ManifestDoc = z.infer<typeof ManifestDocSchema>;
