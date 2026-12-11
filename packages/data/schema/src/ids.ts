import { z } from "zod";

// One lowercase identifier segment: `pricing`, `logo-strip`, `f100-70`.
const SEG = "[a-z0-9]+(?:-[a-z0-9]+)*";

const prefixed = (prefix: string) =>
  new RegExp(`^${prefix}\\.${SEG}(?:\\.${SEG})*$`);

export const PageIdSchema = z
  .string()
  .regex(prefixed("page"), "expected a page id like `page.pricing`");

export const BlockIdSchema = z
  .string()
  .regex(prefixed("b"), "expected a block id like `b.hero`");

export const SegmentIdSchema = z
  .string()
  .regex(prefixed("seg"), "expected a segment id like `seg.enterprise`");

export const ClaimIdSchema = z
  .string()
  .regex(prefixed("claim"), "expected a claim id like `claim.f100-70`");

export const VoiceIdSchema = z
  .string()
  .regex(prefixed("voice"), "expected a voice id like `voice.web.baseline`");

export const NavIdSchema = z
  .string()
  .regex(prefixed("nav"), "expected a nav id like `nav.main`");

export const SurfaceIdSchema = z
  .string()
  .regex(prefixed("surface"), "expected a surface id like `surface.web`");

export const ArchetypeIdSchema = z
  .string()
  .regex(prefixed("archetype"), "expected an archetype id like `archetype.convert`");

export const AssetRefSchema = z
  .string()
  .regex(prefixed("asset"), "expected an asset ref like `asset.brand.grid-motif`");

// Date as it appears in corpus files: calendar day, no time component.
export const DateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected a date like `2026-06-12`");
