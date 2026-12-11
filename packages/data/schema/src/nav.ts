import { z } from "zod";
import { NavIdSchema } from "./ids.js";

/**
 * A navigation (corpus/nav/v0.1) — the site's chrome, editorial and
 * so the corpus's. It was two fields on the config; it is a record
 * of its own because a site has more than one: a marketing nav over the
 * pages people land on, a docs nav over the reference, each with its own
 * order and its own action.
 *
 * A nav says which pages it serves (`scope`), in what order (`entries`),
 * and what one action its chrome carries (`cta`). A corpus with no nav at
 * all gets every published top-level page by title and no action.
 */

/** A page in the navigation, optionally with the pages under it in order
 *  (a reference section's sidebar). */
export const NavEntrySchema = z.union([
  z.string().min(1),
  z.strictObject({ page: z.string().min(1), children: z.array(z.string().min(1)).min(1) }),
]);
export type NavEntry = z.infer<typeof NavEntrySchema>;

/** A nav entry's page slug, whichever form it takes. */
export function navEntrySlug(entry: NavEntry): string {
  return typeof entry === "string" ? entry : entry.page;
}

/** The one action a nav's chrome carries everywhere. */
export const SiteCtaSchema = z.strictObject({
  label: z.string().min(1),
  /** A page, route, or intent reference, as an action block's `target`. */
  target: z.string().min(1),
});
export type SiteCta = z.infer<typeof SiteCtaSchema>;

/** Everything a nav serves: a top-level slug (`docs` covers `docs` and
 *  every `docs.*` page) or `*`, the default, which covers what no other
 *  nav claims. */
export const NAV_EVERYTHING = "*";
export const NavScopeSchema = z.union([z.literal(NAV_EVERYTHING), z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*$/, "expected a page slug like `docs` or `docs.api`")]);

export const NavDocSchema = z.strictObject({
  $schema: z.literal("corpus/nav/v0.1"),
  id: NavIdSchema,
  /** What to call it where navs are listed — "Main", "Docs". */
  title: z.string().min(1),
  /** What it serves; absent is `["*"]`, the default nav. */
  scope: z.array(NavScopeSchema).min(1).optional(),
  entries: z.array(NavEntrySchema),
  cta: SiteCtaSchema.optional(),
});
export type NavDoc = z.infer<typeof NavDocSchema>;

/** What a nav serves, with the default filled in. */
export function navScope(nav: NavDoc): string[] {
  return nav.scope ?? [NAV_EVERYTHING];
}

/** How closely a scope entry covers a page: the number of slug segments it
 *  matches, 0 for `*`, or -1 when it does not cover the page at all. */
export function scopeReach(scope: string, slug: string): number {
  if (scope === NAV_EVERYTHING) return 0;
  if (slug !== scope && !slug.startsWith(`${scope}.`)) return -1;
  return scope.split(".").length;
}

/** The nav that serves a page: the one whose scope covers it most closely,
 *  `*` last of all. Null when no nav covers it — then the chrome falls
 *  back to every published top-level page, as a corpus with no nav does. */
export function navFor(navs: NavDoc[], slug: string): NavDoc | null {
  let best: NavDoc | null = null;
  let reach = -1;
  for (const nav of navs) {
    for (const scope of navScope(nav)) {
      const r = scopeReach(scope, slug);
      if (r > reach) {
        reach = r;
        best = nav;
      }
    }
  }
  return best;
}
