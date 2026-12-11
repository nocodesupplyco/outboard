import { ACTION_INTENTS, type ActionIntent, type AttrValue, parseAttrValue } from "@nocodesupplyco/outboard-schema";

/**
 * The two line conventions the document reads and writes beyond plain
 * Markdown, shared by serialize.ts and derive.ts.
 *
 * A CTA line is an `action` block (serialize.ts convention 12):
 * `→ [Label](target)`, intent as a trailing `{secondary}` / `{learn}` /
 * `{contact}`, none for `primary-convert`. The arrow keeps it apart from a
 * paragraph that happens to be only a link, so emphasis is never read as
 * intent.
 *
 * An attrs line is an item's attributes (convention 4): `key: value · key:
 * value` directly under the item heading, each value typed by the schema's
 * one rule, `parseAttrValue`.
 */

/** Group 1 = label, 2 = target, 4 = suffix intent. */
const CTA_LINE = /^→ \[(.+)\]\((.+)\)( \{(secondary|learn|contact)\})?$/;

export interface CtaLine {
  intent: ActionIntent;
  /** As written: inline escapes are derive's to unwrap. */
  label: string;
  target: string;
}

/** The line as a CTA, or null unless the WHOLE line is one — trailing prose
 *  makes it an ordinary paragraph that starts with an arrow. */
export function parseCtaLine(text: string): CtaLine | null {
  const m = CTA_LINE.exec(text);
  if (!m) return null;
  const intent = (m[4] as ActionIntent | undefined) ?? ACTION_INTENTS[0];
  return { intent, label: m[1]!, target: m[2]! };
}

/** `label` and `target` are taken verbatim; the serializer escapes the label. */
export function formatCtaLine(label: string, target: string, intent: ActionIntent): string {
  return `→ [${label}](${target})${intent === "primary-convert" ? "" : ` {${intent}}`}`;
}

const ATTR_PART = /^[^:\n]{1,40}: [^\n]*$/;

/** `key: value · key: value`, or null when the line is not one. A key that
 *  ends like a sentence (`Note.`) is prose, not a key. */
export function parseAttrsLine(text: string): Record<string, AttrValue> | null {
  const attrs: Record<string, AttrValue> = {};
  for (const part of text.split(" · ")) {
    if (!ATTR_PART.test(part)) return null;
    const idx = part.indexOf(": ");
    const key = part.slice(0, idx).trim();
    if (key === "" || /[.!?]$/.test(key)) return null;
    attrs[key] = parseAttrValue(part.slice(idx + 2));
  }
  return Object.keys(attrs).length > 0 ? attrs : null;
}
