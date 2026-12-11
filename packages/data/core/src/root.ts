import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The corpus directory's conventional name at a repository root. */
export const CORPUS_DIR = "outboard/content";
const CONFIG_FILE = "corpus.config.json";

/** Walk up from `from` to the nearest `outboard/content/corpus.config.json` — the
 *  convention a corpus lives by — or a corpus.config.json in the
 *  directory itself. Null when there is none. */
export function findCorpusRoot(from: string = process.cwd()): string | null {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    if (existsSync(join(dir, CORPUS_DIR, CONFIG_FILE))) return join(dir, CORPUS_DIR);
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export interface RootOptions {
  /** The corpus directory, when the caller knows it. */
  root?: string;
  /** Used when neither `root`, OUTBOARD_CORPUS_ROOT, nor a `outboard/content/` directory says. */
  fallbackRoot?: string;
}

/** The corpus directory to read: an explicit root, else OUTBOARD_CORPUS_ROOT,
 *  else the nearest `outboard/content/` directory above the working directory, else
 *  the fallback the caller names. The one rule every Outboard host shares. */
export function corpusRoot(options: RootOptions = {}): string {
  return options.root ?? process.env["OUTBOARD_CORPUS_ROOT"] ?? findCorpusRoot() ?? options.fallbackRoot ?? join(process.cwd(), CORPUS_DIR);
}
