export * from "./ids.js";
export * from "./content.js";
export * from "./segment.js";
export * from "./overlay.js";
export * from "./manifest.js";
export * from "./surface.js";
export * from "./claims.js";
export * from "./voice.js";
export * from "./registry.js";
export * from "./archetype.js";
export * from "./guide.js";
export * from "./config.js";
export * from "./nav.js";
export * from "./rules.js";
export * from "./proposals.js";
export * from "./theme.js";
export * from "./collection.js";

import { ArchetypeDocSchema } from "./archetype.js";
import { ClaimsRegistrySchema } from "./claims.js";
import { CorpusConfigSchema } from "./config.js";
import { GuideDocSchema } from "./guide.js";
import { NavDocSchema } from "./nav.js";
import { ContentDocSchema } from "./content.js";
import { ManifestDocSchema } from "./manifest.js";
import { OverlayDocSchema } from "./overlay.js";
import { RegistryDocSchema } from "./registry.js";
import { RulesDocSchema } from "./rules.js";
import { ProposalsDocSchema } from "./proposals.js";
import { ThemeDocSchema } from "./theme.js";
import { SegmentDocSchema } from "./segment.js";
import { SurfaceDocSchema } from "./surface.js";
import { VoiceDocSchema } from "./voice.js";
import { CollectionDocSchema, GlobalDocSchema, RoutesDocSchema } from "./collection.js";

// Every versioned $schema id in the spec, mapped to its Zod schema.
export const SCHEMAS_BY_ID = {
  "corpus/content/v0.1": ContentDocSchema,
  "corpus/segment/v0.1": SegmentDocSchema,
  "corpus/overlay/v0.1": OverlayDocSchema,
  "corpus/manifest/v0.1": ManifestDocSchema,
  "corpus/manifest/v0.2": ManifestDocSchema,
  "corpus/surface/v0.2": SurfaceDocSchema,
  "corpus/claims/v0.1": ClaimsRegistrySchema,
  "corpus/voice/v0.1": VoiceDocSchema,
  "corpus/registry/v0.1": RegistryDocSchema,
  "corpus/registry/v0.2": RegistryDocSchema,
  "corpus/registry/v0.3": RegistryDocSchema,
  "corpus/archetype/v0.1": ArchetypeDocSchema,
  "corpus/guide/v0.1": GuideDocSchema,
  "corpus/config/v0.1": CorpusConfigSchema,
  "corpus/nav/v0.1": NavDocSchema,
  "corpus/rules/v0.1": RulesDocSchema,
  "corpus/proposals/v0.1": ProposalsDocSchema,
  "corpus/theme/v0.1": ThemeDocSchema,
  "corpus/collection/v0.1": CollectionDocSchema,
  "corpus/global/v0.1": GlobalDocSchema,
  "corpus/routes/v0.1": RoutesDocSchema,
} as const;
export type SchemaId = keyof typeof SCHEMAS_BY_ID;
export * from "./assets.js";
export * from "./attrs.js";
