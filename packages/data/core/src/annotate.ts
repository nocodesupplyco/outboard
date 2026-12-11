/**
 * The field annotation — browser-safe, no Node imports. Put it on
 * the element that shows a corpus field and Outboard maps the element
 * back to the field: a comment pins to it, an inline edit writes it.
 *
 *   <h1 {...field("pages/pricing", "b.hero.title")}>…</h1>
 *   <p {...field("posts/hello", "summary")}>…</p>        // a frontmatter key
 *   <small {...field("globals/footer", "copyright")}>…</small>
 *
 * The path is the block id then the field inside it for a page
 * (`b.plan-team.title`), a frontmatter key for a Markdown entry
 * (`body` for its body), and a key path for a JSON entry or a global.
 */
export const FIELD_ATTRIBUTE = "data-outboard-field";

export function field(entryId: string, path: string): { "data-outboard-field": string } {
  return { [FIELD_ATTRIBUTE]: `${entryId}#${path}` } as { "data-outboard-field": string };
}

/** Read an annotation back: `{ entryId, path }`, or null when it is not one. */
export function parseField(value: string | null | undefined): { entryId: string; path: string } | null {
  if (!value) return null;
  const hash = value.indexOf("#");
  if (hash <= 0 || hash === value.length - 1) return null;
  return { entryId: value.slice(0, hash), path: value.slice(hash + 1) };
}
