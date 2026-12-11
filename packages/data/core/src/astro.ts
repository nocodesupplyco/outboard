import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LiveLoader, Loader, LoaderContext } from "astro/loaders";
import { GLOBALS_PREFIX } from "@nocodesupplyco/outboard-schema";
import { resolveClaimTokens, resolveClaimsDeep } from "./claims.js";
import { type OutboardData, openData } from "./data.js";
import { type RootOptions, corpusRoot } from "./root.js";
import { scopedCorpus } from "./scope.js";

/**
 * The framework-native binding: an Astro content-layer loader over
 * an Outboard corpus. One collection per call —
 *
 *   // src/content.config.ts
 *   import { defineCollection } from "astro:content";
 *   import { outboardLoader } from "@nocodesupplyco/outboard-data/astro";
 *   export const collections = {
 *     pages: defineCollection({ loader: outboardLoader({ collection: "pages" }) }),
 *     posts: defineCollection({ loader: outboardLoader({ collection: "posts" }) }),
 *     globals: defineCollection({ loader: outboardLoader({ collection: "globals" }) }),
 *   };
 *
 * Entry ids are the slug within the collection (`pricing`, `hello-world`);
 * the corpus id is `<collection>/<id>`, which is what `field()` takes.
 * A page stores its content doc as `data`; a Markdown entry stores its
 * frontmatter as `data`, its Markdown as `body`, and the HTML Astro's
 * Markdown pipeline renders as `rendered` (so `render(entry)` works); a
 * JSON entry stores its fields. `globals` is the corpus's globals (and its
 * navigations by id). Claims cited with `@claim.x` (or `{ "claimRef" }`)
 * resolve at build time unless `resolveClaims: false`. In dev the loader
 * watches the corpus and reloads the collection when a file changes.
 */
export interface OutboardLoaderOptions extends RootOptions {
  /** `pages`, a `collections/<name>` directory's name, or `globals`. */
  collection: string;
  /** Resolve claim citations in data and Markdown; default true. */
  resolveClaims?: boolean;
  /** The URL asset files are served under; default "/_outboard/assets". */
  assetBase?: string;
}

export function outboardLoader(options: OutboardLoaderOptions): Loader {
  const resolveClaims = options.resolveClaims !== false;
  return {
    name: "outboard",
    async load(ctx: LoaderContext): Promise<void> {
      const root = resolve(corpusRoot(options));
      const siteRoot = fileURLToPath(ctx.config.root);
      const sync = async (): Promise<void> => {
        const data = openData({ root, ...(options.assetBase !== undefined ? { assetBase: options.assetBase } : {}) });
        for (const problem of data.problems) ctx.logger.warn(`${problem.file}: ${problem.message}`);
        const seen = new Set<string>();
        for (const item of itemsOf(data, options.collection)) {
          seen.add(item.id);
          const abs = join(root, item.file);
          const raw = resolveClaims ? resolveClaimsDeep(item.data, (id) => data.claimValue(id)) : item.data;
          const body = item.body === undefined ? undefined : resolveClaims ? resolveClaimTokens(item.body, (id) => data.claimValue(id)) : item.body;
          const digest = ctx.generateDigest(JSON.stringify({ raw, body }));
          if (ctx.store.get(item.id)?.digest === digest) continue;
          const parsed = await ctx.parseData({ id: item.id, data: raw, filePath: abs });
          ctx.store.set({
            id: item.id,
            data: parsed,
            digest,
            filePath: relative(siteRoot, abs).split("\\").join("/"),
            ...(body !== undefined ? { body: item.body!, rendered: await ctx.renderMarkdown(body, { fileURL: pathToFileURL(abs) }) } : {}),
          });
        }
        for (const id of ctx.store.keys()) if (!seen.has(id)) ctx.store.delete(id);
      };
      await sync();
      const watcher = ctx.watcher;
      if (watcher) {
        watcher.add(root);
        const onChange = (path: string): void => {
          const abs = resolve(path);
          if (abs !== root && !abs.startsWith(root + sep)) return;
          sync().then(
            () => ctx.logger.info(`reloaded ${options.collection} from the corpus`),
            (err: unknown) => ctx.logger.error(`could not reload ${options.collection}: ${err instanceof Error ? err.message : String(err)}`),
          );
        };
        watcher.on("change", onChange);
        watcher.on("add", onChange);
        watcher.on("unlink", onChange);
      }
    },
  };
}

/**
 * The same collections read on each request: an Astro live-collection
 * loader, for a site that renders a page on request — a draft's preview —
 * and so reads the corpus as it is now.
 *
 *   // src/live.config.ts
 *   import { defineLiveCollection } from "astro:content";
 *   import { outboardLiveLoader } from "@nocodesupplyco/outboard-data/astro";
 *   export const collections = {
 *     pages: defineLiveCollection({ loader: outboardLiveLoader({ collection: "pages" }) }),
 *   };
 *
 *   const { entry } = await getLiveEntry("pages", "pricing");
 *
 * Entries are the content loader's: the slug as id, a page's doc as `data`,
 * a Markdown entry's frontmatter as `data` (and its Markdown, unrendered, as
 * `body`). A prerendered page reads it at build time like any other. Inside
 * a host's `withCorpus` it reads the request's corpus; otherwise the disk,
 * re-read at most once a second.
 */
export function outboardLiveLoader(options: OutboardLoaderOptions): LiveLoader<Record<string, unknown>, { id: string }> {
  const resolveClaims = options.resolveClaims !== false;
  const read = (): LoaderItem[] => {
    const data = corpus(options);
    return itemsOf(data, options.collection).map((item) => ({
      ...item,
      data: resolveClaims ? resolveClaimsDeep(item.data, (id) => data.claimValue(id)) : item.data,
      ...(item.body !== undefined ? { body: resolveClaims ? resolveClaimTokens(item.body, (id) => data.claimValue(id)) : item.body } : {}),
    }));
  };
  const live = (item: LoaderItem) => ({ id: item.id, data: item.body === undefined ? item.data : { ...item.data, body: item.body } });
  return {
    name: "outboard",
    async loadEntry({ filter }) {
      const item = read().find((i) => i.id === filter.id);
      return item ? live(item) : undefined;
    },
    async loadCollection() {
      return { entries: read().map(live) };
    },
  };
}

let fromDisk: { at: number; key: string; data: OutboardData } | null = null;

/** The request's corpus when a host scoped one (openData keeps it per request), else the disk, kept a second. */
function corpus(options: OutboardLoaderOptions): OutboardData {
  const open = () => openData({ ...rootOf(options), ...(options.assetBase !== undefined ? { assetBase: options.assetBase } : {}) });
  if (scopedCorpus()) return open();
  const key = `${corpusRoot(options)}\0${options.assetBase ?? ""}`;
  const now = Date.now();
  if (!fromDisk || fromDisk.key !== key || now - fromDisk.at > 1000) fromDisk = { at: now, key, data: open() };
  return fromDisk.data;
}

function rootOf(options: RootOptions): RootOptions {
  return { ...(options.root !== undefined ? { root: options.root } : {}), ...(options.fallbackRoot !== undefined ? { fallbackRoot: options.fallbackRoot } : {}) };
}

interface LoaderItem {
  id: string;
  file: string;
  data: Record<string, unknown>;
  body?: string;
}

function itemsOf(data: OutboardData, collection: string): LoaderItem[] {
  if (collection === GLOBALS_PREFIX) {
    return data.globals().map((name) => {
      const record = data.globalRecord(name)!;
      return { id: name, file: record.file, data: record.data };
    });
  }
  return data.entries(collection).map((entry) =>
    entry.kind === "markdown"
      ? { id: entry.slug, file: entry.file, data: entry.data, body: entry.body }
      : { id: entry.slug, file: entry.file, data: entry.data as unknown as Record<string, unknown> },
  );
}
