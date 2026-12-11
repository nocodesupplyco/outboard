import { parse as parseYaml } from "yaml";

export interface ParsedMarkdown {
  /** The frontmatter as an object; `{}` when there is none. */
  data: Record<string, unknown>;
  /** The Markdown after the frontmatter, as written. */
  body: string;
}

export class FrontmatterError extends Error {}

const FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/;

/** Split a Markdown entry into YAML frontmatter and body. No frontmatter is
 *  fine (`data` is `{}`); frontmatter that is not YAML, or not a mapping,
 *  throws FrontmatterError. */
export function parseMarkdownEntry(text: string): ParsedMarkdown {
  const source = text.startsWith("﻿") ? text.slice(1) : text;
  const match = FENCE.exec(source);
  if (!match) return { data: {}, body: source };
  let data: unknown;
  try {
    data = parseYaml(match[1] ?? "");
  } catch (err) {
    throw new FrontmatterError(err instanceof Error ? err.message.split("\n")[0]! : String(err));
  }
  if (data === null || data === undefined) data = {};
  if (typeof data !== "object" || Array.isArray(data)) throw new FrontmatterError("frontmatter must be a mapping of keys to values");
  return { data: data as Record<string, unknown>, body: source.slice(match[0].length) };
}

/** Where a Markdown entry's parts sit in its text: the frontmatter's YAML
 *  (null when there is none) and the offset the body starts at — so a
 *  writer replaces one part and leaves the fences as written. */
export function markdownParts(text: string): { yaml: { from: number; to: number } | null; body: number } {
  const bom = text.startsWith("﻿") ? 1 : 0;
  const match = new RegExp(FENCE.source, "d").exec(text.slice(bom));
  if (!match) return { yaml: null, body: bom };
  const [from, to] = match.indices![1]!;
  return { yaml: { from: from + bom, to: to + bom }, body: match[0].length + bom };
}
