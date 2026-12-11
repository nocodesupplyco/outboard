import { z } from "zod";
import { SurfaceIdSchema } from "./ids.js";

export const TRAFFIC_TIERS = ["low", "medium", "high"] as const;
export const TrafficTierSchema = z.enum(TRAFFIC_TIERS);
export type TrafficTier = z.infer<typeof TrafficTierSchema>;

// Site/org-level config. Traffic tier bounds what statistical conclusions
// the system may draw; concrete thresholds are a
// v0.3 open question.
// The promotion dial: how many consistent per-block
// decisions on one shape it takes before a rule is suggested. It governs
// what the inbox files, never what the engine resolves. Quiet by default.
export const DEFAULT_PROMOTION_EVIDENCE = 3;
// The second dial (§4.3, recommended): what deviating from a rule
// costs. "free" — a lock overriding a rule is recorded and nothing more;
// "noted" — it must carry a note saying why, or Pre-publish QA says so.
export const AUTHORITY = ["free", "noted"] as const;
export const AuthoritySchema = z.enum(AUTHORITY);
export type Authority = z.infer<typeof AuthoritySchema>;

export const PromotionSchema = z.strictObject({
  evidence: z.number().int().min(1),
  authority: AuthoritySchema.optional(),
});
export type Promotion = z.infer<typeof PromotionSchema>;

export const CorpusConfigSchema = z.strictObject({
  $schema: z.literal("corpus/config/v0.1"),
  name: z.string(),
  trafficTier: TrafficTierSchema,
  // Render destinations belong to the registry layer: a corpus
  // without one names none, and the key may be left out. With the layer,
  // `config/surfaces-required` asks for at least one.
  surfaces: z.array(SurfaceIdSchema).default([]),
  sourceLocale: z.string(), // BCP 47 tag; `pages/` holds this locale
  promotion: PromotionSchema.optional(),
});
// The navigation and the chrome's action were fields here once;
// they are records of their own now (`nav/<name>.json`), because a site
// has more than one — see `nav.ts`.
export type CorpusConfig = z.infer<typeof CorpusConfigSchema>;
