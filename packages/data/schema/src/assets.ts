import { z } from "zod";
import { MediaIntentSchema } from "./content.js";
import { AssetRefSchema } from "./ids.js";

// The asset index (spec v0.2 §14.3 was the stub). Assets are files
// in the corpus, under assets/, named by the same refs media blocks carry
// (`asset.home.hero`). One entry per asset: the file it is (relative to
// assets/), or the URL it lives at when it is not in the corpus — an
// import keeps what it could not fetch that way. Everything else is
// optional description: a default alt (a block's own alt wins), the intent
// the asset suits (for the day a manifest picks an asset by intent, spec
// §3.4), the pixel size (so a site can reserve space), a credit.
export const AssetSchema = z
  .strictObject({
    id: AssetRefSchema,
    /** Path under assets/ — "home/hero.svg". Exactly one of file/src. */
    file: z.string().min(1).optional(),
    /** Where the asset lives when it is not in the corpus. */
    src: z.string().url().optional(),
    alt: z.string().optional(),
    intent: MediaIntentSchema.optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    credit: z.string().optional(),
    /** Usage notes: where it may and may not go, licence terms, crops to avoid. */
    usage: z.string().optional(),
  })
  .refine((a) => (a.file === undefined) !== (a.src === undefined), {
    message: "an asset is either a file under assets/ or a src URL, not both and not neither",
  });
export type Asset = z.infer<typeof AssetSchema>;

export const AssetIndexSchema = z.strictObject({
  $schema: z.literal("corpus/assets/v0.1"),
  assets: z.array(AssetSchema),
});
export type AssetIndex = z.infer<typeof AssetIndexSchema>;
