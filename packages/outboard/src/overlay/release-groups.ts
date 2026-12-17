// A release's changes as a reviewer reads them: what kind
// of thing changed (pages, content, media, styles, components) before which
// file. Code a reader never sees sits last, behind the scenes. The server names
// each change's group; this only gathers them and counts.

import type { CodeChange, ContentChange } from "../server/types.js";

export type GroupKey = "pages" | "content" | "media" | "styles" | "components" | "code";

export interface ChangeGroup {
  key: GroupKey;
  label: string;
  content: ContentChange[];
  code: CodeChange[];
}

const GROUPS: readonly (readonly [GroupKey, string, one: string, many: string])[] = [
  ["pages", "Pages", "page", "pages"],
  ["content", "Content", "entry", "entries"],
  ["media", "Media", "media file", "media files"],
  ["styles", "Styles", "style change", "style changes"],
  ["components", "Components", "component", "components"],
  ["code", "Behind the scenes", "change behind the scenes", "changes behind the scenes"],
];
const OF: Record<CodeChange["group"], GroupKey> = { page: "pages", content: "content", media: "media", style: "styles", component: "components", code: "code" };

/** The groups that have changes, in reading order. */
export function groupChanges(content: ContentChange[], code: CodeChange[]): ChangeGroup[] {
  return GROUPS.map(([key, label]) => ({
    key,
    label,
    content: content.filter((c) => (c.kind === "page" ? "pages" : "content") === key),
    code: code.filter((c) => OF[c.group] === key),
  })).filter((g) => g.content.length + g.code.length > 0);
}

/** Rows that fold into one once there are this many: a collection's entries, a release's media. */
export const FOLD_AT = 4;

/** A group's code changes by collection, in the order they came; "" holds those without one. */
export function byCollection(code: CodeChange[]): [collection: string, items: CodeChange[]][] {
  const out = new Map<string, CodeChange[]>();
  for (const c of code) out.set(c.collection ?? "", [...(out.get(c.collection ?? "") ?? []), c]);
  return [...out];
}

/** "8 new pages, 11 new entries and 52 new media files.": what the release is, in one sentence;
 *  `fresh` when nothing a visitor sees today is edited or removed. */
export function summarize(groups: ChangeGroup[]): { text: string; fresh: boolean } | null {
  const seen = groups.filter((g) => g.key !== "code");
  const parts = (seen.length > 0 ? seen : groups).map((g) => {
    const all = [...g.content, ...g.code];
    const [, , one, many] = GROUPS.find(([k]) => k === g.key)!;
    // "1 style change" is a change whether its file is new or not; the rest say when all of them are new.
    return `${all.length}${g.key !== "styles" && all.every((c) => c.status === "added") ? " new" : ""} ${all.length === 1 ? one : many}`;
  });
  if (parts.length === 0) return null;
  const text = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;
  return { text: `${text}.`, fresh: seen.length > 0 && seen.every((g) => [...g.content, ...g.code].every((c) => c.status === "added")) };
}

/** What happened to a group, in a word: New, Updated or Removed when all of it is one of those, else Changes. */
export function tileWord(g: ChangeGroup): "New" | "Updated" | "Removed" | "Changes" {
  const all = [...g.content, ...g.code].map((c) => c.status);
  if (all.every((s) => s === "added")) return "New";
  if (all.every((s) => s === "deleted")) return "Removed";
  if (all.every((s) => s !== "added" && s !== "deleted")) return "Updated";
  return "Changes";
}

/** 216126 → "211 KB"; 11100000 → "10.6 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const titled = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/[-_]+/g, " ");
