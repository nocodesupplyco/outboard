// A release in two or three sentences, for whoever is about to publish it
//: written by the writer's quick model when someone asks for it in the
// release view, from the same list of changes the view shows: names and
// words, never the files. Nothing is saved; the browser keeps the answer until
// the release changes.

import { hasWriter, quickModel } from "@nocodesupplyco/outboard-models";
import { writerClient } from "@nocodesupplyco/outboard-models/writer";
import type { ReleaseChanges } from "./types.js";

export interface SummaryRequest {
  /** The release's name. */
  name: string;
  /** What changed, as `releaseDigest` writes it. */
  digest: string;
  /** The agent's quick model, when it names one. */
  model?: string;
}

export type Summarizer = (req: SummaryRequest) => Promise<string>;

const MAX_DIGEST = 12_000;
const KIND = { page: "Pages", content: "Content", media: "Media", style: "Styles", component: "Components", code: "Code and setup" } as const;
const trim = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const STATUS = { added: "new", modified: "edited", deleted: "removed" } as const;

/** The release's changes as a short list a model can read: each kind, its changes by name, the words that changed, what the commits said. */
export function releaseDigest(changes: ReleaseChanges): string {
  const lines: string[] = [];
  for (const c of changes.content) {
    lines.push(`${c.kind === "page" ? "Page" : "Content"} “${c.title}”${c.path ? ` (${c.path})` : ""}, ${STATUS[c.status]}`);
    for (const i of c.items.slice(0, 8)) lines.push(`  ${i.label}: ${i.change === "changed" ? `“${trim(i.before ?? "", 160)}” → “${trim(i.after ?? "", 160)}”` : `${i.change} “${trim(i.after ?? i.before ?? "", 160)}”`}`);
    if (c.items.length > 8) lines.push(`  and ${c.items.length - 8} more changes`);
  }
  for (const [group, label] of Object.entries(KIND) as [keyof typeof KIND, string][]) {
    const items = changes.code.filter((c) => c.group === group);
    if (items.length === 0) continue;
    // Many of one thing read as a count and a few names.
    const names = items.slice(0, group === "media" ? 6 : 30).map((c) => `${c.label}${c.note ? ` (${c.note})` : ""}${c.path ? ` at ${c.path}` : ""}, ${STATUS[c.status]}`);
    lines.push(`${label} (${items.length}): ${names.join("; ")}${items.length > names.length ? `; and ${items.length - names.length} more` : ""}`);
  }
  const said = [...new Set(changes.commits.map((c) => c.subject))].filter((s) => !/^(Merge |Bring the live site|Arrange the pages|Comment #|Reply on #|Resolve #|Tag #|Start “)/.test(s) && !/started on #\d+$/.test(s));
  if (said.length > 0) lines.push("", "What the people and agents who made the changes said of them:", ...said.slice(-30).map((s) => `- ${trim(s, 200)}`));
  return trim(lines.join("\n"), MAX_DIGEST);
}

export const SUMMARY_SYSTEM =
  "You tell the person about to publish a website release what is in it. Write two or three plain sentences, as one paragraph: what a visitor to the site will find new or different, then anything a reviewer should look at before publishing. No lists, no headings, no file names, no code terms, no preamble, and nothing the list of changes doesn't say.";

/** One small call to the writer's quick model. */
export function writerSummarizer(): Summarizer {
  return async (req) => {
    const client = writerClient();
    if (!client) return "";
    const text = await client.complete({ system: SUMMARY_SYSTEM, user: `Release: ${req.name}\n\n${req.digest}`, maxTokens: 2000, effort: "low", model: req.model ?? quickModel() });
    return text.replace(/\s+/g, " ").trim().slice(0, 900);
  };
}

/** Which summarizer runs: the writer's, when it is set up. */
export function defaultSummarizer(): Summarizer | null {
  return hasWriter() ? writerSummarizer() : null;
}
