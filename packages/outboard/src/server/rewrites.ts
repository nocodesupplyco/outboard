// Suggested rewrites: in Edit mode, a few other ways to say the
// words being edited, written by the writer's quick model in one call, so
// they arrive while the person is still looking at the field. Nothing is
// saved here: a pick lands in the field, and the field's own Save commits it
// as the person, like anything they type.

import { hasWriter, quickModel } from "@nocodesupplyco/outboard-models";
import { writerClient } from "@nocodesupplyco/outboard-models/writer";
import { DEFAULT_PROMPTS } from "./config.js";

/** What the words are: plain words, words with inline formatting (Markdown: **bold**, *italic*, [links](…)), or a button's label. */
export type RewriteKind = "plain" | "inline" | "label";

export interface RewriteRequest {
  /** The words as they stand in the field now. */
  text: string;
  kind: RewriteKind;
  /** What the person asked for ("shorter", "warmer"); none for a first set. */
  ask?: string;
  /** The passage the words are a part of, when only a selection is being
   *  rewritten: each version has to read in its place there. */
  within?: string;
  /** Where the words sit: the page's title and path, the heading above them. */
  page?: string;
  context?: string;
  /** Suggestions already shown, so another set says something new. */
  shown?: string[];
  /** The site's words for how to write (outboard.json `prompts.rewrites`). */
  instructions?: string;
  /** The site's voice: its default agent's context, when it has one. */
  voice?: string;
  /** The model to use; the writer's quick model when unset. */
  model?: string;
}

export type Rewriter = (req: RewriteRequest) => Promise<string[]>;

export const MAX_REWRITE_TEXT = 4000;
export const MAX_REWRITE_ASK = 300;
const COUNT = 3;

const FORMAT: Record<RewriteKind, string> = {
  plain: "Each is plain words, no Markdown. Keep a line break only where the original has one.",
  inline: "Each is one paragraph of inline Markdown. Keep every link the original has, with its address unchanged; keep bold or italic only where it still fits.",
  label: "Each is a button's label: a few words, no full stop, no Markdown.",
};

/** The instructions a rewriter runs with: the site's (or Outboard's) judgement, then the reply's format, which can't be edited. */
export function rewriteSystem(req: Pick<RewriteRequest, "kind" | "instructions" | "voice">): string {
  return [
    req.instructions ?? DEFAULT_PROMPTS.rewrites,
    req.voice ? `How this site writes:\n${req.voice.slice(0, 2000)}` : "",
    `Write ${COUNT} different versions of the words you're given, each a real choice (not the same sentence reshuffled), each about as long as the original unless asked otherwise, in the original's language. Never invent facts, figures, prices or names the original doesn't have. ${FORMAT[req.kind]}`,
    `Reply with a JSON array of ${COUNT} strings and nothing else.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function rewriteUser(req: RewriteRequest): string {
  return [
    req.page ? `Page: ${req.page.slice(0, 300)}` : "",
    req.context ? `Near: ${req.context.slice(0, 600)}` : "",
    req.shown?.length ? `Already offered (write different ones): ${JSON.stringify(req.shown.slice(0, 9))}` : "",
    req.within ? `They are part of this passage, and each version takes their place in it (rewrite only the words, not the passage): ${req.within.slice(0, MAX_REWRITE_TEXT)}` : "",
    req.ask ? `Asked for: ${req.ask.slice(0, MAX_REWRITE_ASK)}` : "",
    `Words: ${req.text.slice(0, MAX_REWRITE_TEXT)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** One small call to the writer's quick model. */
export function writerRewriter(): Rewriter {
  return async (req) => {
    const client = writerClient();
    if (!client) return [];
    const text = await client.complete({ system: rewriteSystem(req), user: rewriteUser(req), maxTokens: 2000, effort: "low", model: req.model ?? quickModel() });
    return parseRewrites(text, req.text, req.kind);
  };
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The reply's suggestions: strings, trimmed, none the same as the original or each other, at most three. */
export function parseRewrites(reply: string, original: string, kind: RewriteKind): string[] {
  const m = /\[[\s\S]*\]/.exec(reply);
  if (!m) return [];
  let arr: unknown;
  try {
    arr = JSON.parse(m[0]);
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  const seen = new Set([flat(original)]);
  const out: string[] = [];
  for (const v of arr) {
    if (typeof v !== "string") continue;
    let t = v
      .split("\n")
      .map((l) => l.replace(/[ \t]+/g, " ").trim())
      .filter(Boolean)
      .join(kind === "inline" ? " " : "\n");
    if (kind === "label") t = t.replace(/\n/g, " ").replace(/\.$/, "");
    if (!t || t.length > MAX_REWRITE_TEXT * 2 || seen.has(flat(t))) continue;
    seen.add(flat(t));
    out.push(t);
    if (out.length === COUNT) break;
  }
  return out;
}

/** Which rewriter runs: the writer's, when it is set up. */
export function defaultRewriter(): Rewriter | null {
  return hasWriter() ? writerRewriter() : null;
}
