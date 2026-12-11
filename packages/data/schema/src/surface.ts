import { z } from "zod";
import { SurfaceIdSchema, VoiceIdSchema } from "./ids.js";

export const BreakpointSchema = z.strictObject({
  maxColumns: z.number().int().min(1),
});
export type Breakpoint = z.infer<typeof BreakpointSchema>;

// Grid *capacity* — how many columns exist and how they collapse across
// breakpoints. Collapse rules, not layouts.
export const SurfaceGridSchema = z.strictObject({
  columns: z.number().int().min(1),
  breakpoints: z.record(z.string(), BreakpointSchema).optional(),
});
export type SurfaceGrid = z.infer<typeof SurfaceGridSchema>;

// Known constraint keys are typed; surfaces may declare additional
// surface-specific constraints (e.g. length ceilings, cadence).
export const SurfaceConstraintsSchema = z
  .object({
    form: z.string().optional(), // e.g. "long-form", "short-form"
    evergreen: z.boolean().optional(),
    seoCanonical: z.boolean().optional(),
    strategy: z.string().optional(), // e.g. "conversation-sparking"
  })
  .catchall(z.unknown());
export type SurfaceConstraints = z.infer<typeof SurfaceConstraintsSchema>;

export const SurfaceDocSchema = z.strictObject({
  $schema: z.literal("corpus/surface/v0.2"),
  id: SurfaceIdSchema,
  kind: z.string(), // e.g. "website", "email", "social"
  constraints: SurfaceConstraintsSchema.optional(),
  grid: SurfaceGridSchema,
  voiceDefault: VoiceIdSchema.optional(),
  adapter: z.string().optional(), // implementation binding, e.g. "renderer.web"
});
export type SurfaceDoc = z.infer<typeof SurfaceDocSchema>;
