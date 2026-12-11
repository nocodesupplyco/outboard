// The Next adapter's dev-only loader: Turbopack or webpack hands it
// a `.jsx`/`.tsx` file of the site's own and it returns the file with each
// intrinsic element's source position added. It reads the file's path
// against the repository (as Astro's annotation does) and parses with the
// Babel parser Next ships; should that ever be missing, it leaves the file
// as it is — annotation is the optional layer, and pins and the agent still
// find elements by their words.

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { annotateJsx, type BabelParse } from "./annotate.js";

interface LoaderContext {
  resourcePath: string;
  rootContext?: string;
}

let repoRoot: string | null | undefined;
let parse: BabelParse | null | undefined;

function toplevel(dir: string): string | null {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** The site's Babel parser: Next's compiled copy, else its own @babel/parser. */
function parser(root: string): BabelParse | null {
  const req = createRequire(join(root, "package.json"));
  for (const id of ["next/dist/compiled/babel/parser", "@babel/parser"]) {
    try {
      const mod = req(id) as { parse?: BabelParse };
      if (typeof mod.parse === "function") return mod.parse;
    } catch {
      /* the next one */
    }
  }
  return null;
}

export default function outboardSourceLoader(this: LoaderContext, source: string): string {
  const root = this.rootContext ?? process.cwd();
  parse ??= parser(root);
  if (!parse || !/<[a-z]/.test(source)) return source;
  repoRoot ??= toplevel(root);
  const file = relative(repoRoot ?? root, this.resourcePath).split(sep).join("/");
  try {
    return annotateJsx(source, file, parse);
  } catch {
    // A file Babel can't read is Next's to report; it compiles as it is.
    return source;
  }
}
