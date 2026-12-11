import { EventEmitter } from "node:events";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { LoaderContext } from "astro/loaders";
import { outboardLoader } from "../src/astro.js";

const PLAIN = fileURLToPath(new URL("../../../../fixtures/corpus-plain", import.meta.url));
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

interface Stored {
  id: string;
  data: Record<string, unknown>;
  body?: string;
  digest?: string | number;
  filePath?: string;
  rendered?: { html: string };
}

/** The slice of Astro's LoaderContext the loader uses, in memory. */
function fakeContext(collection: string, siteRoot: string, watcher?: EventEmitter & { add: (p: string) => void }) {
  const entries = new Map<string, Stored>();
  const logs: string[] = [];
  const store = {
    get: (id: string) => entries.get(id),
    set: (entry: Stored) => (entries.set(entry.id, entry), true),
    keys: () => [...entries.keys()],
    delete: (id: string) => void entries.delete(id),
    entries: () => [...entries.entries()],
    values: () => [...entries.values()],
    clear: () => entries.clear(),
    has: (id: string) => entries.has(id),
    addModuleImport: () => {},
  };
  const ctx = {
    collection,
    store,
    meta: new Map(),
    logger: { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: () => {} },
    config: { root: pathToFileURL(`${siteRoot}/`) },
    parseData: async ({ data }: { data: Record<string, unknown> }) => data,
    renderMarkdown: async (md: string) => ({ html: `<p>${md.trim()}</p>`, metadata: {} }),
    generateDigest: (d: unknown) => JSON.stringify(d).length.toString(36) + JSON.stringify(d).slice(-24),
    ...(watcher ? { watcher } : {}),
  } as unknown as LoaderContext;
  return { ctx, entries, logs };
}

describe("outboardLoader (Astro content layer)", () => {
  it("stores Markdown entries with frontmatter as data, the raw body, and rendered HTML — claims resolved", async () => {
    const { ctx, entries } = fakeContext("posts", PLAIN);
    const loader = outboardLoader({ collection: "posts", root: PLAIN });
    expect(loader.name).toBe("outboard");
    await loader.load(ctx);
    expect([...entries.keys()].sort()).toEqual(["one-plan", "review-in-place"]);
    const post = entries.get("review-in-place")!;
    expect(post.data["summary"]).toBe("Why the page is the best place to leave feedback — Teams on Fieldnote finish reviews in half the time.");
    expect(post.body).toContain("@claim.review-faster");
    expect(post.rendered?.html).toContain("finish reviews in half the time");
    expect(post.rendered?.html).not.toContain("@claim");
    expect(entries.get("one-plan")!.rendered?.html).toContain("$12 per seat");
    expect(entries.get("one-plan")!.rendered?.html).toContain("ops@claim.example");
    expect(post.filePath).toBe("collections/posts/review-in-place.md");
  });

  it("stores pages as their content doc, JSON entries as fields, and globals by name", async () => {
    const pages = fakeContext("pages", PLAIN);
    await outboardLoader({ collection: "pages", root: PLAIN }).load(pages.ctx);
    expect((pages.entries.get("pricing")!.data["meta"] as { title: string }).title).toBe("Pricing");

    const customers = fakeContext("customers", PLAIN);
    await outboardLoader({ collection: "customers", root: PLAIN }).load(customers.ctx);
    expect(customers.entries.get("northwind")!.data["proof"]).toBe("4,000+");
    const raw = fakeContext("customers", PLAIN);
    await outboardLoader({ collection: "customers", root: PLAIN, resolveClaims: false }).load(raw.ctx);
    expect(raw.entries.get("northwind")!.data["proof"]).toEqual({ claimRef: "claim.teams-4k" });

    const globals = fakeContext("globals", PLAIN);
    await outboardLoader({ collection: "globals", root: PLAIN }).load(globals.ctx);
    expect(globals.entries.get("footer")!.data["tagline"]).toBe("Trusted by 4,000+ teams.");
  });

  it("reloads in dev when a corpus file changes, dropping what is gone", async () => {
    const root = mkdtempSync(join(tmpdir(), "outboard-astro-"));
    temps.push(root);
    cpSync(PLAIN, root, { recursive: true });
    const watcher = Object.assign(new EventEmitter(), { added: [] as string[], add(p: string) { this.added.push(p); } });
    const { ctx, entries } = fakeContext("posts", root, watcher);
    await outboardLoader({ collection: "posts", root }).load(ctx);
    expect(watcher.added).toEqual([root]);
    writeFileSync(join(root, "collections/posts/new.md"), "---\ntitle: New\n---\nHello\n");
    rmSync(join(root, "collections/posts/one-plan.md"));
    watcher.emit("add", join(root, "collections/posts/new.md"));
    await new Promise((r) => setTimeout(r, 20));
    expect([...entries.keys()].sort()).toEqual(["new", "review-in-place"]);
    // A file outside the corpus is not the loader's business.
    watcher.emit("change", join(tmpdir(), "elsewhere.md"));
  });
});
