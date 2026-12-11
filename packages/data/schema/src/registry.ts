import { z } from "zod";
import { BlockTypeSchema } from "./content.js";

export const RegistryKeySchema = z
  .string()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "expected an affordance key like `group.cards`",
  );

// Direct-child requirements: the names are block
// TYPES, closed for the same reason as itemHas — an unknown entry would
// vacuously match everything.
export const HAS_CHILD_TYPES = ["media", "action", "text"] as const;
export const HasChildTypeSchema = z.enum(HAS_CHILD_TYPES);
export type HasChildType = z.infer<typeof HasChildTypeSchema>;

// What content shapes an affordance can render.
/** The six shapes — computed from a block's structure and
 *  position by the engine's signature, never declared. */
export const SHAPES = ["opener", "item-list", "media-run", "stat-board", "matrix", "prose-section"] as const;
export const ShapeSchema = z.enum(SHAPES);
export type Shape = z.infer<typeof ShapeSchema>;

/** A predicate over one signature fact: the value it must equal,
 *  or the range a number must fall in. Fact names are the engine's
 *  (`SIGNATURE_FACTS`); the validator refuses one it does not know. */
export const FactPredicateSchema = z.union([
  z.boolean(),
  z.number(),
  z.string(),
  z.strictObject({ min: z.number().optional(), max: z.number().optional() }),
]);
export type FactPredicate = z.infer<typeof FactPredicateSchema>;

export const AcceptsSchema = z.strictObject({
  type: BlockTypeSchema,
  /** v0.2: a declared hint, deprecated — read until a corpus
   *  diffs clean without it. */
  role: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
  /** The shape(s) the block must be, by its signature. */
  shape: z.union([ShapeSchema, z.array(ShapeSchema).min(1)]).optional(),
  /** Facts of the signature the block must satisfy. */
  facts: z.record(z.string(), FactPredicateSchema).optional(),
  items: z
    .strictObject({
      min: z.number().int().min(0).optional(),
      max: z.number().int().min(1).optional(),
    })
    .optional(),
  // Closed set: an unknown requirement would vacuously match everything
  // (the shape predicate has no meaning for it), silently hijacking
  // eligibility and archetype preference rules alike.
  itemHas: z.array(z.enum(["title", "attrs"])).min(1).optional(),
  // v0.4 (amendment §1.1): the block must have ≥1 DIRECT child of each
  // listed type — how a composition demands the content its slots place.
  has: z.array(HasChildTypeSchema).min(1).optional(),
});
export type Accepts = z.infer<typeof AcceptsSchema>;

// What grid space it needs, in columns of the surface grid.
export const FootprintSchema = z
  .strictObject({
    minColumns: z.number().int().min(1),
    idealColumns: z.number().int().min(1).optional(),
    maxColumns: z.number().int().min(1),
  })
  .refine(
    (f) =>
      f.minColumns <= f.maxColumns &&
      (f.idealColumns === undefined ||
        (f.idealColumns >= f.minColumns && f.idealColumns <= f.maxColumns)),
    { message: "footprint must satisfy minColumns ≤ idealColumns ≤ maxColumns" },
  );
export type Footprint = z.infer<typeof FootprintSchema>;

// --- character axes -----------------------------------
// Closed three-point scales shared by affordance `traits` and archetype
// `character`. Scale order is normative — proximity scoring maps each axis
// to positions 0·1·2 in this order.
export const TRAIT_AXES = {
  density: ["airy", "balanced", "compact"],
  visualWeight: ["text-led", "balanced", "media-led"],
  actionEmphasis: ["ambient", "balanced", "focused"],
} as const;
export type TraitAxis = keyof typeof TRAIT_AXES;

export const TraitsSchema = z.strictObject({
  density: z.enum(TRAIT_AXES.density).optional(),
  visualWeight: z.enum(TRAIT_AXES.visualWeight).optional(),
  actionEmphasis: z.enum(TRAIT_AXES.actionEmphasis).optional(),
});
export type Traits = z.infer<typeof TraitsSchema>;

// --- affordance options ---------------------------------
// Closed-enum knobs: scalar values only, every option declares a default
// drawn from its own values. Options never affect eligibility.
export const OptionValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type OptionValue = z.infer<typeof OptionValueSchema>;

export const OptionNameSchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]*$/, "expected an option name like `cardStyle`");

export const OptionSpecSchema = z
  .strictObject({
    values: z.array(OptionValueSchema).min(2),
    default: OptionValueSchema,
  })
  .refine((spec) => spec.values.some((v) => v === spec.default), {
    message: "option default must be one of its declared values",
  });
export type OptionSpec = z.infer<typeof OptionSpecSchema>;

// --- composition expressions ----------------------------
// The closed layout algebra: rows over a 12-column grid, interpreted by one
// generic renderer per shell. Shape-only here — cross-field rules (spans sum
// to 12, slot uniqueness, accepts-type pairing) are validator rules,
// mirroring how footprint keeps only its internal ordering as a refine.
export const COMPOSE_SLOTS = ["heading", "content", "media", "actions", "rest"] as const;
export const ComposeSlotSchema = z.enum(COMPOSE_SLOTS);
export type ComposeSlot = z.infer<typeof ComposeSlotSchema>;

export const ComposeAlignSchema = z.enum(["start", "center", "end"]);
export type ComposeAlign = z.infer<typeof ComposeAlignSchema>;

export const ComposeColSchema = z.strictObject({
  // 2..12: a 1-span column on a 12-column grid is unreadable.
  span: z.number().int().min(2).max(12),
  slot: ComposeSlotSchema,
});
export type ComposeCol = z.infer<typeof ComposeColSchema>;

export const ComposeColsRowSchema = z.strictObject({
  cols: z.array(ComposeColSchema).min(1).max(4),
  justify: ComposeAlignSchema.optional(),
  align: ComposeAlignSchema.optional(),
});
export type ComposeColsRow = z.infer<typeof ComposeColsRowSchema>;

// Each legal repeat span divides 12; the floor of 3 encodes the min-width
// rule in the grammar (amendment decision #6).
export const REPEAT_SPANS = [3, 4, 6, 12] as const;
export const ComposeRepeatRowSchema = z.strictObject({
  repeat: z.strictObject({
    span: z.union([z.literal(3), z.literal(4), z.literal(6), z.literal(12)]),
  }),
});
export type ComposeRepeatRow = z.infer<typeof ComposeRepeatRowSchema>;

// A row is EITHER cols or repeat, never both — both branches are strict
// objects, so a row carrying both keys fails each branch.
export const ComposeRowSchema = z.union([ComposeColsRowSchema, ComposeRepeatRowSchema]);
export type ComposeRow = z.infer<typeof ComposeRowSchema>;

export const ComposeSchema = z.strictObject({
  rows: z.array(ComposeRowSchema).min(1).max(4),
});
export type Compose = z.infer<typeof ComposeSchema>;

// --- embed props -----------------------------------------------------
// What an embed block may carry as `props`: a closed, typed spec per key,
// declared by the affordance the embed names — so the corpus says what it
// wants (a placeholder, a scope) and the shell's component is the only
// code. Scalars only, like options; a default fills a key the block omits.
export const PropSpecSchema = z
  .strictObject({
    type: z.enum(["string", "number", "boolean"]),
    required: z.boolean().optional(),
    default: OptionValueSchema.optional(),
    /** A closed value set, when the prop is an enum. */
    values: z.array(OptionValueSchema).min(1).optional(),
    /** One line for the editor and for Claude. */
    description: z.string().optional(),
  })
  .refine((spec) => spec.default === undefined || typeof spec.default === spec.type, { message: "prop default must match its type" })
  .refine((spec) => spec.default === undefined || spec.values === undefined || spec.values.some((v) => v === spec.default), { message: "prop default must be one of its values" });
export type PropSpec = z.infer<typeof PropSpecSchema>;

export const AffordanceSchema = z.strictObject({
  accepts: AcceptsSchema,
  footprint: FootprintSchema,
  // An embed affordance declares the props its block may carry —
  // validated per block (`content/embed-props`), defaults resolved on the
  // render node — and the composition slot its embed claims (default
  // `rest`), so an interactive box lands with the prose and a visual
  // embed beside the media.
  props: z.record(OptionNameSchema, PropSpecSchema).optional(),
  slot: ComposeSlotSchema.optional(),
  // v0.2 additions — both optional; a v0.1 registry entry is a valid v0.2
  // entry with no traits and no options.
  traits: TraitsSchema.optional(),
  options: z.record(OptionNameSchema, OptionSpecSchema).optional(),
  // v0.4 (amendment §1): a composition affordance carries its layout
  // expression; named-component affordances declare none.
  compose: ComposeSchema.optional(),
});
export type Affordance = z.infer<typeof AffordanceSchema>;

// Earlier versions accepted through the migration window (spec v0.3
// amendment §3, v0.4 amendment §6); the newer fields are optional so all
// versions share one shape.
export const RegistryDocSchema = z.strictObject({
  $schema: z.enum(["corpus/registry/v0.1", "corpus/registry/v0.2", "corpus/registry/v0.3"]),
  affordances: z.record(RegistryKeySchema, AffordanceSchema),
});
export type RegistryDoc = z.infer<typeof RegistryDocSchema>;
