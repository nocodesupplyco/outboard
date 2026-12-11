import { z } from "zod";

// Guide documents (guides amendment): prose knowledge — audiences,
// industries, competitors, tone, positioning — first-class in the corpus.
// Guides are NEVER rendered to end-user surfaces by the engine; they are
// context for authoring agents, source for a site's search or help box, and
// browsable knowledge in dashboards.

// Segment grammar matches every other Outboard id class (ids.ts SEG): no
// leading, trailing, or doubled hyphens.
export const GuideIdSchema = z
  .string()
  .regex(
    /^guide\.[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "expected a guide id like `guide.audience-freelancers`",
  );

// Open slug, not a closed enum (shape-not-concept applies to knowledge
// taxonomy too). Blessed starters: audience, industry, competitor, tone,
// positioning — but new kinds need no spec change.
export const GuideKindSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, "expected a kind slug like `audience`");

export const GuideDocSchema = z.strictObject({
  $schema: z.literal("corpus/guide/v0.1"),
  id: GuideIdSchema,
  kind: GuideKindSchema,
  title: z.string().min(1),
  /** One-liner for dashboards, search results, and agent context
   *  headers — the body is fetched only when needed. */
  summary: z.string().min(1),
  /** Markdown prose. Guides are knowledge, not block content. */
  body: z.string().min(1),
  /** Optional corpus ids (segments, pages, other guides) tying knowledge
   *  to structure. Unknown ids warn — knowledge may lead structure. */
  relates: z.array(z.string().min(1)).optional(),
  /** Advisory to authoring agents: rendering MUST
   *  ignore it; agents treat it as instruction to PROPOSE. */
  guidance: z.string().optional(),
});
export type GuideDoc = z.infer<typeof GuideDocSchema>;
