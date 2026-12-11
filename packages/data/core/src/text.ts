import { type Block, flattenList } from "@nocodesupplyco/outboard-schema";
import type { OutboardData } from "./data.js";
import type { Entry, GlobalRecord } from "./read.js";

/**
 * An entry as text, for search and snippets: its title, and every
 * human-readable string in it with claims resolved. References — corpus ids
 * (`page.pricing`, `asset.x`), site paths and URLs — are not text, nor are
 * an embed's props: they configure, they do not say.
 */

/** A display title: a page's meta.title; a Markdown or JSON entry's
 *  `title`, else its `name`, else its slug; a global's name. */
export function entryTitle(entry: Entry | GlobalRecord): string {
  if (!("kind" in entry)) return entry.name;
  if (entry.kind === "page") return entry.data.meta.title;
  const { title, name } = entry.data;
  return typeof title === "string" && title !== "" ? title : typeof name === "string" && name !== "" ? name : entry.slug;
}

const REFERENCE = /^(?:(?:page|asset|claim|route|intent|archetype|seg|surface|nav|voice|b)\.[a-z0-9][\w.-]*|\/\S*|[a-z][a-z0-9+.-]*:\S+)$/i;

/** Every human-readable string in the entry, claims resolved, flattened
 *  with spaces (for search and snippets). */
export function entryText(entry: Entry | GlobalRecord, data: OutboardData): string {
  const parts: string[] = [];
  const add = (value: unknown): void => {
    const text = typeof value === "number" ? String(value) : typeof value === "string" || (value !== null && typeof value === "object") ? data.text(value as never) : "";
    if (text.trim() !== "") parts.push(text);
  };
  const values = (value: unknown): void => {
    if (typeof value === "string") {
      if (!REFERENCE.test(value.trim())) add(value);
    } else if (typeof value === "number") add(value);
    else if (Array.isArray(value)) value.forEach(values);
    else if (value !== null && typeof value === "object") {
      if (typeof (value as { claimRef?: unknown }).claimRef === "string" && Object.keys(value).length === 1) add(value);
      else Object.values(value).forEach(values);
    }
  };
  const block = (b: Block): void => {
    switch (b.type) {
      case "section":
        add(b.title);
        add(b.subtitle);
        b.blocks.forEach(block);
        return;
      case "group":
        b.items.forEach(block);
        return;
      case "item":
        add(b.title);
        for (const [key, value] of Object.entries(b.attrs ?? {})) {
          if (typeof value === "boolean") continue;
          add(key);
          add(value);
        }
        b.blocks.forEach(block);
        return;
      case "text":
        add(b.content);
        return;
      case "list":
        flattenList(b.items).forEach(add);
        return;
      case "quote":
        add(b.content);
        add(b.attribution.name);
        add(b.attribution.role);
        add(b.attribution.org);
        return;
      case "action":
        add(b.label);
        return;
      case "media":
        add(b.alt);
        return;
      case "code":
        add(b.text);
        return;
      case "embed":
        return;
    }
  };

  if (!("kind" in entry)) values(entry.data);
  else if (entry.kind === "page") {
    add(entry.data.meta.title);
    add(entry.data.meta.description);
    entry.data.blocks.forEach(block);
  } else if (entry.kind === "markdown") {
    values(entry.data);
    add(markdownPlain(entry.body));
  } else values(entry.data);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Markdown as the words it shows: marks, fences and link targets gone. */
function markdownPlain(markdown: string): string {
  return markdown
    .replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^ {0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm, "")
    .replace(/(\*{1,3}|_{1,3})(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/`+/g, "")
    .replace(/\\([\\`*_[\]#>+-])/g, "$1");
}
