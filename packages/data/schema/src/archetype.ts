import { z } from "zod";
import { PageIntentSchema, PropertyKeySchema } from "./content.js";
import {
  AcceptsSchema,
  OptionNameSchema,
  OptionValueSchema,
  RegistryKeySchema,
  TraitsSchema,
} from "./registry.js";

// Page archetypes: a named compositional posture —
// preference rankings over eligible affordances, character dials, minimal
// rhythm rules, option defaults, and advisory agent guidance. Archetypes
// are pure preference: they re-rank what is already eligible and can never
// widen eligibility, override a lock, or touch content.

export { ArchetypeIdSchema } from "./ids.js";
import { ArchetypeIdSchema } from "./ids.js";

// The archetype's position on the closed trait axes — the same
// axes/values affordances declare as `traits`.
export const CharacterSchema = TraitsSchema;
export type Character = z.infer<typeof CharacterSchema>;

// `match` reuses the registry's shape-predicate language — one
// language for "what fits," no second dialect. Rules match content shape,
// never page concepts.
export const ArchetypePreferenceSchema = z.strictObject({
  match: AcceptsSchema,
  rank: z.array(RegistryKeySchema).min(1),
});
export type ArchetypePreference = z.infer<typeof ArchetypePreferenceSchema>;

export const RhythmSchema = z.strictObject({
  // variant → max run length; a violating pick falls to the next eligible,
  // and the constraint yields when none satisfies it.
  maxConsecutive: z.record(RegistryKeySchema, z.number().int().min(1)).optional(),
  // variants whose successive uses flip a renderer-defined orientation.
  alternate: z.array(RegistryKeySchema).min(1).optional(),
});
export type Rhythm = z.infer<typeof RhythmSchema>;

// Page properties: an archetype is a page type, and a page type
// declares the typed metadata its pages carry — the way a database declares
// columns. `reference` points at pages of another archetype; `tags` is a
// string set whose vocabulary is scoped to this archetype.
export const PROPERTY_TYPES = ["text", "number", "date", "boolean", "reference", "tags"] as const;
export const PropertyTypeSchema = z.enum(PROPERTY_TYPES);
export type PropertyType = z.infer<typeof PropertyTypeSchema>;

export const PropertyDeclarationSchema = z
  .strictObject({
    key: PropertyKeySchema,
    label: z.string().min(1).optional(),
    type: PropertyTypeSchema,
    required: z.boolean().optional(),
    // reference only: the archetype the referenced pages must carry.
    archetype: ArchetypeIdSchema.optional(),
    // reference only: the value is an array of page ids.
    many: z.boolean().optional(),
    // tags only: the declared vocabulary; absent = free-form.
    options: z.array(z.string().min(1)).min(1).optional(),
  })
  .superRefine((decl, ctx) => {
    if (decl.type === "reference" && decl.archetype === undefined) {
      ctx.addIssue({ code: "custom", message: "a reference property must name the archetype it points at" });
    }
    if (decl.type !== "reference" && (decl.archetype !== undefined || decl.many !== undefined)) {
      ctx.addIssue({ code: "custom", message: "`archetype` and `many` apply to reference properties only" });
    }
    if (decl.type !== "tags" && decl.options !== undefined) {
      ctx.addIssue({ code: "custom", message: "`options` applies to tags properties only" });
    }
  });
export type PropertyDeclaration = z.infer<typeof PropertyDeclarationSchema>;

export const ArchetypeDocSchema = z.strictObject({
  $schema: z.literal("corpus/archetype/v0.1"),
  id: ArchetypeIdSchema,
  label: z.string().min(1),
  // Advisory pairing with content intent — UIs order suggestions by it;
  // it is NOT an eligibility gate.
  prefersIntent: z.array(PageIntentSchema).min(1).optional(),
  character: CharacterSchema.optional(),
  preferences: z.array(ArchetypePreferenceSchema).optional(),
  rhythm: RhythmSchema.optional(),
  // affordance → { optionName: value }; sits between a manifest pin and
  // the registry default in the resolution order.
  optionDefaults: z
    .record(RegistryKeySchema, z.record(OptionNameSchema, OptionValueSchema))
    .optional(),
  // Advisory strings for the authoring agent. Rendering MUST ignore this;
  // agents may only PROPOSE edits through the attributed-edit gate.
  guidance: z.array(z.string().min(1)).optional(),
  // The typed metadata pages of this type carry, keyed uniquely.
  properties: z
    .array(PropertyDeclarationSchema)
    .refine((list) => new Set(list.map((p) => p.key)).size === list.length, {
      message: "property keys must be unique within an archetype",
    })
    .optional(),
  // Pages of this type are referenced, never published as pages.
  // Absent = true.
  publish: z.boolean().optional(),
});
export type ArchetypeDoc = z.infer<typeof ArchetypeDocSchema>;
