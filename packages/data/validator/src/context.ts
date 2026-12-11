import type { Claim, ContentDoc, OverlayDoc } from "@nocodesupplyco/outboard-schema";
import type { LoadedCorpus } from "./load.js";

export interface RuleContext {
  corpus: LoadedCorpus;
  /** Validation date as YYYY-MM-DD (claim expiry is compared against this). */
  now: string;
  baselineSegmentId: string | null;
  /** All segment ids defined in segments/. */
  segmentIds: Set<string>;
  /** Short surface names derived from surface ids (`surface.web` → `web`). */
  surfaceShortNames: Set<string>;
  claimById: Map<string, Claim>;
  /** A page as a segment reads it, when the caller's layer has overlays. */
  effective?: (content: ContentDoc, overlay: OverlayDoc) => ContentDoc;
}

export function buildContext(corpus: LoadedCorpus, now: Date, effective?: RuleContext["effective"]): RuleContext {
  const segmentDocs = [...corpus.segments.values()];
  const baseline = segmentDocs.find((s) => s.baseline);
  const claimById = new Map<string, Claim>();
  for (const claim of corpus.claims?.claims ?? []) {
    if (!claimById.has(claim.id)) claimById.set(claim.id, claim);
  }
  return {
    corpus,
    now: now.toISOString().slice(0, 10),
    baselineSegmentId: baseline?.id ?? null,
    segmentIds: new Set(segmentDocs.map((s) => s.id)),
    surfaceShortNames: new Set(
      [...corpus.surfaces.values()].map((s) => s.id.replace(/^surface\./, "")),
    ),
    claimById,
    ...(effective ? { effective } : {}),
  };
}

/** Claim usability for a given segment id ("*" always passes). */
export function claimAllowsSegment(claim: Claim, segmentId: string | null): boolean {
  if (claim.segments === "*") return true;
  return segmentId !== null && claim.segments.includes(segmentId);
}
