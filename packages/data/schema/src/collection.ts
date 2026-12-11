import { z } from "zod";

/**
 * Collections, globals, and the routes manifest — the content model
 * Outboard Data holds beside pages, claims, and
 * assets. Outboard stores content, never page composition: these say what a
 * corpus holds and, optionally, which of it a URL shows. None of them names
 * a component, a layout, or an order on the page.
 */

/** One identifier segment, and a dotted run of them (`blog.one-source`). */
const SEG = "[a-z0-9]+(?:-[a-z0-9]+)*";
export const COLLECTION_NAME = new RegExp(`^${SEG}$`);
export const ENTRY_SLUG = new RegExp(`^${SEG}(?:\\.${SEG})*$`);
export const GLOBAL_NAME = new RegExp(`^${SEG}$`);

/** The built-in collection every `pages/<slug>/content.json` belongs to. */
export const PAGES_COLLECTION = "pages";
/** The prefix a global's entry id carries: `globals/footer`. */
export const GLOBALS_PREFIX = "globals";
/** Names a collection directory may not take: they are already ids' prefixes. */
export const RESERVED_COLLECTIONS = [PAGES_COLLECTION, GLOBALS_PREFIX] as const;

/** An entry id: `<collection>/<slug>` — `pages/pricing`, `posts/hello`, `globals/footer`. */
export const ENTRY_ID = new RegExp(`^${SEG}/${SEG}(?:\\.${SEG})*$`);
export const EntryIdSchema = z.string().regex(ENTRY_ID, "expected an entry id like `pages/pricing` or `posts/hello-world`");

/**
 * A collection's optional field declarations. Schema is optional (spec:
 * "a site can start schema-less and add types once patterns emerge"), so
 * this stays small: a type per field, whether it is required, and a label
 * for UIs. `claim`, `asset`, and `entry` are references the validator
 * resolves; the rest are JSON's own kinds.
 */
export const FIELD_TYPES = ["string", "number", "boolean", "date", "list", "object", "claim", "asset", "entry"] as const;
export const FieldTypeSchema = z.enum(FIELD_TYPES);
export type FieldType = z.infer<typeof FieldTypeSchema>;

/** What a `list` holds: any field type but another list or an object. */
export const LIST_ITEM_TYPES = ["string", "number", "boolean", "date", "claim", "asset", "entry"] as const;

export const FieldSpecSchema = z
  .strictObject({
    type: FieldTypeSchema,
    required: z.boolean().optional(),
    label: z.string().optional(),
    description: z.string().optional(),
    /** A `list`'s items: `string` when left out. `{ "type": "list", "of": "entry" }` is a multi-reference. */
    of: z.enum(LIST_ITEM_TYPES).optional(),
    /** The values a `string` (or a `list` of strings) may take: a choice, or tags from a fixed set. */
    options: z.array(z.string().min(1)).min(1).optional(),
    /** The collection an `entry` (or a `list` of entries) names its entries from: `authors`. */
    collection: z.string().regex(COLLECTION_NAME, "expected a collection name like `authors`").optional(),
  })
  .superRefine((spec, ctx) => {
    const item = spec.type === "list" ? (spec.of ?? "string") : spec.type;
    if (spec.of !== undefined && spec.type !== "list") ctx.addIssue({ code: "custom", path: ["of"], message: "`of` says what a `list` holds; this field is not a list" });
    if (spec.options !== undefined && item !== "string") ctx.addIssue({ code: "custom", path: ["options"], message: "`options` are for text: a `string`, or a `list` of strings" });
    if (spec.collection !== undefined && item !== "entry") ctx.addIssue({ code: "custom", path: ["collection"], message: "`collection` is for an `entry`, or a `list` of entries" });
  });
export type FieldSpec = z.infer<typeof FieldSpecSchema>;

/** `collections/<name>/collection.json` — optional; a collection works without one. */
export const CollectionDocSchema = z.strictObject({
  $schema: z.literal("corpus/collection/v0.1"),
  label: z.string().min(1),
  description: z.string().optional(),
  fields: z.record(z.string().min(1), FieldSpecSchema).optional(),
});
export type CollectionDoc = z.infer<typeof CollectionDocSchema>;

/** `globals/<name>.json` — site-wide content (footer copy, labels, brand
 *  notes), free-form beside its `$schema`. */
export const GlobalDocSchema = z.looseObject({
  $schema: z.literal("corpus/global/v0.1"),
});
export type GlobalDoc = z.infer<typeof GlobalDocSchema>;

/** One URL and the entries it shows — references only, never layout or order. */
export const RouteSchema = z.strictObject({
  path: z.string().regex(/^\/[^\s?#]*$/, "expected a site path like `/pricing`"),
  entries: z.array(EntryIdSchema),
});
export type Route = z.infer<typeof RouteSchema>;

/** `routes.json` — optional: what a URL shows, for the canvas, search, and browse. */
export const RoutesDocSchema = z.strictObject({
  $schema: z.literal("corpus/routes/v0.1"),
  routes: z.array(RouteSchema),
});
export type RoutesDoc = z.infer<typeof RoutesDocSchema>;
