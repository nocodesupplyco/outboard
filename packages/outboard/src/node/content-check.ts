// The content check for `outboard doctor`: the same findings the inbox
// gets (server/formatting.ts), read from the files in this checkout and
// said as lines. It reports and never fails the command: nothing here stops
// a site from working.

import { parseMarkdownEntry } from "@nocodesupplyco/outboard-data";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCollections } from "../server/collection-config.js";
import { checkFormatting, type FormattingEntry, type FormattingFinding } from "../server/formatting.js";

const FILE = /\.(?:md|mdx|markdown)$/i;

function walk(dir: string, rel = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name), `${rel}${d.name}/`) : FILE.test(d.name) ? [`${rel}${d.name}`] : []));
}

/** The findings for a checkout: outboard.json's collections, and a corpus's Markdown entries beside it. */
export function checkContentFiles(repoRoot: string, outboardDir: string, outboardRel: string): FormattingFinding[] {
  const entries: FormattingEntry[] = [];
  const folders: { name: string; label: string; path: string }[] = [];
  try {
    const config = JSON.parse(readFileSync(join(outboardDir, "outboard.json"), "utf8")) as { collections?: unknown };
    for (const c of parseCollections(config.collections)) folders.push({ name: c.name, label: c.label, path: c.path });
  } catch {
    // No outboard.json to read: there is still a corpus to look through.
  }
  const corpus = join(outboardDir, "content", "collections");
  if (existsSync(corpus)) for (const d of readdirSync(corpus, { withFileTypes: true })) if (d.isDirectory()) folders.push({ name: d.name, label: d.name.charAt(0).toUpperCase() + d.name.slice(1), path: `${outboardRel}/content/collections/${d.name}` });
  for (const f of folders) {
    for (const rel of walk(join(repoRoot, f.path))) {
      const file = `${f.path}/${rel}`;
      const slug = rel.replace(FILE, "");
      try {
        const parsed = parseMarkdownEntry(readFileSync(join(repoRoot, file), "utf8"));
        const title = typeof parsed.data.title === "string" && parsed.data.title.trim() ? parsed.data.title.trim() : slug;
        entries.push({ id: `${f.name}/${slug}`, title, group: f.label, file, body: parsed.body });
      } catch {
        // Frontmatter that can't be read is the editor's to say, where the entry opens.
      }
    }
  }
  return checkFormatting(entries);
}
