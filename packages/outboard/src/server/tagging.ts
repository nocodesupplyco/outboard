// Auto-tagging (01-plan §3): the writer picks tags from the configured list
// when a key is set; a keyword tagger stands in without one. Either way the
// result is only ever names from the list.

import { hasWriter } from "@nocodesupplyco/outboard-models";
import { writerClient } from "@nocodesupplyco/outboard-models/writer";
import { DEFAULT_PROMPTS } from "./config.js";
import type { Thread } from "./types.js";

export interface TagRequest {
  body: string;
  page: string;
  element?: string;
  tags: string[];
  /** What the tagger is told before the format: outboard.json's `prompts.tagging`. */
  instructions?: string;
}

export type Tagger = (req: TagRequest) => Promise<string[]>;

const KEYWORDS: Record<string, RegExp> = {
  copy: /\b(copy|wording|word|words|text|typo|spelling|grammar|say|says|reads?|headline|heading|phrase|sentence|rewrite|reword|tone)\b/i,
  design: /\b(design|colou?r|font|typeface|style|look|looks|visual|icon|image|photo|spacing|padding|margin|contrast|bigger|smaller|bold)\b/i,
  bug: /\b(bug|broken|break|breaks|error|crash|doesn'?t work|not working|fails?|wrong|glitch|404|overlap|overlaps|cut off)\b/i,
  seo: /\b(seo|meta|title tag|description|keywords?|search|google|ranking|og:|open graph|canonical|sitemap)\b/i,
  a11y: /\b(a11y|accessib\w*|screen reader|alt text|alt|aria|keyboard|focus|contrast ratio|wcag|caption)\b/i,
  content: /\b(content|section|add|remove|missing|faq|price|pricing|plan|feature|testimonial|page|paragraph|information|info)\b/i,
  layout: /\b(layout|align\w*|column|columns|grid|stack|order|reorder|move|position|mobile|responsive|wrap|width|height|center|centre)\b/i,
};

/** Deterministic: each configured tag whose keywords appear, at most three. */
export function keywordTagger(req: TagRequest): string[] {
  const out: string[] = [];
  const text = `${req.body} ${req.element ?? ""}`;
  for (const tag of req.tags) {
    const re = KEYWORDS[tag] ?? new RegExp(`\\b${tag.replace(/[^a-z0-9]+/g, "[ -]?")}\\b`, "i");
    if (re.test(text)) out.push(tag);
    if (out.length === 3) break;
  }
  return out;
}

/** One small call to the writer; names outside the list are dropped. */
export function writerTagger(): Tagger {
  return async (req) => {
    const client = writerClient();
    if (!client) return [];
    const text = await client.complete({
      system: `${req.instructions ?? DEFAULT_PROMPTS.tagging} Reply with a JSON array of at most three tags chosen only from the allowed list, most relevant first, and nothing else.`,
      user: `Allowed tags: ${JSON.stringify(req.tags)}\nPage: ${req.page}\n${req.element ? `Element: ${req.element}\n` : ""}Comment: ${req.body.slice(0, 2000)}`,
      maxTokens: 4000,
      effort: "low",
    });
    return parseTagReply(text, req.tags);
  };
}

export function parseTagReply(text: string, allowed: string[]): string[] {
  const m = /\[[\s\S]*?\]/.exec(text);
  if (!m) return [];
  try {
    const arr: unknown = JSON.parse(m[0]);
    if (!Array.isArray(arr)) return [];
    return [...new Set(arr.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase()))].filter((t) => allowed.includes(t)).slice(0, 3);
  } catch {
    return [];
  }
}

export function tagRequestFor(thread: Thread, tags: string[], instructions?: string): TagRequest {
  const anchor = thread.anchor;
  const element = anchor ? [anchor.tag, anchor.quote ? `“${anchor.quote.exact}”` : anchor.text].filter(Boolean).join(": ") : undefined;
  return { body: thread.comments[0]?.body ?? "", page: thread.page.path, ...(element ? { element } : {}), tags, ...(instructions ? { instructions } : {}) };
}

/** Which tagger runs: an explicit one, else the writer when it is set up, else none (keywords run inline). */
export function defaultBackgroundTagger(): Tagger | null {
  return hasWriter() ? writerTagger() : null;
}
