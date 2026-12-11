import { type ContentDoc, isClaimRef } from "@nocodesupplyco/outboard-schema";
import { walkBlocks } from "./walk.js";

/**
 * Figures in prose: a sentence that asserts a number is a
 * claim whether or not anyone registered it — "more than 12,000 teams",
 * "99.99% uptime", "2× faster". The importer notes them; the
 * `claims/unbound-figure` rule warns when no claim stands behind one.
 */
const ASSERTION = /(?:more than|over|up to|fewer than|less than|nearly|almost|at least)\s+\d|\d[\d,.]*\s?(?:%|×|x\b|\+)/i;

/** The sentences in a piece of prose that assert a figure. */
export function assertionsIn(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0 && ASSERTION.test(sentence));
}

/** A figure on its own: 12,000+ · 2× · 99.99% · $49 · ~40k. A bare number
 *  is not one (a year, a seat count): it needs a currency or a suffix. */
const FIGURE = /^[~≈]?(?:[$€£]\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:[kKmMbB]\b|%|\+|×|x\b))\+?$/;

export function isFigure(text: string): boolean {
  return FIGURE.test(text.trim());
}

export interface FactAttr {
  blockId: string;
  title: string | undefined;
  key: string;
  value: string | number | boolean;
}

/** Item attributes that state a fact with no claim behind them: a
 *  literal `price`, or a literal value that is a figure. The lint offers
 *  to register the claim and cite it. */
export function factAttrs(content: ContentDoc): FactAttr[] {
  const out: FactAttr[] = [];
  walkBlocks(content.blocks, (block) => {
    if (block.type !== "item") return;
    for (const [key, value] of Object.entries(block.attrs ?? {})) {
      if (isClaimRef(value)) continue;
      if (key === "price" || (typeof value === "string" && isFigure(value))) out.push({ blockId: block.id, title: block.title, key, value });
    }
  });
  return out;
}

/** A value's figure: `12,000` of `12,000+`, `99.99` of `99.99%`, null when it has none. */
export function figureOf(value: string): string | null {
  return /\d[\d,.]*\d|\d/.exec(value)?.[0] ?? null;
}

/** Whether words that cite a claim still say its figure: true when
 *  they hold its value or its value's figure, or state no figure at all. */
export function saysClaimFigure(words: string, value: unknown): boolean {
  if (value === undefined || value === null || typeof value === "object") return true;
  const shown = String(value);
  const figure = figureOf(shown);
  if (!figure || !/\d/.test(words)) return true;
  return words.includes(shown) || words.includes(figure);
}

