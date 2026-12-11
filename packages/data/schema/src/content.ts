import { z } from "zod";
import { ArchetypeIdSchema, AssetRefSchema, BlockIdSchema, ClaimIdSchema, PageIdSchema } from "./ids.js";

// ---------------------------------------------------------------------------
// Inline runs
// ---------------------------------------------------------------------------

export const INLINE_MARKS = ["em", "strong", "link"] as const;
export const InlineMarkSchema = z.enum(INLINE_MARKS);
export type InlineMark = z.infer<typeof InlineMarkSchema>;

export const InlineRunSchema = z.strictObject({
  t: z.string(),
  marks: z.array(InlineMarkSchema).optional(),
  // Binds this span of prose to a claims-registry entry.
  claimRef: ClaimIdSchema.optional(),
  // Link destination for runs carrying the `link` mark — a page/route/intent
  // reference (same convention as `action.target`), never a raw URL.
  target: z.string().optional(),
});
export type InlineRun = z.infer<typeof InlineRunSchema>;

// ---------------------------------------------------------------------------
// Blocks — ten types, deliberately small
// ---------------------------------------------------------------------------

export const BLOCK_TYPES = [
  "section",
  "text",
  "list",
  "media",
  "group",
  "item",
  "quote",
  "action",
  "embed",
  "code",
] as const;
export const BlockTypeSchema = z.enum(BLOCK_TYPES);
export type BlockType = z.infer<typeof BlockTypeSchema>;

export const GROUP_ROLES = [
  "features",
  "plans",
  "faq",
  "logos",
  "steps",
  "testimonials",
  "stats",
] as const;
export const GroupRoleSchema = z.enum(GROUP_ROLES);
export type GroupRole = z.infer<typeof GroupRoleSchema>;

export const MEDIA_INTENTS = [
  "illustration",
  "product-shot",
  "diagram",
  "ambient",
] as const;
export const MediaIntentSchema = z.enum(MEDIA_INTENTS);
export type MediaIntent = z.infer<typeof MediaIntentSchema>;

export const ACTION_INTENTS = [
  "primary-convert",
  "secondary",
  "learn",
  "contact",
] as const;
export const ActionIntentSchema = z.enum(ACTION_INTENTS);
export type ActionIntent = z.infer<typeof ActionIntentSchema>;

/** An attribute that cites a claim: the value shown is the
 *  claim's, kept once in the registry. `price: { claimRef: "claim.price-team" }`. */
export const ClaimValueRefSchema = z.strictObject({ claimRef: ClaimIdSchema });
export type ClaimValueRef = z.infer<typeof ClaimValueRefSchema>;

export const AttrValueSchema = z.union([z.string(), z.number(), z.boolean(), ClaimValueRefSchema]);
export type AttrValue = z.infer<typeof AttrValueSchema>;
export type AttrLiteral = Exclude<AttrValue, ClaimValueRef>;

export function isClaimRef(value: AttrValue | undefined): value is ClaimValueRef {
  return typeof value === "object" && value !== null && "claimRef" in value;
}

/** An attribute as text: a literal as written, a claim reference as
 *  `@claim.x` — the editor's spelling of it, and the one every
 *  comparison of attributes uses. */
export function attrText(value: AttrValue): string {
  return isClaimRef(value) ? `@${value.claimRef}` : String(value);
}

// --- non-recursive block types (types inferred from schemas) ---------------

export const TextBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("text"),
  role: z.string().optional(),
  content: z.array(InlineRunSchema),
});
export type TextBlock = z.infer<typeof TextBlockSchema>;

// A list entry is a run of prose, optionally carrying a nested list.
// The bare `InlineRun[]` form is the canonical shape of an entry with no
// children; the object form exists only to hold `items` (and `ordered` when
// the nested list's ordering differs from its parent's).
export interface ListItem {
  content: InlineRun[];
  /** Ordering of the nested list; defaults to the enclosing list's. */
  ordered?: boolean;
  items?: ListEntry[];
}
export type ListEntry = InlineRun[] | ListItem;

export const ListItemSchema: z.ZodType<ListItem> = z.lazy(() =>
  z.strictObject({
    content: z.array(InlineRunSchema),
    ordered: z.boolean().optional(),
    items: z.array(ListEntrySchema).min(1).optional(),
  }),
);
export const ListEntrySchema: z.ZodType<ListEntry> = z.lazy(() =>
  z.union([z.array(InlineRunSchema), ListItemSchema]),
);

/** The entry's own prose, whichever form it takes. */
export function listEntryRuns(entry: ListEntry): InlineRun[] {
  return Array.isArray(entry) ? entry : entry.content;
}

/** The entry's nested entries (empty for the bare form). */
export function listEntryChildren(entry: ListEntry): ListEntry[] {
  return Array.isArray(entry) ? [] : (entry.items ?? []);
}

/** Whether the entry's nested list is ordered, inheriting the parent's. */
export function listEntryOrdered(entry: ListEntry, parentOrdered: boolean): boolean {
  return Array.isArray(entry) || entry.ordered === undefined ? parentOrdered : entry.ordered;
}

/** Every entry's runs in document order, nesting flattened — for consumers
 *  that read prose and do not care about depth (search, voice, ingest). */
export function flattenList(items: ListEntry[]): InlineRun[][] {
  const out: InlineRun[][] = [];
  const visit = (entries: ListEntry[]): void => {
    for (const entry of entries) {
      out.push(listEntryRuns(entry));
      visit(listEntryChildren(entry));
    }
  };
  visit(items);
  return out;
}

export const ListBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("list"),
  role: z.string().optional(),
  ordered: z.boolean(),
  items: z.array(ListEntrySchema),
});
export type ListBlock = z.infer<typeof ListBlockSchema>;

export const MediaBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("media"),
  role: z.string().optional(),
  intent: MediaIntentSchema,
  // Omitted assetRef lets the manifest/optimizer choose any asset matching
  // the intent — visuals are presentation unless they carry information.
  assetRef: AssetRefSchema.optional(),
  alt: z.string(),
});
export type MediaBlock = z.infer<typeof MediaBlockSchema>;

export const QuoteAttributionSchema = z.strictObject({
  name: z.string(),
  role: z.string().optional(),
  org: z.string().optional(),
});
export type QuoteAttribution = z.infer<typeof QuoteAttributionSchema>;

export const QuoteBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("quote"),
  role: z.string().optional(),
  content: z.array(InlineRunSchema),
  attribution: QuoteAttributionSchema,
  claimRef: ClaimIdSchema.optional(),
});
export type QuoteBlock = z.infer<typeof QuoteBlockSchema>;

export const ActionBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("action"),
  role: z.string().optional(),
  intent: ActionIntentSchema,
  label: z.string(),
  // A page/route/intent reference, not a URL — resolved per surface.
  target: z.string(),
});
export type ActionBlock = z.infer<typeof ActionBlockSchema>;

export const EmbedBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("embed"),
  role: z.string().optional(),
  component: z.string(), // affordance-registry key
  props: z.record(z.string(), z.unknown()).optional(),
});
export type EmbedBlock = z.infer<typeof EmbedBlockSchema>;

// A code block: literal text the reader copies — a command, a
// config file, a snippet — with the language it is in. Content, never
// presentation: how it is shown (highlighting, a copy button, line
// numbers) is the site's. Prose it is not: the lint and the voice rules
// leave it alone, and the search indexes it as written.
export const CodeBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("code"),
  role: z.string().optional(),
  /** A language tag as a fence names it: "sh", "json", "ts". */
  lang: z.string().regex(/^[a-z0-9+#.-]*$/i).optional(),
  text: z.string(),
});
export type CodeBlock = z.infer<typeof CodeBlockSchema>;

// Page properties: typed values declared by the page's archetype
// (archetype.ts `properties`). A reference is a page id; `many` references
// and tags are string arrays. Meaning and validity live with the
// declaration; the content doc only holds values.
export const PropertyValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export type PropertyValue = z.infer<typeof PropertyValueSchema>;

export const PropertyKeySchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]*$/, "expected a property key like `readTime`");

// --- bound lists ------------------------------------
// A group whose items come from other pages: either a hand-picked set or a
// query over one archetype. `fields` names what each item surfaces from
// its page — `title`, `description`, `link`, or any property the archetype
// declares — in authored order. Items are MATERIALIZED and committed, so
// the engine stays pure and the diff shows what a source change did.
export const BINDING_FIXED_FIELDS = ["title", "description", "link"] as const;
export const BindingSchema = z
  .strictObject({
    source: z.literal("pages"),
    archetype: ArchetypeIdSchema,
    /** Curated: these pages, in this order. */
    pick: z.array(PageIdSchema).min(1).optional(),
    /** Query: property equality filters. */
    where: z.record(PropertyKeySchema, PropertyValueSchema).optional(),
    /** Query: a property key (or `title`), `-` prefixed for descending. */
    order: z
      .string()
      .regex(/^-?[a-z][a-zA-Z0-9]*$/, "expected an order like `-date`")
      .optional(),
    limit: z.number().int().min(1).optional(),
    fields: z.array(PropertyKeySchema).min(1).optional(),
  })
  .refine((b) => !(b.pick !== undefined && (b.where !== undefined || b.order !== undefined)), {
    message: "a picked binding lists its pages in order; `where` and `order` apply to queries",
  });
export type Binding = z.infer<typeof BindingSchema>;

// --- recursive block types (hand-written interfaces break the cycle) -------

export interface SectionBlock {
  id: string;
  type: "section";
  role?: string;
  title?: string;
  subtitle?: string;
  blocks: Block[];
}

export interface GroupBlock {
  id: string;
  type: "group";
  role?: GroupRole;
  /** Present on a bound list: where the items come from. */
  binding?: Binding;
  items: ItemBlock[];
}

export interface ItemBlock {
  id: string;
  type: "item";
  title?: string;
  attrs?: Record<string, AttrValue>;
  blocks: Block[];
}

export type Block =
  | SectionBlock
  | TextBlock
  | ListBlock
  | MediaBlock
  | GroupBlock
  | ItemBlock
  | QuoteBlock
  | ActionBlock
  | EmbedBlock
  | CodeBlock;

export const SectionBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("section"),
  role: z.string().optional(), // e.g. "hero", "proof", "aside", "closing"
  title: z.string().optional(),
  subtitle: z.string().optional(),
  blocks: z.array(z.lazy((): z.ZodType<Block> => BlockSchema)),
});

export const ItemBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("item"),
  title: z.string().optional(),
  attrs: z.record(z.string(), AttrValueSchema).optional(),
  blocks: z.array(z.lazy((): z.ZodType<Block> => BlockSchema)),
});

export const GroupBlockSchema = z.strictObject({
  id: BlockIdSchema,
  type: z.literal("group"),
  role: GroupRoleSchema.optional(),
  binding: BindingSchema.optional(),
  items: z.array(z.lazy((): z.ZodType<ItemBlock> => ItemBlockSchema)),
});

export const BlockSchema: z.ZodType<Block> = z.discriminatedUnion("type", [
  SectionBlockSchema,
  TextBlockSchema,
  ListBlockSchema,
  MediaBlockSchema,
  GroupBlockSchema,
  ItemBlockSchema,
  QuoteBlockSchema,
  ActionBlockSchema,
  EmbedBlockSchema,
  CodeBlockSchema,
]);

// ---------------------------------------------------------------------------
// Content document
// ---------------------------------------------------------------------------

export const PAGE_INTENTS = [
  "conversion",
  "education",
  "proof",
  "navigation",
] as const;
export const PageIntentSchema = z.enum(PAGE_INTENTS);
export type PageIntent = z.infer<typeof PageIntentSchema>;

export const PageMetaSchema = z.strictObject({
  title: z.string(),
  description: z.string().optional(),
  intent: PageIntentSchema,
  canonicalUrl: z.string(),
  // The title search results and link previews show, when it differs from
  // the page's own; absent, they show `title`.
  seoTitle: z.string().optional(),
  // The picture a link preview shows (og:image), when the page has its own
  // rather than the site's.
  image: AssetRefSchema.optional(),
  properties: z.record(PropertyKeySchema, PropertyValueSchema).optional(),
});
export type PageMeta = z.infer<typeof PageMetaSchema>;

export const ContentDocSchema = z.strictObject({
  $schema: z.literal("corpus/content/v0.1"),
  id: PageIdSchema,
  meta: PageMetaSchema,
  blocks: z.array(BlockSchema),
});
export type ContentDoc = z.infer<typeof ContentDocSchema>;
