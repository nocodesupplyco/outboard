// outboard.json's `collections`: the site's own folders of Markdown,
// each with the fields it declares. Pure (no `node:` imports): the config
// reader and the overlay's bundle share it; collections.ts reads the files.

import type { FieldSpecLike, SiteCollectionConfig } from "./types.js";

export type SiteCollection = SiteCollectionConfig;

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_DIR = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._@()[\]\/ -]{1,200}$/;
const ROUTE = /^\/[A-Za-z0-9._~\/:-]{0,199}$/;
const TYPES = new Set(["string", "number", "boolean", "date", "list", "object", "claim", "asset", "entry"]);
const ITEM_TYPES = new Set(["string", "number", "boolean", "date", "claim", "asset", "entry"]);
const MAX_COLLECTIONS = 40;
const MAX_FIELDS = 80;
/** Names a corpus already uses as ids' prefixes. */
const RESERVED = new Set(["pages", "globals"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One declared field, or null with why. */
export function parseField(raw: unknown): FieldSpecLike | string {
  // Shorthand: `"date": "date"`.
  const r = typeof raw === "string" ? { type: raw } : raw;
  if (!isRecord(r) || typeof r.type !== "string" || !TYPES.has(r.type)) return `needs a type: ${[...TYPES].join(", ")}`;
  const spec: FieldSpecLike = { type: r.type as FieldSpecLike["type"] };
  if (r.required === true) spec.required = true;
  if (typeof r.label === "string" && r.label.trim()) spec.label = r.label.trim().slice(0, 80);
  if (typeof r.description === "string" && r.description.trim()) spec.description = r.description.trim().slice(0, 300);
  const item = spec.type === "list" ? (typeof r.of === "string" ? r.of : "string") : spec.type;
  if (r.of !== undefined) {
    if (spec.type !== "list" || typeof r.of !== "string" || !ITEM_TYPES.has(r.of)) return "`of` says what a list holds: string, number, date or entry";
    spec.of = r.of as NonNullable<FieldSpecLike["of"]>;
  }
  if (r.options !== undefined) {
    if (item !== "string" || !Array.isArray(r.options) || r.options.length === 0 || !r.options.every((o) => typeof o === "string" && o !== "")) return "`options` is a list of words, for a string or a list of strings";
    spec.options = (r.options as string[]).slice(0, 200);
  }
  if (r.collection !== undefined) {
    if (item !== "entry" || typeof r.collection !== "string" || !NAME.test(r.collection)) return "`collection` names the collection an entry reference picks from";
    spec.collection = r.collection;
  }
  return spec;
}

/** outboard.json's `collections`: each a folder of Markdown files; a bad one is warned about and left out. */
export function parseCollections(raw: unknown, warn: (message: string) => void = () => {}): SiteCollection[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) {
    warn('outboard.json › collections must be an object: { "blog": { "path": "src/content/blog" } }.');
    return [];
  }
  const out: SiteCollection[] = [];
  for (const [name, value] of Object.entries(raw).slice(0, MAX_COLLECTIONS)) {
    const at = `outboard.json › collections.${name}`;
    // Shorthand: `"blog": "src/content/blog"`.
    const v = typeof value === "string" ? { path: value } : value;
    if (!NAME.test(name) || RESERVED.has(name)) {
      warn(`${at}: a collection's name is lowercase letters, digits and dashes, and not "pages" or "globals".`);
      continue;
    }
    if (!isRecord(v) || typeof v.path !== "string") {
      warn(`${at} needs a path: the folder its Markdown files are in, like "src/content/blog".`);
      continue;
    }
    const path = v.path.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
    if (!REPO_DIR.test(path)) {
      warn(`${at}.path must be a folder inside the repository, like "src/content/blog".`);
      continue;
    }
    const collection: SiteCollection = { name, path, label: typeof v.label === "string" && v.label.trim() ? v.label.trim().slice(0, 40) : name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, " ") };
    if (v.route !== undefined) {
      if (typeof v.route === "string" && ROUTE.test(v.route) && v.route.includes(":slug")) collection.route = v.route;
      else warn(`${at}.route says where an entry's page is, with :slug for its file's name: "/blog/:slug".`);
    }
    if (v.fields !== undefined) {
      if (!isRecord(v.fields)) warn(`${at}.fields must be an object of field names to types.`);
      else {
        const fields: Record<string, FieldSpecLike> = {};
        for (const [key, rawSpec] of Object.entries(v.fields).slice(0, MAX_FIELDS)) {
          const spec = parseField(rawSpec);
          if (typeof spec === "string") warn(`${at}.fields.${key} ${spec}.`);
          else fields[key] = spec;
        }
        if (Object.keys(fields).length) collection.fields = fields;
      }
    }
    out.push(collection);
  }
  return out;
}
