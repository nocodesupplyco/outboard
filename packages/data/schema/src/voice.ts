import { z } from "zod";
import { VoiceIdSchema } from "./ids.js";

// Machine-readable style per (surface × segment). Lintable rules are
// enforced at PR time; judgment rules surface to reviewers.
export const VoiceDocSchema = z.strictObject({
  $schema: z.literal("corpus/voice/v0.1"),
  id: VoiceIdSchema,
  register: z.string().optional(), // e.g. "professional-direct"
  readingLevel: z.strictObject({ target: z.string() }).optional(),
  terminology: z
    .strictObject({
      prefer: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  banned: z.array(z.string()).optional(),
  sentenceLength: z.strictObject({ maxAvg: z.number().positive() }).optional(),
});
export type VoiceDoc = z.infer<typeof VoiceDocSchema>;
