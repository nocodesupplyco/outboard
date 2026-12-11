import type { Claim, ClaimValue, InlineRun } from "@nocodesupplyco/outboard-schema";

/**
 * Claims in prose. The convention: an
 * attribute that cites a claim is written `@claim.<id>` (`CLAIM_REF` in @nocodesupplyco/outboard-schema). In a Markdown entry — its body or any
 * string in its frontmatter — and in any string of a JSON entry or a
 * global, the same token cites the claim inline: `Teams ship
 * @claim.ship-2x faster.` It resolves to the claim's value, else its
 * statement (the engine's rule for a cited attribute). A backslash keeps
 * it literal: `\@claim.x`. The token is not part of an email address or a
 * word (`ops@claim.io` is not a citation).
 */
export const CLAIM_TOKEN = /(?<![\w\\])@(claim\.[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*)/g;

/** Every claim id a string cites, in order, repeats included. */
export function claimTokens(text: string): string[] {
  return [...text.matchAll(CLAIM_TOKEN)].map((m) => m[1]!);
}

/** What a citation shows: the claim's value, else its statement. */
export function shownValue(claim: Claim): ClaimValue {
  return claim.value ?? claim.statement;
}

/** Replace every `@claim.x` with what `lookup` gives for it; a token whose
 *  claim is unknown stays as written, so the gap is visible. `\@` → `@`. */
export function resolveClaimTokens(text: string, lookup: (id: string) => ClaimValue | null | undefined): string {
  return text
    .replace(CLAIM_TOKEN, (token, id: string) => {
      const value = lookup(id);
      return value === null || value === undefined ? token : String(value);
    })
    .replace(/\\@(claim\.)/g, "@$1");
}

/** Every claim a JSON value cites: `{ "claimRef": … }` objects (the
 *  attribute form) and `@claim.x` tokens in strings, with the path to each. */
export function claimRefsIn(value: unknown, path: string[] = []): { claimRef: string; path: string }[] {
  const out: { claimRef: string; path: string }[] = [];
  const visit = (v: unknown, at: string[]): void => {
    if (typeof v === "string") {
      for (const id of claimTokens(v)) out.push({ claimRef: id, path: at.join(".") });
    } else if (Array.isArray(v)) {
      v.forEach((item, i) => visit(item, [...at, String(i)]));
    } else if (v !== null && typeof v === "object") {
      const ref = (v as { claimRef?: unknown }).claimRef;
      if (typeof ref === "string" && Object.keys(v).length === 1) out.push({ claimRef: ref, path: at.join(".") });
      else for (const [k, child] of Object.entries(v)) visit(child, [...at, k]);
    }
  };
  visit(value, path);
  return out;
}

/** Deep-copy a JSON value with every citation resolved: a `{ claimRef }`
 *  object becomes the claim's shown value, a string's tokens are replaced. */
export function resolveClaimsDeep<T>(value: T, lookup: (id: string) => ClaimValue | null | undefined): T {
  const visit = (v: unknown): unknown => {
    if (typeof v === "string") return resolveClaimTokens(v, lookup);
    if (Array.isArray(v)) return v.map(visit);
    if (v !== null && typeof v === "object") {
      const ref = (v as { claimRef?: unknown }).claimRef;
      if (typeof ref === "string" && Object.keys(v).length === 1) return lookup(ref) ?? v;
      return Object.fromEntries(Object.entries(v).map(([k, child]) => [k, visit(child)]));
    }
    return v;
  };
  return visit(value) as T;
}

/** Inline runs (a content doc's prose) as plain text. A run's text is what
 *  it says; a run that cites a claim and says nothing shows the claim's
 *  value; `@claim.x` tokens in the text resolve. */
export function runsText(runs: readonly InlineRun[], lookup: (id: string) => ClaimValue | null | undefined): string {
  return runs
    .map((run) => {
      if (run.t === "" && run.claimRef !== undefined) {
        const value = lookup(run.claimRef);
        return value === null || value === undefined ? "" : String(value);
      }
      return resolveClaimTokens(run.t, lookup);
    })
    .join("");
}
