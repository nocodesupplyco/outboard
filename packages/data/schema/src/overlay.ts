import { z } from "zod";
import { BlockSchema, InlineRunSchema } from "./content.js";
import { BlockIdSchema, PageIdSchema, SegmentIdSchema } from "./ids.js";

// A patch target: a block id, optionally followed by a field path into that
// block — e.g. "b.hero" or "b.hero.title". Field-path resolution semantics
// live in the engine; the schema only guarantees the shape.
export const OverlayTargetSchema = z
  .string()
  .regex(
    /^b\.[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*)*$/,
    "expected a block id, optionally with a field path, like `b.hero.title`",
  );

// Scalars, inline runs, or an object. Block-shaped objects (anything with a
// `type` key) must additionally parse as a valid Block — see superRefine.
const ReplaceValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(InlineRunSchema),
  z.record(z.string(), z.unknown()),
]);

export const ReplacePatchSchema = z
  .strictObject({
    op: z.literal("replace"),
    block: OverlayTargetSchema,
    // Sub-selection inside the block, e.g. "items[plan=team]".
    select: z.string().optional(),
    value: ReplaceValueSchema,
  })
  .superRefine((patch, ctx) => {
    const v = patch.value;
    if (v !== null && typeof v === "object" && !Array.isArray(v) && "type" in v) {
      const parsed = BlockSchema.safeParse(v);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            code: "custom",
            message: `replacement block invalid: ${issue.message}`,
            path: ["value", ...issue.path],
          });
        }
      }
    }
  });

export const InsertBeforePatchSchema = z.strictObject({
  op: z.literal("insert-before"),
  block: BlockIdSchema,
  value: BlockSchema,
});

export const InsertAfterPatchSchema = z.strictObject({
  op: z.literal("insert-after"),
  block: BlockIdSchema,
  value: BlockSchema,
});

export const HidePatchSchema = z.strictObject({
  op: z.literal("hide"),
  block: BlockIdSchema,
});

// Reorders the children of a container block (section blocks / group items):
// `order` lists the child block ids in their new order.
export const ReorderPatchSchema = z.strictObject({
  op: z.literal("reorder"),
  block: BlockIdSchema,
  order: z.array(BlockIdSchema).min(1),
});

export const OverlayPatchSchema = z.union([
  ReplacePatchSchema,
  InsertBeforePatchSchema,
  InsertAfterPatchSchema,
  HidePatchSchema,
  ReorderPatchSchema,
]);
export type OverlayPatch = z.infer<typeof OverlayPatchSchema>;

export const OverlayDocSchema = z.strictObject({
  $schema: z.literal("corpus/overlay/v0.1"),
  page: PageIdSchema,
  segment: SegmentIdSchema,
  patches: z.array(OverlayPatchSchema),
});
export type OverlayDoc = z.infer<typeof OverlayDocSchema>;
