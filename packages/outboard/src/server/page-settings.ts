// A page's settings: what the page doesn't show. Every page has four
// — its name in Outboard, its <title>, its description and the picture a
// shared link shows — read from its <head>, and any controls an agent
// was asked for (a switch that hides a section, a choice of layout), kept in
// a settings file the page's own code reads: `<root>/pages/<path>.json`,
// `{ "fields": { … }, "values": { … } }`, the fields declared as a
// collection's are (fields.ts draws both).
//
// A save goes where the value lives: the settings file when it holds the
// key; else the page's own HTML file, its <head> rewritten; else the page's
// route file, where exactly one literal says the old value. What none of
// those can hold is handed to an agent, in words (`ask`), which moves it into
// the settings file so the next save is the file's.

import { createHash } from "node:crypto";
import { parseField } from "./collection-config.js";
import { applyTypedFields, typedFields } from "./fields.js";
import { PAGES_DIR } from "./own.js";
import { HttpError } from "./service.js";
import { decodeEntities, normalisePath, type SitePage } from "./site.js";
import type { RepoStore, StoreChange } from "./store.js";
import type { EntryField, EntryView, FieldSpecLike } from "./types.js";

/** The four every page has, in the order the editor shows them. */
export const STANDARD = ["label", "title", "description", "image"] as const;
export type StandardKey = (typeof STANDARD)[number];
export type Head = Record<StandardKey, string>;

const SPECS: Record<StandardKey, FieldSpecLike> = {
  label: { type: "string", label: "Name in Outboard", description: "What this page is called in Pages, search and comments. Visitors never see it." },
  title: { type: "string", label: "Title", description: "The browser tab, and the headline in search results." },
  description: { type: "string", label: "Description", description: "The line under the title in search results and link previews." },
  image: { type: "string", label: "Social image", description: "The picture a shared link shows: an address like /og/home.png." },
};

/** The heading over the controls a page's settings file adds. */
export const ADDED = "Added for this page";

const PREFIX = "page:";
/** The editor's id for a page's settings. */
export const pageSettingsId = (path: string): string => `${PREFIX}${normalisePath(path)}`;
/** The page an id is the settings of, or null when it is some other entry's id. */
export function pageOfId(id: string): string | null {
  if (!id.startsWith(`${PREFIX}/`)) return null;
  const path = id.slice(PREFIX.length).split(/[?#]/)[0]!;
  return path.startsWith("//") || path.length > 300 ? null : normalisePath(path);
}

/** `/` → index, `/work/` → work, `/blog/hello.html` → blog/hello; null for a path a file can't be named after. */
export function settingsName(path: string): string | null {
  const name = normalisePath(path).replace(/^\/+/, "").replace(/\.html?$/i, "") || "index";
  return name.split("/").every((seg) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(seg) && !seg.endsWith(".")) ? name : null;
}

/** Where a page's settings file is, repo-relative. */
export function settingsFile(root: string, path: string): string | null {
  const name = settingsName(path);
  return name === null ? null : `${root.replace(/^\/+|\/+$/g, "")}/${PAGES_DIR}/${name}.json`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface PageFile {
  /** The file as written, every key kept through a save. */
  raw: Record<string, unknown>;
  fields: Record<string, FieldSpecLike>;
  values: Record<string, unknown>;
}

/** A settings file read; a string says why it couldn't be. */
export function parsePageFile(text: string): PageFile | string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return err instanceof Error ? err.message : "it isn’t JSON";
  }
  if (!isRecord(raw)) return "it must be an object: { fields, values }";
  const fields: Record<string, FieldSpecLike> = {};
  if (raw.fields !== undefined && !isRecord(raw.fields)) return "`fields` must be an object of names to types";
  for (const [key, spec] of Object.entries((raw.fields as Record<string, unknown> | undefined) ?? {}).slice(0, 80)) {
    const parsed = parseField(spec);
    if (typeof parsed === "string") return `fields.${key} ${parsed}`;
    // Assets, claims and entries are a corpus's: here a setting is words, a number, a switch, a date or a list.
    fields[key] = parsed.type === "asset" || parsed.type === "claim" || parsed.type === "entry" ? { ...parsed, type: "string" } : parsed;
  }
  if (raw.values !== undefined && !isRecord(raw.values)) return "`values` must be an object";
  return { raw, fields, values: (raw.values as Record<string, unknown> | undefined) ?? {} };
}

export const pageFileText = (file: PageFile, values: Record<string, unknown>): string => `${JSON.stringify({ ...file.raw, values }, null, 2)}\n`;

// -- the <head> ---------------------------------------------------------

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");
const tidy = (s: string) => decodeEntities(s).replace(/\s+/g, " ").trim();

/** A page's <head>, comments and scripts' text left out of the search. */
function headOf(html: string): { start: number; end: number } | null {
  const open = /<head\b[^>]*>/i.exec(html);
  if (!open) return null;
  const close = html.toLowerCase().indexOf("</head>", open.index);
  return close === -1 ? null : { start: open.index + open[0].length, end: close };
}

interface Meta {
  at: number;
  tag: string;
  content: string;
}

/** The first `<meta name|property="key">` of a document. */
function findMeta(html: string, key: string): Meta | null {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const named = /\b(?:name|property)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+))/i.exec(m[0]);
    if ((named?.[1] ?? named?.[2] ?? named?.[3] ?? "").toLowerCase() !== key) continue;
    const c = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[0]);
    return { at: m.index, tag: m[0], content: tidy(c?.[1] ?? c?.[2] ?? "") };
  }
  return null;
}

/** The four as a built page (or its file) states them. */
export function readHead(html: string): Head {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  return {
    label: (findMeta(html, "outboard:label")?.content ?? "").slice(0, 200),
    title: tidy(title.replace(/<[^>]+>/g, "")).slice(0, 300),
    description: (findMeta(html, "description")?.content ?? "").slice(0, 1000),
    image: (findMeta(html, "og:image")?.content ?? "").slice(0, 1000),
  };
}

/** `html` with one meta tag set, added before `</head>` when it has none, or taken out when `value` is empty. */
function setMeta(html: string, attr: "name" | "property", key: string, value: string): string {
  const found = findMeta(html, key);
  if (found) {
    if (value === "") {
      // The tag and the line it had to itself.
      const before = html.slice(0, found.at).replace(/[ \t]*$/, "");
      const after = html.slice(found.at + found.tag.length);
      return before.endsWith("\n") || before === "" ? before + after.replace(/^[ \t]*\r?\n/, "") : html.slice(0, found.at) + after;
    }
    const tag = /\bcontent\s*=\s*(?:"[^"]*"|'[^']*')/i.test(found.tag) ? found.tag.replace(/\bcontent\s*=\s*(?:"[^"]*"|'[^']*')/i, () => `content="${escapeAttr(value)}"`) : found.tag.replace(/\s*\/?>$/, (end) => ` content="${escapeAttr(value)}"${end.includes("/") ? " />" : ">"}`);
    return html.slice(0, found.at) + tag + html.slice(found.at + found.tag.length);
  }
  if (value === "") return html;
  const head = headOf(html);
  if (!head) return html;
  // As the head's other tags are written: their indent, and their closing slash.
  const indent = /\n([ \t]*)<(?:meta|title|link)\b/i.exec(html.slice(head.start, head.end))?.[1] ?? "    ";
  const slash = /<meta\b[^>]*\/>/i.test(html.slice(head.start, head.end)) ? " /" : "";
  const lead = html.slice(0, head.end).replace(/[ \t]*$/, "");
  return `${lead}${lead.endsWith("\n") ? "" : "\n"}${indent}<meta ${attr}="${key}" content="${escapeAttr(value)}"${slash}>\n${html.slice(lead.length, head.end)}${html.slice(head.end)}`;
}

/** A page's HTML with its head saying `change`; null when it has no <head> to say it in.
 *  The tags that repeated the old title, description or picture (Open Graph, Twitter) follow. */
export function writeHead(html: string, change: Partial<Head>): string | null {
  if (!headOf(html)) return null;
  const was = readHead(html);
  let out = html;
  const follow = (keys: string[], old: string, next: string) => {
    for (const key of keys) if (old !== "" && findMeta(out, key)?.content === old) out = setMeta(out, key.startsWith("og:") ? "property" : "name", key, next);
  };
  if (change.title !== undefined && change.title !== was.title) {
    if (/<title\b[^>]*>[\s\S]*?<\/title>/i.test(out)) out = out.replace(/(<title\b[^>]*>)[\s\S]*?(<\/title>)/i, (_, a: string, b: string) => `${a}${escapeText(change.title!)}${b}`);
    else {
      const head = headOf(out)!;
      const indent = /\n([ \t]*)<(?:meta|link)\b/i.exec(out.slice(head.start, head.end))?.[1] ?? "    ";
      out = `${out.slice(0, head.start)}\n${indent}<title>${escapeText(change.title)}</title>${out.slice(head.start)}`;
    }
    follow(["og:title", "twitter:title"], was.title, change.title);
  }
  if (change.description !== undefined && change.description !== was.description) {
    out = setMeta(out, "name", "description", change.description);
    follow(["og:description", "twitter:description"], was.description, change.description);
  }
  if (change.image !== undefined && change.image !== was.image) {
    out = setMeta(out, "property", "og:image", change.image);
    follow(["twitter:image"], was.image, change.image);
  }
  if (change.label !== undefined && change.label !== was.label) out = setMeta(out, "name", "outboard:label", change.label);
  return out;
}

/** A template's text with the one literal that says `before` saying `after`: a quoted
 *  string or an element's whole text. "missing" when nothing says it, "ambiguous" when
 *  several places do, "unsafe" when the new words can't be written where the old were. */
export function replaceLiteral(text: string, before: string, after: string): string | "missing" | "ambiguous" | "unsafe" {
  if (before === "") return "missing";
  const forms = [...new Set([before, escapeText(before), escapeAttr(before)])];
  const places: { at: number; length: number; quote: string }[] = [];
  for (const form of forms) {
    for (let i = text.indexOf(form); i !== -1; i = text.indexOf(form, i + 1)) {
      const prev = text[i - 1] ?? "";
      const next = text[i + form.length] ?? "";
      const quoted = (prev === '"' || prev === "'" || prev === "`") && next === prev;
      const whole = prev === ">" && next === "<";
      if ((quoted || whole) && !places.some((p) => p.at === i)) places.push({ at: i, length: form.length, quote: quoted ? prev : "" });
    }
  }
  if (places.length === 0) return "missing";
  if (places.length > 1) return "ambiguous";
  const place = places[0]!;
  // Nothing that would end the string, start an expression or need escaping the file's own way.
  if (/[\\`{}<>\r\n]|\$\{/.test(after) || (place.quote && after.includes(place.quote))) return "unsafe";
  return text.slice(0, place.at) + (place.quote ? after : escapeText(after)) + text.slice(place.at + place.length);
}

// -- where a page is written --------------------------------------------

const clean = (dir: string | undefined) => (dir ?? "").replace(/^\.?\/+|\/+$/g, "").replace(/^\.$/, "");

/** The HTML files a page may be, most likely first. */
export function htmlFilesOf(page: string, pagesDir?: string): string[] {
  const dir = clean(pagesDir);
  const at = (f: string) => (dir ? `${dir}/${f}` : f);
  const name = page.replace(/^\/+|\/+$/g, "");
  return name === "" ? [at("index.html")] : /\.html?$/i.test(name) ? [at(name)] : page.endsWith("/") ? [at(`${name}/index.html`)] : [at(`${name}.html`), at(`${name}/index.html`)];
}

/** Whether a template is the route file of the page named `name` ("" for the home page). */
export function isRouteOf(file: string, name: string): boolean {
  const bare = file.replace(/\.[a-z]+$/i, "").replace(/\/(index|page)$/, "");
  return name === "" ? /(^|\/)(pages|app)(\/index)?$/.test(bare) : bare.endsWith(`/pages/${name}`) || bare.endsWith(`/app/${name}`) || bare === `pages/${name}` || bare === `app/${name}`;
}

const TEMPLATE = /\.(astro|jsx|tsx)$/i;
const SKIPPED = /(^|\/)(dist|build|out|coverage|vendor|public|node_modules)\//;

const utf8 = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
};

const versionOf = (...parts: (string | null)[]) => createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

export interface PageSettingsContext {
  store: RepoStore;
  branch: string;
  /** Outboard's folder. */
  root: string;
  pagesDir?: string;
  /** The page as the site serves it, when its crawl has read it. */
  built?: SitePage;
  /** Whether a file is the site's to change (not Outboard's own, a secret, a dependency). */
  editable: (file: string) => boolean;
}

/** What one settings save hands an agent: a value Outboard couldn't write itself. */
export interface PageAsk {
  key: StandardKey;
  label: string;
  value: string;
}

interface Read {
  path: string;
  html: { file: string; text: string; bytes: Uint8Array } | null;
  head: Head;
  settings: { file: string; text: string | null; bytes: Uint8Array | null; parsed: PageFile | null; broken?: string } | null;
  /** The values as the editor's record: the four, then the file's. */
  record: Record<string, unknown>;
  specs: Record<string, FieldSpecLike>;
  fields: EntryField[];
  version: string;
}

/** Values a save handed on (to a template, or an agent) that the site's build doesn't show yet. */
const PENDING_MS = 20 * 60_000;

export class PageSettings {
  private pending = new Map<string, { key: StandardKey; value: string; until: number }[]>();

  private async read(ctx: PageSettingsContext, page: string): Promise<Read> {
    const path = normalisePath(page);
    let html: Read["html"] = null;
    for (const file of htmlFilesOf(page, ctx.pagesDir).filter(ctx.editable)) {
      const bytes = await ctx.store.read(ctx.branch, file);
      const text = bytes && utf8(bytes);
      if (bytes && text) {
        html = { file, text, bytes };
        break;
      }
    }
    if (!html && !ctx.built) throw new HttpError(404, `No page at ${path}.`);
    const built = ctx.built;
    const head: Head = html ? readHead(html.text) : { label: built!.label ?? "", title: built!.title === built!.path ? "" : built!.title, description: built!.description ?? "", image: built!.image ?? "" };
    if (!html) {
      const key = `${ctx.branch}\u0000${path}`;
      const waiting = (this.pending.get(key) ?? []).filter((p) => p.until > Date.now() && head[p.key] !== p.value);
      if (waiting.length) this.pending.set(key, waiting);
      else this.pending.delete(key);
      for (const p of waiting) head[p.key] = p.value;
    }
    const file = settingsFile(ctx.root, path);
    let settings: Read["settings"] = null;
    if (file) {
      const bytes = await ctx.store.read(ctx.branch, file);
      const text = bytes ? utf8(bytes) : null;
      const parsed = text === null ? null : parsePageFile(text);
      settings = { file, text, bytes, parsed: parsed && typeof parsed !== "string" ? parsed : null, ...(typeof parsed === "string" ? { broken: parsed } : bytes && text === null ? { broken: "it isn’t UTF-8" } : {}) };
    }
    const held = settings?.parsed ?? null;
    const record: Record<string, unknown> = {};
    for (const key of STANDARD) {
      const own = held?.values[key];
      record[key] = typeof own === "string" ? own : head[key];
    }
    for (const [key, value] of Object.entries(held?.values ?? {})) if (!(key in record)) record[key] = value;
    const specs: Record<string, FieldSpecLike> = { ...SPECS };
    // A file may say more about one of the four (a clearer description), never retype it.
    for (const [key, spec] of Object.entries(held?.fields ?? {})) specs[key] = key in SPECS ? { ...SPECS[key as StandardKey], ...(spec.label ? { label: spec.label } : {}), ...(spec.description ? { description: spec.description } : {}) } : spec;
    const fields = typedFields(record, specs).map((f) => (f.path === "description" ? { ...f, long: true } : f.path === "image" && f.kind === "text" ? { ...f, kind: "image" as const } : f.path.split(".")[0]! in SPECS ? f : { ...f, group: ADDED }));
    return { path, html, head, settings, record, specs, fields, version: versionOf(html ? html.text : JSON.stringify(head), settings?.text ?? null) };
  }

  /** A page's settings as the editor shows them. */
  async view(ctx: PageSettingsContext, page: string): Promise<EntryView> {
    const at = await this.read(ctx, page);
    const name = String(at.record.label || at.record.title || at.path);
    return {
      id: pageSettingsId(at.path),
      itemKind: "entry",
      title: name,
      file: at.settings?.parsed ? at.settings.file : (at.html?.file ?? at.settings?.file ?? at.path),
      path: at.path,
      version: at.version,
      doc: { kind: "json", fields: at.fields },
      ...(at.settings?.broken ? { readOnly: `Its settings file (${at.settings.file}) can’t be read: ${at.settings.broken}. Fix the file, or ask an agent to.` } : {}),
    };
  }

  /** A save: the files it changes, and what it couldn't write and hands to an agent. */
  async edit(ctx: PageSettingsContext, page: string, version: string, next: EntryField[]): Promise<{ changes: StoreChange[]; message: string; asks: PageAsk[] }> {
    const at = await this.read(ctx, page);
    if (at.settings?.broken) throw new HttpError(422, `Its settings file can’t be read: ${at.settings.broken}.`);
    if (at.version !== version) throw new HttpError(409, "Someone saved this since you opened it. Load their version, then make your change again.");
    const { data, changed } = applyTypedFields(at.record, at.fields, next);
    const held = at.settings?.parsed ?? null;
    const inFile = (key: string) => !!held && (key in held.values || (key in held.fields && !(key in SPECS)));
    const fileKeys = changed.filter((p) => inFile(p.split(".")[0]!));
    const headKeys = changed.filter((p) => !inFile(p.split(".")[0]!)) as StandardKey[];
    const changes: StoreChange[] = [];
    const asks: PageAsk[] = [];
    // The settings file's values after this save; written at the end, when they changed.
    let values: Record<string, unknown> | null = null;
    for (const p of fileKeys) {
      values ??= { ...held!.values };
      const key = p.split(".")[0]!;
      if (data[key] === undefined) delete values[key];
      else values[key] = data[key];
    }
    if (headKeys.length > 0) {
      const want = Object.fromEntries(headKeys.map((k) => [k, String(data[k] ?? "").replace(/\s+/g, " ").trim()])) as Partial<Head>;
      if (want.title === "") throw new HttpError(400, "A page needs a title.");
      if (at.html) {
        const text = writeHead(at.html.text, want);
        if (text === null) throw new HttpError(422, `${at.html.file} has no <head> to keep these in. Ask an agent to add one.`);
        if (text !== at.html.text) changes.push({ path: at.html.file, content: new TextEncoder().encode(text), was: at.html.bytes });
      } else {
        // A built page: its route file, where one literal says the old value.
        const name = at.path.replace(/^\/+|\/+$/g, "");
        const routes = (await ctx.store.tree(ctx.branch, "")).filter((f) => TEMPLATE.test(f) && ctx.editable(f) && !SKIPPED.test(f) && isRouteOf(f, name)).slice(0, 4);
        const texts = new Map<string, { text: string; bytes: Uint8Array }>();
        for (const file of routes) {
          const bytes = await ctx.store.read(ctx.branch, file);
          const text = bytes && utf8(bytes);
          if (bytes && text) texts.set(file, { text, bytes });
        }
        const handed: { key: StandardKey; value: string }[] = [];
        for (const key of headKeys) {
          const value = want[key]!;
          let done = false;
          const holders = [...texts].filter(([, t]) => replaceLiteral(t.text, at.head[key], value) !== "missing");
          if (holders.length === 1) {
            const [file, t] = holders[0]!;
            const text = replaceLiteral(t.text, at.head[key], value);
            if (text !== "ambiguous" && text !== "unsafe" && text !== "missing") {
              texts.set(file, { text, bytes: t.bytes });
              done = true;
            }
          }
          // Its name in Outboard is Outboard's alone: no page has to show it, so the settings file can hold it.
          if (!done && key === "label" && at.settings && (held || !at.settings.bytes)) {
            values ??= { ...(held?.values ?? {}) };
            values.label = value;
            done = true;
          }
          if (!done) asks.push({ key, label: SPECS[key].label!, value });
          handed.push({ key, value });
        }
        for (const [file, t] of texts) {
          const text = new TextEncoder().encode(t.text);
          if (text.length !== t.bytes.length || text.some((b, i) => b !== t.bytes[i])) changes.push({ path: file, content: text, was: t.bytes });
        }
        const key = `${ctx.branch}\u0000${at.path}`;
        const until = Date.now() + PENDING_MS;
        this.pending.set(key, [...(this.pending.get(key) ?? []).filter((p) => !handed.some((h) => h.key === p.key)), ...handed.map((h) => ({ ...h, until }))]);
        if (this.pending.size > 500) this.pending.delete(this.pending.keys().next().value!);
      }
    }
    if (values) changes.push({ path: at.settings!.file, content: new TextEncoder().encode(pageFileText(held ?? { raw: {}, fields: {}, values: {} }, values)), ...(at.settings!.bytes ? { was: at.settings!.bytes } : {}) });
    const labels = changed.map((p) => at.fields.find((f) => f.path === p)?.label ?? p);
    return { changes, message: `Edit ${at.path}’s settings${labels.length === 1 ? ` · ${labels[0]}` : ""}`, asks };
  }
}

/** Each page's name in Outboard as its settings file says it, by path: for the lists, where a built page's head can't say it. */
export async function fileLabels(store: RepoStore, branch: string, root: string): Promise<Map<string, string>> {
  const dir = `${root.replace(/^\/+|\/+$/g, "")}/${PAGES_DIR}`;
  const out = new Map<string, string>();
  const files = (await store.tree(branch, dir).catch(() => [])).filter((f) => f.endsWith(".json")).slice(0, 2000);
  if (files.length === 0) return out;
  await store.prefetch?.(branch, files);
  for (const file of files) {
    const bytes = await store.read(branch, file);
    const text = bytes && utf8(bytes);
    const parsed = text ? parsePageFile(text) : null;
    const label = parsed && typeof parsed !== "string" && typeof parsed.values.label === "string" ? parsed.values.label.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    if (!label) continue;
    const name = file.slice(dir.length + 1, -".json".length);
    out.set(name === "index" ? "/" : `/${name}`, label);
  }
  return out;
}

// -- on a page that has content -----------------------------------------

/** How a page's settings are named among its content's fields. */
export const PAGE_FIELD = "@page/";
const OWN_IMAGE = /^(?:og|social|share)?[-_]?image$/i;

/** An entry's view with its page's settings first: one editor for a page that has content.
 *  What the entry's own fields already say (its title, its description, a share picture) isn't asked twice. */
export function withPageFields(entry: EntryView, page: EntryView): EntryView {
  if ((entry.doc.kind !== "markdown" && entry.doc.kind !== "json") || page.doc.kind !== "json" || page.readOnly) return entry;
  const own = entry.doc.fields;
  const has = (key: string) => own.some((f) => (key === "image" ? OWN_IMAGE.test(f.path) : f.path === key));
  const settings = page.doc.fields.filter((f) => f.path === "label" || !(f.path in SPECS) || !has(f.path));
  if (settings.length === 0) return entry;
  const fields: EntryField[] = [...settings.map((f) => ({ ...f, path: `${PAGE_FIELD}${f.path}`, group: f.group ?? "Page settings" })), ...own.map((f, i) => (i === 0 ? { ...f, group: "Content" } : f))];
  return { ...entry, version: `${entry.version}.${page.version}`, doc: { ...entry.doc, fields } };
}

/** A saved doc's fields apart again: the page's settings, and the entry's own. */
export function splitPageFields(fields: EntryField[]): { page: EntryField[]; own: EntryField[] } {
  const strip = ({ group: _group, ...f }: EntryField) => f;
  return { page: fields.filter((f) => f.path.startsWith(PAGE_FIELD)).map((f) => strip({ ...f, path: f.path.slice(PAGE_FIELD.length) })), own: fields.filter((f) => !f.path.startsWith(PAGE_FIELD)).map((f) => (f.group === "Content" ? strip(f) : f)) };
}

/** What a save asks an agent, in words: the values Outboard couldn't write into the page's own code. */
export function askText(path: string, asks: PageAsk[], root: string): string {
  const file = settingsFile(root, path);
  return [
    `Page settings for ${path}: ${asks.map((a) => (a.value === "" ? `clear its ${a.label.toLowerCase()}` : `set its ${a.label.toLowerCase()} to “${a.value}”`)).join("; ")}.`,
    `Outboard couldn’t find ${asks.length === 1 ? "this" : "these"} in the page’s own file.${file ? ` Where it fits the site, keep ${asks.length === 1 ? "it" : "them"} in the page’s settings file (${file}) and have the page read ${asks.length === 1 ? "it" : "them"} from there, so the next change saves at once.` : ""}`,
  ].join(" ");
}
