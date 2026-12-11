import { claimRefsIn, claimTokens } from "@nocodesupplyco/outboard-data";
import { ENTRY_ID, type FieldSpec, GLOBALS_PREFIX } from "@nocodesupplyco/outboard-schema";
import type { Finding } from "../findings.js";
import type { RuleContext } from "../context.js";

// The content model beyond pages: collections (Markdown with
// frontmatter, JSON), globals, and the optional routes manifest. Parsing
// and file naming are reported while loading (`collections/frontmatter`,
// `collections/name`, `collections/entry-name`, `collections/duplicate-id`,
// `globals/name`); these rules check what the files say.
export function collectionRules(ctx: RuleContext): Finding[] {
  const findings: Finding[] = [];
  const { content } = ctx.corpus;
  const assetIds = new Set((ctx.corpus.assets?.assets ?? []).map((a) => a.id));
  const entryIds = new Set<string>();
  for (const collection of content.collections.values()) for (const entry of collection.entries) entryIds.add(entry.id);
  const globalIds = new Set([...content.globals.values()].map((g) => g.id));
  const known = (id: string) => entryIds.has(id) || globalIds.has(id);

  // A citation resolves, and to a claim that has not expired.
  const checkClaim = (file: string, claimRef: string, path: string) => {
    const claim = ctx.claimById.get(claimRef);
    if (!claim) {
      findings.push({ severity: "error", rule: "claims/unknown-ref", file, path: path || undefined, message: `@${claimRef} is not in the claims registry` });
    } else if (claim.expires && claim.expires < ctx.now) {
      findings.push({ severity: "error", rule: "claims/expired-ref", file, path: path || undefined, message: `claim ${claim.id} expired ${claim.expires} (validating as of ${ctx.now})` });
    }
  };

  for (const collection of content.collections.values()) {
    if (collection.name === "pages") continue; // pages have their own rules
    const fields = collection.doc?.fields ?? {};
    for (const entry of collection.entries) {
      if (entry.kind === "page") continue;
      // Claims cited in frontmatter, JSON fields, and the Markdown body.
      for (const site of claimRefsIn(entry.data)) checkClaim(entry.file, site.claimRef, site.path);
      if (entry.kind === "markdown") for (const id of claimTokens(entry.body)) checkClaim(entry.file, id, "body");
      // Declared fields, when the collection declares any.
      for (const [name, spec] of Object.entries(fields)) {
        const value = entry.data[name];
        if (value === undefined || value === null) {
          if (spec.required === true) findings.push({ severity: "error", rule: "collections/field-required", file: entry.file, path: name, message: `${collection.name} entries require ${name}` });
          continue;
        }
        const wrong = fieldMismatch(spec, value, assetIds, known);
        if (wrong !== null) findings.push({ severity: "error", rule: "collections/field-type", file: entry.file, path: name, message: `${name} ${wrong}` });
      }
    }
  }

  for (const record of content.globals.values()) {
    if (!record.file.startsWith(`${GLOBALS_PREFIX}/`)) continue; // navigations have their own rules
    for (const site of claimRefsIn(record.data)) checkClaim(record.file, site.claimRef, site.path);
  }

  // The routes manifest: references only, and every one resolves.
  const seenPaths = new Map<string, number>();
  for (const [i, route] of (content.routes?.routes ?? []).entries()) {
    const path = route.path.length > 1 ? route.path.replace(/\/$/, "") : route.path;
    if (seenPaths.has(path)) {
      findings.push({ severity: "error", rule: "routes/duplicate-path", file: "routes.json", path: `routes.${i}`, message: `${route.path} is listed twice (first at routes.${seenPaths.get(path)}); one path, one route` });
    } else seenPaths.set(path, i);
    for (const id of route.entries) {
      if (!known(id)) {
        findings.push({ severity: "error", rule: "routes/entry-exists", file: "routes.json", path: `routes.${i}`, message: `${route.path} shows ${id}, which is not an entry or a global in the corpus` });
      }
    }
  }

  return findings;
}

/** Why a value does not fit its declared field, or null when it does. */
function fieldMismatch(spec: FieldSpec, value: unknown, assetIds: Set<string>, known: (id: string) => boolean): string | null {
  if (spec.type === "list") {
    if (!Array.isArray(value)) return "should be a list";
    // Each item as a field of the list's own type.
    const item: FieldSpec = { type: spec.of ?? "string", ...(spec.options ? { options: spec.options } : {}), ...(spec.collection ? { collection: spec.collection } : {}) };
    for (const [i, v] of value.entries()) {
      const wrong = fieldMismatch(item, v, assetIds, known);
      if (wrong !== null) return `item ${i + 1} ${wrong}`;
    }
    return null;
  }
  switch (spec.type) {
    case "string":
      if (typeof value !== "string") return "should be text";
      return spec.options && !spec.options.includes(value) ? `is ${JSON.stringify(value)}, which is not one of ${spec.options.map((o) => JSON.stringify(o)).join(", ")}` : null;
    case "number":
      return typeof value === "number" ? null : "should be a number";
    case "boolean":
      return typeof value === "boolean" ? null : "should be true or false";
    case "date":
      return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? null : "should be a date like 2026-09-12";
    case "object":
      return typeof value === "object" && !Array.isArray(value) ? null : "should be an object of fields";
    case "claim": {
      const ref = typeof value === "string" ? value.replace(/^@/, "") : (value as { claimRef?: unknown }).claimRef;
      return typeof ref === "string" && /^claim\./.test(ref) ? null : "should cite a claim (`@claim.x` or `{ \"claimRef\": \"claim.x\" }`)";
    }
    case "asset":
      return typeof value === "string" && assetIds.has(value) ? null : `names ${JSON.stringify(value)}, which is not in assets/assets.json`;
    case "entry":
      if (!(typeof value === "string" && ENTRY_ID.test(value) && known(value))) return `names ${JSON.stringify(value)}, which is not an entry in the corpus`;
      return spec.collection && !value.startsWith(`${spec.collection}/`) ? `names ${value}, which is not in ${spec.collection}` : null;
  }
}
