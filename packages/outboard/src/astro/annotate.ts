/**
 * Source annotation for Astro templates: every plain HTML element in
 * a `.astro` template gets `data-outboard-src="<file>:<line>:<column>"`, so the
 * overlay can tell an agent which file and line a pinned element came from.
 *
 * Astro 7's compiler no longer honours `annotateSourceFile`, so this is the
 * spec's "optional build plugin": a dev-only text pass over the template
 * before Astro compiles it. Components (capitalised tags) are left alone —
 * they render their own elements, annotated in their own files — and so are
 * elements whose position carries no meaning for an edit (head, script,
 * style, slot…). The walker is the one static pages use.
 */

import { annotateSource, SOURCE_ATTR } from "../server/markup.js";

export { SOURCE_ATTR };

export function annotateAstro(source: string, file: string): string {
  return annotateSource(source, file, { astro: true });
}
