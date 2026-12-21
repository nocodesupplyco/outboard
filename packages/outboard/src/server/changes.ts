// A release's changes in plain language (contracts §7): the release
// view lists every change, grouped into content and code. Content is the corpus: each changed entry is walked
// field by field — blocks matched by id, text runs read as text —
// so a change reads "Hero section · Subtitle: ‘…’ → ‘…’", never as JSON.
// Code is every other file, named for what it is to a person ("Careers",
// "Styles") and put in the group a reviewer reads it in, with its line counts. Outboard's own files (threads,
// the release record) are the conversation, counted apart.

import { pageBlocks, pageWordChanges } from "./markup.js";
import { parse as parseYaml } from "yaml";
import type { ChangedFile, RepoStore, StoreLogEntry } from "./store.js";
import type { CodeChange, ContentChange, DiffItem, Release, ReleaseChanges } from "./types.js";
import { keptPath } from "./own.js";

export type { CodeChange, ContentChange, DiffItem, ReleaseChanges } from "./types.js";

export interface ChangesInput {
  store: RepoStore;
  release: Release;
  base: string;
  /** Outboard's directory, repo-relative (its files are the conversation). */
  outboardRoot: string;
  /** The corpus directory, repo-relative, or null without one. */
  corpusPath: string | null;
  /** The page that shows an entry, when one does. */
  pageOf?: (entry: string) => string | undefined;
  /** An entry's display title, when the index knows it. */
  titleOf?: (entry: string) => string | undefined;
  /** Only commits that name this thread (`#n`) — a thread's own changes. */
  thread?: number;
  /** A static site's pages folder, repo-relative: a page's path is its place there. */
  pagesDir?: string;
}

const dec = new TextDecoder();
const under = (path: string, dir: string | null) => dir !== null && (dir === "" || path === dir || path.startsWith(`${dir}/`));

/** `#3` in "Claude: hero subtitle (#3)" — the threads a commit says it answers. */
export function threadRefs(subject: string): number[] {
  return [...new Set([...subject.matchAll(/#([1-9][0-9]{0,8})\b/g)].map((m) => Number(m[1])))];
}

export async function releaseChanges(input: ChangesInput): Promise<ReleaseChanges> {
  const { store, release, base } = input;
  const head = release.branch;
  const [files, log, mergeBase] = await Promise.all([store.changes(base, head), store.log(base, head), store.mergeBase(base, head)]);
  const commits = input.thread === undefined ? log : log.filter((c) => threadRefs(c.subject).includes(input.thread!));
  const touched = new Set(commits.flatMap((c) => c.paths));
  const relevant = files.filter((f) => !keptPath(input.outboardRoot, f.path) && (input.thread === undefined || touched.has(f.path)));

  const byFile = new Map<string, StoreLogEntry[]>();
  for (const c of commits) for (const p of c.paths) byFile.set(p, [...(byFile.get(p) ?? []), c]);
  const who = (file: string) => [...new Set((byFile.get(file) ?? []).map((c) => c.author.name))];
  const refs = (file: string) => [...new Set((byFile.get(file) ?? []).flatMap((c) => threadRefs(c.subject)))].sort((a, b) => a - b);

  const content: ContentChange[] = [];
  const code: CodeChange[] = [];
  for (const f of relevant) {
    const before = f.status === "added" ? null : await store.read(mergeBase, f.path);
    const after = f.status === "deleted" ? null : await store.read(head, f.path);
    if (input.corpusPath !== null && under(f.path, input.corpusPath)) {
      const rel = input.corpusPath === "" ? f.path : f.path.slice(input.corpusPath.length + 1);
      const c = describeContent(rel, before && dec.decode(before), after && dec.decode(after), input);
      content.push({ ...c, file: f.path, status: f.status, threads: refs(f.path), by: who(f.path) });
    } else {
      const label = codeLabel(f.path, input.pagesDir);
      // A picture has a size, not lines.
      const picture = label.group === "media";
      const counts = picture ? { added: 0, removed: 0, bytes: (after ?? before)?.length ?? 0 } : lineCounts(before, after);
      // An entry of the site's own content is named by its title.
      if (label.group === "content" && /\.(md|mdx|markdown)$/.test(f.path)) label.label = str(parseMarkdown(dec.decode(after ?? before ?? new Uint8Array())).title) ?? label.label;
      // A page's HTML holds its words on a site without a corpus:
      // they read as content, and the file as code only if its markup changed.
      if (/\.html?$/i.test(f.path)) {
        const words = pageWordChanges(before && dec.decode(before), after && dec.decode(after));
        if (words.items.length > 0) {
          const title = (pageBlocks(dec.decode(after ?? before ?? new Uint8Array())).find((b) => b.label === "Page title")?.text.split(/\s[·|–—-]\s/)[0] ?? "").trim() || label.label;
          content.push({ file: f.path, entry: null, title, kind: "page", status: f.status, ...(label.path ? { path: label.path } : {}), items: words.items, threads: refs(f.path), by: who(f.path) });
        }
        if (!words.markup && words.items.length > 0) continue;
      }
      const { label: name, ...what } = label;
      code.push({ file: f.path, label: name, ...what, status: f.status, ...counts, subjects: (byFile.get(f.path) ?? []).map((c) => c.subject), threads: refs(f.path), by: who(f.path) });
    }
  }
  return {
    release,
    base,
    content,
    code,
    commits: commits.map((c) => ({ subject: c.subject, by: c.author.name, at: c.at, threads: threadRefs(c.subject) })),
  };
}

// ---------------------------------------------------------------------------
// Content

/** `pages/pricing/content.json` → `pages/pricing`; `blog/a.md` → `blog/a`. */
export function entryIdOf(rel: string): string {
  return rel.replace(/\/content\.json$/, "").replace(/\.(json|md|mdx|markdown)$/, "");
}

function describeContent(rel: string, before: string | null, after: string | null, input: ChangesInput): Omit<ContentChange, "file" | "status" | "threads" | "by"> {
  const entry = entryIdOf(rel);
  const top = rel.split("/")[0] ?? "";
  const kind: ContentChange["kind"] = /^claims\//.test(rel) ? "claims" : rel === "assets/assets.json" ? "assets" : top === "globals" ? "global" : top === "pages" ? "page" : /\.(json|md|mdx|markdown)$/.test(rel) ? "entry" : "other";
  const md = /\.(md|mdx|markdown)$/.test(rel);
  const parse = (text: string | null): unknown => {
    if (text === null) return null;
    if (md) return parseMarkdown(text);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  const a = parse(before);
  const b = parse(after);
  const items: DiffItem[] = [];
  if (kind === "other" && !/\.(json|md|mdx|markdown)$/.test(rel)) {
    // An asset file or anything else that isn't text to read.
    items.push({ label: rel.startsWith("assets/") ? "Image file" : "File", change: before === null ? "added" : after === null ? "removed" : "changed" });
  } else diffValue(a, b, [], items, kind, !md && typeof b === "object" && b !== null ? [] : null);
  const title = input.titleOf?.(entry) ?? titleFrom(b ?? a, kind, rel);
  const path = input.pageOf?.(entry) ?? pagePathFrom(b ?? a);
  return { entry: kind === "other" ? null : entry, title, kind, ...(path ? { path } : {}), items };
}

function parseMarkdown(text: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  let front: unknown = {};
  if (m) {
    try {
      front = parseYaml(m[1]!) ?? {};
    } catch {
      front = {};
    }
  }
  const body = (m ? m[2]! : text).trim();
  return { ...(typeof front === "object" && front !== null ? (front as Record<string, unknown>) : {}), body };
}

function titleFrom(doc: unknown, kind: ContentChange["kind"], rel: string): string {
  if (kind === "claims") return "Claims";
  if (kind === "assets") return "Assets";
  const r = record(doc);
  const meta = record(r?.meta);
  const t = str(meta?.title) ?? str(r?.title) ?? str(r?.name) ?? str(r?.label);
  if (t) return t;
  const leaf = entryIdOf(rel).split("/").pop() ?? rel;
  return cap(leaf.replace(/[-_.]+/g, " "));
}

function pagePathFrom(doc: unknown): string | undefined {
  const meta = record(record(doc)?.meta);
  const url = str(meta?.canonicalUrl) ?? str(record(doc)?.path) ?? str(record(doc)?.slug);
  return url?.startsWith("/") ? url : undefined;
}

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  subtitle: "Subtitle",
  description: "Description",
  content: "Text",
  body: "Body",
  label: "Label",
  statement: "Statement",
  value: "Value",
  alt: "Alt text",
  href: "Link",
  name: "Name",
  summary: "Summary",
  eyebrow: "Eyebrow",
  caption: "Caption",
  quote: "Quote",
  question: "Question",
  answer: "Answer",
};
const SKIP = new Set(["$schema", "id"]);

/** A thing in a list: a block, a claim, an item — what a person would call it. */
function nameOf(node: Record<string, unknown>, kind: ContentChange["kind"]): string {
  if (kind === "claims" && str(node.statement)) return `Claim “${trim(str(node.statement)!)}”`;
  const type = str(node.type);
  const role = str(node.role);
  const title = str(node.title) ?? str(node.label) ?? str(node.name) ?? str(node.question);
  if (role && type) return `${cap(role)} ${type}`;
  if (type && title) return `${cap(type)} “${trim(title, 40)}”`;
  if (title) return `“${trim(title, 40)}”`;
  if (type) return cap(type);
  return str(node.id) ?? "Item";
}

function fieldLabel(key: string, _parent: string[]): string {
  return FIELD_LABELS[key] ?? cap(key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").toLowerCase());
}

/** Text runs (`[{ t: "…" }, …]`) read as their text. */
function asText(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v) && v.length > 0 && v.every((r) => typeof r === "object" && r !== null && typeof (r as { t?: unknown }).t === "string")) return v.map((r) => (r as { t: string }).t).join("");
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v.join(", ");
  return null;
}

/** Every text a node carries, for "Added … : ‘…’". */
function textOfNode(v: unknown, out: string[] = []): string[] {
  const t = asText(v);
  if (t !== null) {
    if (t.trim()) out.push(t.trim());
    return out;
  }
  if (Array.isArray(v)) for (const x of v) textOfNode(x, out);
  else if (typeof v === "object" && v !== null) for (const [k, x] of Object.entries(v)) if (!SKIP.has(k) && !/^(type|role|intent|kind|claimRef|assetRef|marks|href|src)$/.test(k)) textOfNode(x, out);
  return out;
}

/** `ref`: the steps to this value in a JSON entry — `k:<key>`,
 *  `id:<block id>`, `i:<index>`, and `order` for a list's order — or null
 *  where a change can't be put back on its own (Markdown, the whole entry). */
function diffValue(a: unknown, b: unknown, path: string[], out: DiffItem[], kind: ContentChange["kind"], ref: string[] | null): void {
  const label = path.length > 0 ? path.join(" · ") : "Entry";
  const part = (steps: string[] | null) => (steps && steps.length > 0 ? { part: JSON.stringify(steps) } : {});
  if (a === null && b === null) return;
  if (a === null || a === undefined) {
    if (path.length === 0) {
      out.push({ label: kind === "page" ? "New page" : "New entry", change: "added", after: trim(textOfNode(b).slice(0, 3).join(" — "), 240) });
      return;
    }
    out.push({ label, change: "added", after: trim(textOfNode(b).join(" — "), 240), ...part(ref) });
    return;
  }
  if (b === null || b === undefined) {
    out.push({ label: path.length === 0 ? (kind === "page" ? "Page removed" : "Entry removed") : label, change: "removed", before: trim(textOfNode(a).join(" — "), 240), ...part(ref) });
    return;
  }
  const ta = asText(a);
  const tb = asText(b);
  if (ta !== null && tb !== null) {
    if (ta !== tb) out.push({ label, change: "changed", before: ta, after: tb, ...part(ref) });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const keyed = (xs: unknown[]) => xs.every((x) => typeof record(x)?.id === "string");
    if (keyed(a) && keyed(b)) {
      const ia = new Map(a.map((x) => [record(x)!.id as string, record(x)!]));
      const ib = new Map(b.map((x) => [record(x)!.id as string, record(x)!]));
      const at = (id: string) => (ref ? [...ref, `id:${id}`] : null);
      for (const [id, nb] of ib) diffValue(ia.get(id) ?? null, nb, [...path, nameOf(nb, kind)], out, kind, at(id));
      for (const [id, na] of ia) if (!ib.has(id)) diffValue(na, null, [...path, nameOf(na, kind)], out, kind, at(id));
      const orderA = [...ia.keys()].filter((k) => ib.has(k));
      const orderB = [...ib.keys()].filter((k) => ia.has(k));
      if (orderA.join("\0") !== orderB.join("\0")) out.push({ label: `${path.length ? `${label} · ` : ""}Order`, change: "changed", before: orderA.map((k) => nameOf(ia.get(k)!, kind)).join(", "), after: orderB.map((k) => nameOf(ib.get(k)!, kind)).join(", "), ...part(ref && [...ref, "order"]) });
      return;
    }
    const n = Math.max(a.length, b.length);
    // A list without ids is put back by place while its length holds; grown or shrunk, as a whole.
    const same = a.length === b.length;
    for (let i = 0; i < n; i++) {
      const x = a[i] ?? null;
      const y = b[i] ?? null;
      const name = record(y ?? x) ? nameOf(record(y ?? x)!, kind) : `Item ${i + 1}`;
      diffValue(x, y, [...path, name], out, kind, ref && (same ? [...ref, `i:${i}`] : ref));
    }
    return;
  }
  const ra = record(a);
  const rb = record(b);
  if (ra && rb) {
    const keys = [...new Set([...Object.keys(ra), ...Object.keys(rb)])].filter((k) => !SKIP.has(k));
    for (const k of keys) {
      if (JSON.stringify(ra[k]) === JSON.stringify(rb[k])) continue;
      if (k === "meta" && path.length === 0 && record(ra[k]) && record(rb[k])) {
        // A page's own fields read as the page's: "Page title", "Page description".
        const ma = record(ra[k])!;
        const mb = record(rb[k])!;
        for (const mk of [...new Set([...Object.keys(ma), ...Object.keys(mb)])]) {
          if (JSON.stringify(ma[mk]) === JSON.stringify(mb[mk])) continue;
          diffValue(ma[mk] ?? null, mb[mk] ?? null, [`Page ${fieldLabel(mk, []).toLowerCase()}`], out, kind, ref && [...ref, "k:meta", `k:${mk}`]);
        }
        continue;
      }
      const nested = k === "blocks" || k === "items" || k === "claims" || k === "assets" || k === "entries";
      diffValue(ra[k] ?? null, rb[k] ?? null, nested ? path : [...path, fieldLabel(k, path)], out, kind, ref && [...ref, `k:${k}`]);
    }
    return;
  }
  out.push({ label, change: "changed", before: trim(JSON.stringify(a), 240), after: trim(JSON.stringify(b), 240), ...part(ref) });
}

// ---------------------------------------------------------------------------
// One change put back

/** The parts a JSON entry's changes name, as the release view lists them. */
export function changedParts(before: string | null, after: string): Set<string> {
  const items: DiffItem[] = [];
  let a: unknown = null;
  let b: unknown;
  try {
    a = before === null ? null : JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return new Set();
  }
  if (typeof b !== "object" || b === null) return new Set();
  diffValue(a, b, [], items, "entry", []);
  return new Set(items.flatMap((i) => (i.part ? [i.part] : [])));
}

/** The entry's text with one change put back as the live site had it,
 *  everything else as the release has it; null when that change isn't
 *  there any more. Written as the file was (its indent, its last newline),
 *  and as the live site's own text when nothing else is left. */
export function revertPart(before: string | null, after: string, part: string): string | null {
  if (!changedParts(before, after).has(part)) return null;
  const steps = JSON.parse(part) as string[];
  const a: unknown = before === null ? undefined : JSON.parse(before);
  const next = putBack(a, JSON.parse(after) as unknown, steps);
  if (before !== null && JSON.stringify(next) === JSON.stringify(a)) return before;
  const indent = /^[ \t]+(?=")/m.exec(after)?.[0] ?? "  ";
  return `${JSON.stringify(next, null, indent)}${after.endsWith("\n") ? "\n" : ""}`;
}

const idOf = (x: unknown): string | undefined => {
  const id = record(x)?.id;
  return typeof id === "string" ? id : undefined;
};

/** `b` with the value at `steps` as `a` has it (undefined: not there). */
function putBack(a: unknown, b: unknown, steps: string[]): unknown {
  if (steps.length === 0) return a === undefined ? undefined : structuredClone(a);
  const [step, ...rest] = steps as [string, ...string[]];
  if (step === "order") {
    // The shared blocks in the live site's order, in the places shared blocks hold; new ones stay where they are.
    if (!Array.isArray(a) || !Array.isArray(b)) return b;
    const ours = new Map(b.map((x) => [idOf(x), x]));
    const order = a.map(idOf).filter((id) => id !== undefined && ours.has(id));
    const shared = new Set(order);
    let j = 0;
    return b.map((x) => (shared.has(idOf(x)) ? ours.get(order[j++]) : x));
  }
  if (step.startsWith("k:")) {
    const key = step.slice(2);
    const ra = record(a);
    const rb = record(b) ?? {};
    const value = putBack(ra && Object.hasOwn(ra, key) ? ra[key] : undefined, Object.hasOwn(rb, key) ? rb[key] : undefined, rest);
    if (value === undefined) {
      const { [key]: _, ...kept } = rb;
      return kept;
    }
    if (Object.hasOwn(rb, key) || !ra) return { ...rb, [key]: value };
    // A field put back sits where the live site had it among the fields.
    const order = Object.keys(ra);
    const at = order.indexOf(key);
    const entries = Object.entries(rb);
    const after = order.slice(0, at).reverse().find((k) => Object.hasOwn(rb, k));
    const i = after === undefined ? 0 : entries.findIndex(([k]) => k === after) + 1;
    entries.splice(i, 0, [key, value]);
    return Object.fromEntries(entries);
  }
  if (step.startsWith("id:")) {
    const id = step.slice(3);
    const la = Array.isArray(a) ? a : [];
    const lb = Array.isArray(b) ? [...b] : [];
    const ib = lb.findIndex((x) => idOf(x) === id);
    const value = putBack(la.find((x) => idOf(x) === id), ib >= 0 ? lb[ib] : undefined, rest);
    if (ib >= 0) {
      if (value === undefined) lb.splice(ib, 1);
      else lb[ib] = value;
      return lb;
    }
    if (value === undefined) return lb;
    // A removed block comes back after the one it followed, else before the one it preceded.
    const ia = la.findIndex((x) => idOf(x) === id);
    const prev = la.slice(0, ia).reverse().map(idOf).find((p) => lb.some((x) => idOf(x) === p));
    const next = la.slice(ia + 1).map(idOf).find((p) => lb.some((x) => idOf(x) === p));
    const i = prev !== undefined ? lb.findIndex((x) => idOf(x) === prev) + 1 : next !== undefined ? lb.findIndex((x) => idOf(x) === next) : lb.length;
    lb.splice(i, 0, value);
    return lb;
  }
  if (step.startsWith("i:")) {
    const i = Number(step.slice(2));
    const lb = Array.isArray(b) ? [...b] : [];
    lb[i] = putBack(Array.isArray(a) ? a[i] : undefined, lb[i], rest) ?? null;
    return lb;
  }
  return b;
}

// ---------------------------------------------------------------------------
// Code

export interface CodeLabel {
  label: string;
  note?: string;
  path?: string;
  group: CodeChange["group"];
  collection?: string;
  url?: string;
}

/** "/redesign/first-loaf" → "First loaf"; "/" → "Home". */
function pageName(route: string): string {
  const leaf = route.split("/").filter(Boolean).pop();
  return leaf ? words(leaf) : "Home";
}
const words = (stem: string) => cap(stem.replace(/[-_.]+/g, " ").trim());
const IMAGE = /\.(png|jpe?g|webp|gif|svg|avif|ico|mp4|webm|mov|pdf)$/i;

/** What a file is to a person, and which group of the review it sits in.
 *  Pages name themselves by their address's last word; the rest by their file's name, never its path. */
export function codeLabel(file: string, pagesDir?: string): CodeLabel {
  const base = file.split("/").pop() ?? file;
  const stem = base.replace(/\.[^.]+$/, "");
  // A static site's page: its path is its place in the pages folder.
  const dir = (pagesDir ?? "").replace(/^\.?\/+|\/+$/g, "").replace(/^\.$/, "");
  const inPages = pagesDir !== undefined && (dir === "" || file.startsWith(`${dir}/`));
  if (inPages && /\.html?$/i.test(file)) {
    const rel = (dir === "" ? file : file.slice(dir.length + 1)).replace(/\.html?$/i, "");
    const route = `/${rel.replace(/(^|\/)index$/, "")}`.replace(/\/$/, "") || "/";
    return { label: pageName(route), path: route, group: "page" };
  }
  const page = /(?:^|\/)src\/pages\/(.+)\.(astro|md|mdx|html|tsx?|jsx?)$/.exec(file) ?? /(?:^|\/)(?:app|pages)\/(.+)\/page\.(tsx|jsx|ts|js)$/.exec(file);
  if (page) {
    const route = `/${page[1]!}`.replace(/\/index$/, "") || "/";
    // One file that draws many pages: named for the folder they sit in.
    if (/\[/.test(route)) {
      const parent = route.split("/").filter((s) => s && !s.includes("[")).pop();
      return { label: parent ? `${words(parent)} pages` : "Pages", note: `One layout for ${route}`, group: "page" };
    }
    return { label: pageName(route), path: route, group: "page" };
  }
  const html = /(?:^|\/)([^/]+)\.html$/.exec(file);
  if (html) {
    const route = (html[1] === "index" ? `/${file.replace(/(?:^|\/)index\.html$/, "").split("/").slice(1).join("/")}` : `/${html[1]}`) || "/";
    return { label: pageName(route), path: route, group: "page" };
  }
  if (IMAGE.test(base)) {
    // Where the site serves it: its place under the public folder, or the pages folder.
    const pub = /(?:^|\/)public\/(.+)$/.exec(file);
    const url = pub ? `/${pub[1]!}` : inPages ? `/${dir === "" ? file : file.slice(dir.length + 1)}` : undefined;
    // An uploader's ids ahead of the name say nothing to a person.
    return { label: base.replace(/^(?:[0-9a-f]{16,}[_-])+/i, ""), group: "media", ...(url ? { url } : {}) };
  }
  // "Styles", not "Styles styles", when the file's name says only that.
  if (/\.(css|scss|sass|less)$/.test(base)) return /^(style|styles|stylesheet)$/i.test(stem) ? { label: "Styles", group: "style" } : { label: words(stem), note: "Styles", group: "style" };
  if (/\.(woff2?|ttf|otf)$/i.test(base)) return { label: base, note: "Font", group: "style" };
  if (/(^|\/)(components|layouts)\//.test(file)) return { label: stem, note: /layouts\//.test(file) ? "Layout" : "Component", group: "component" };
  // The site's own content: a folder of entries under `content/`.
  const entry = /(?:^|\/)content\/([^/]+)\/(?:.+\/)?[^/]+\.(md|mdx|markdown|json|ya?ml)$/.exec(file);
  if (entry) return { label: words(stem), note: words(entry[1]!), group: "content", collection: entry[1]! };
  if (/^(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(base) || /\.tgz$/.test(base)) return { label: "Packages", note: base, group: "code" };
  if (/\.(md|mdx|markdown|txt)$/i.test(base)) return { label: words(stem), note: "Notes", group: "code" };
  if (/\.config\.[cm]?[jt]s$|^(tsconfig.*|wrangler|outboard|vercel|netlify)\.(jsonc?|toml)$|^\.[^/]+$/.test(base)) return { label: base, note: "Setup", group: "code" };
  return { label: base, note: /\.[cm]?[jt]sx?$/.test(base) ? "Script" : "File", group: "code" };
}

/** Lines added and removed between two texts (an LCS over lines, bounded). */
export function lineCounts(before: Uint8Array | null, after: Uint8Array | null): { added: number; removed: number } {
  const a = before ? dec.decode(before).split("\n") : [];
  const b = after ? dec.decode(after).split("\n") : [];
  if (a.length === 0) return { added: b.length, removed: 0 };
  if (b.length === 0) return { added: 0, removed: a.length };
  // Trim the common head and tail, then an LCS on what is left (capped).
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  if (x.length * y.length > 4_000_000) return { added: y.length, removed: x.length };
  const prev = new Uint32Array(y.length + 1);
  const cur = new Uint32Array(y.length + 1);
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    prev.set(cur);
  }
  const common = prev[y.length]!;
  return { added: y.length - common, removed: x.length - common };
}

// ---------------------------------------------------------------------------

function record(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}
function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function trim(s: string, max = 60): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
