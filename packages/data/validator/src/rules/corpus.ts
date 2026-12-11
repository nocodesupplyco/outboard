import { NAV_EVERYTHING, navScope } from "@nocodesupplyco/outboard-schema";
import type { Finding } from "../findings.js";
import type { RuleContext } from "../context.js";

export function corpusRules(ctx: RuleContext): Finding[] {
  const findings: Finding[] = [];
  const { corpus } = ctx;

  // --- segments -----------------------------------------------------------
  // Segments are optional: a corpus with none has no baseline to
  // name; one with any names exactly one.
  const baselines = [...corpus.segments.values()].filter((s) => s.baseline);
  if (corpus.segments.size > 0 && baselines.length !== 1) {
    findings.push({
      severity: "error",
      rule: "segments/single-baseline",
      file: "segments",
      message: `exactly one segment must set "baseline": true (found ${baselines.length}${
        baselines.length ? `: ${baselines.map((s) => s.id).join(", ")}` : ""
      })`,
    });
  }
  for (const [base, doc] of corpus.segments) {
    if (base !== doc.id) {
      findings.push({
        severity: "warning",
        rule: "segments/file-name",
        file: `segments/${base}.json`,
        message: `file name should match the segment id (expected ${doc.id}.json)`,
      });
    }
  }

  // --- claims -------------------------------------------------------------
  const seenClaims = new Set<string>();
  for (const claim of corpus.claims?.claims ?? []) {
    if (seenClaims.has(claim.id)) {
      findings.push({
        severity: "error",
        rule: "claims/duplicate-id",
        file: "claims/claims.json",
        path: claim.id,
        message: `duplicate claim id ${claim.id}`,
      });
    }
    seenClaims.add(claim.id);

    // Registered and not yet signed — imported or proposed from
    // the editor: the site may show it, someone must still stand
    // behind it.
    if (claim.approvedBy === "unreviewed") {
      findings.push({
        severity: "warning",
        rule: "claims/unreviewed",
        file: "claims/claims.json",
        path: claim.id,
        message: `claim ${claim.id} ("${claim.statement}") is unreviewed: set its evidence and approvedBy, or remove it and what cites it`,
      });
    }

    if (claim.expires && claim.expires < claim.approvedAt) {
      findings.push({
        severity: "warning",
        rule: "claims/expiry-order",
        file: "claims/claims.json",
        path: claim.id,
        message: `expires (${claim.expires}) precedes approvedAt (${claim.approvedAt})`,
      });
    }

    if (claim.surfaces !== "*" && ctx.surfaceShortNames.size > 0) {
      for (const name of claim.surfaces) {
        if (!ctx.surfaceShortNames.has(name)) {
          findings.push({
            severity: "warning",
            rule: "claims/surface-names",
            file: "claims/claims.json",
            path: claim.id,
            message: `surface "${name}" is not a configured surface (known: ${[...ctx.surfaceShortNames].join(", ")})`,
          });
        }
      }
    }

    if (claim.segments !== "*") {
      for (const segmentId of claim.segments) {
        if (!ctx.segmentIds.has(segmentId)) {
          findings.push({
            severity: "error",
            rule: "claims/segment-exists",
            file: "claims/claims.json",
            path: claim.id,
            message: `segment ${segmentId} is not defined in segments/`,
          });
        }
      }
    }
  }

  // --- voice --------------------------------------------------------------
  for (const [base, doc] of corpus.voices) {
    if (doc.id !== `voice.${base}`) {
      findings.push({
        severity: "warning",
        rule: "voice/file-name",
        file: `voice/${base}.json`,
        message: `file name should match the voice id (id ${doc.id} expects file ${doc.id.replace(/^voice\./, "")}.json)`,
      });
    }
  }

  // --- surfaces -----------------------------------------------------------
  const voiceIds = new Set([...corpus.voices.values()].map((v) => v.id));
  for (const [base, doc] of corpus.surfaces) {
    if (doc.voiceDefault && !voiceIds.has(doc.voiceDefault)) {
      findings.push({
        severity: "error",
        rule: "surfaces/voice-default",
        file: `surfaces/${base}.json`,
        message: `voiceDefault ${doc.voiceDefault} has no voice profile in voice/`,
      });
    }
  }

  // --- config -------------------------------------------------------------
  if (corpus.config) {
    // Render destinations are the registry layer's: with it, the
    // config names at least one (the schema's old `min(1)`); without it,
    // none is needed and any it names must still exist.
    if (corpus.registryLayer && corpus.config.surfaces.length === 0) {
      findings.push({
        severity: "error",
        rule: "config/surfaces-required",
        file: "corpus.config.json",
        path: "surfaces",
        message: "a corpus with components/registry.json renders to at least one surface; name one in surfaces",
      });
    }
    const surfaceIds = new Set([...corpus.surfaces.values()].map((s) => s.id));
    for (const id of corpus.config.surfaces) {
      if (!surfaceIds.has(id)) {
        findings.push({
          severity: "error",
          rule: "config/surfaces-exist",
          file: "corpus.config.json",
          message: `surface ${id} has no definition in surfaces/`,
        });
      }
    }
  }

  // The chrome reads its navigations from `nav/`: a slug one names
  // must be a page, its action's target something the site resolves, its
  // id must match its file, and two navs must not claim the same scope —
  // the page in it would have no answer to which nav serves it.
  const claimed = new Map<string, string>();
  for (const [base, nav] of corpus.navs) {
    const file = `nav/${base}.json`;
    if (nav.id !== `nav.${base}`) {
      findings.push({ severity: "warning", rule: "nav/id-file", file, path: "id", message: `${nav.id} is in ${file}; a nav's id is nav.<file name>` });
    }
    for (const entry of nav.entries) {
      for (const slug of typeof entry === "string" ? [entry] : [entry.page, ...entry.children]) {
        if (!corpus.pages.has(slug)) {
          findings.push({ severity: "warning", rule: "nav/page", file, path: "entries", message: `${nav.id} names ${slug}, which is not a page` });
        }
      }
    }
    if (nav.cta && nav.cta.target.startsWith("page.") && ![...corpus.pages.values()].some((p) => p.content.id === nav.cta!.target)) {
      findings.push({ severity: "warning", rule: "nav/cta-target", file, path: "cta", message: `${nav.id} acts on ${nav.cta.target}, which is not a page` });
    }
    for (const scope of navScope(nav)) {
      const taken = claimed.get(scope);
      if (taken !== undefined) {
        findings.push({ severity: "error", rule: "nav/scope-taken", file, path: "scope", message: `${nav.id} and ${taken} both serve ${scope === NAV_EVERYTHING ? "every page" : scope}; one scope, one nav` });
      } else claimed.set(scope, nav.id);
      if (scope !== NAV_EVERYTHING && !corpus.pages.has(scope) && ![...corpus.pages.keys()].some((slug) => slug.startsWith(`${scope}.`))) {
        findings.push({ severity: "warning", rule: "nav/scope-pages", file, path: "scope", message: `${nav.id} serves ${scope}, where the corpus has no page` });
      }
    }
  }

  return findings;
}
