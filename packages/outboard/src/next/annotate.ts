/**
 * Source annotation for JSX: every intrinsic element in a `.jsx` or
 * `.tsx` file — `<section>`, `<h1>`, not `<Hero>` — gets
 * `data-outboard-src="<file>:<line>:<column>"`, so a pin, an agent and Edit mode
 * know which file and line rendered it. The Next adapter's dev-only loader
 * runs it before Next compiles the file; components are left alone, as in
 * Astro, because they render their own elements, annotated in their
 * own files.
 *
 * It parses with Babel's parser — the copy every Next install ships — so JSX
 * is read the way a compiler reads it, never guessed from `<` in an
 * expression, and it inserts one attribute after each tag's name, changing
 * nothing else.
 */

import { SOURCE_ATTR } from "../server/markup.js";

/** Elements whose position carries no meaning for an edit. */
const SKIP = new Set(["html", "head", "body", "meta", "link", "title", "base", "script", "style", "slot", "template", "noscript", "br", "wbr", "path", "g", "defs", "stop", "lineargradient", "radialgradient", "clippath", "mask", "use", "symbol"]);

/** Babel's `parse`, as `@babel/parser` and Next's compiled copy export it. */
export type BabelParse = (code: string, options: { sourceType: "module"; plugins: string[] }) => unknown;

interface BabelNode {
  type: string;
  start: number;
  end: number;
  loc: { start: { line: number; column: number } };
  [key: string]: unknown;
}

const isNode = (v: unknown): v is BabelNode => typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string";

export function annotateJsx(source: string, file: string, parse: BabelParse): string {
  const ast = parse(source, { sourceType: "module", plugins: /\.tsx$/.test(file) ? ["jsx", "typescript"] : ["jsx"] });
  const inserts: [number, string][] = [];
  const attr = file.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const n of node) visit(n);
      return;
    }
    if (!isNode(node)) return;
    if (node.type === "JSXOpeningElement") {
      const name = node.name as BabelNode & { name?: string };
      const tag = name.type === "JSXIdentifier" ? String(name.name) : "";
      const attrs = node.attributes as (BabelNode & { name?: { name?: string } })[];
      const marked = attrs.some((a) => a.type === "JSXAttribute" && a.name?.name === SOURCE_ATTR);
      if (/^[a-z][a-z0-9-]*$/.test(tag) && !SKIP.has(tag) && !marked) inserts.push([name.end, ` ${SOURCE_ATTR}="${attr}:${node.loc.start.line}:${node.loc.start.column + 1}"`]);
    }
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments" || key === "innerComments" || key === "extra") continue;
      const child = node[key];
      if (typeof child === "object" && child !== null) visit(child);
    }
  };
  visit((ast as { program: unknown }).program);
  if (inserts.length === 0) return source;
  let out = "";
  let at = 0;
  for (const [pos, text] of inserts.sort((a, b) => a[0] - b[0])) {
    out += source.slice(at, pos) + text;
    at = pos;
  }
  return out + source.slice(at);
}
