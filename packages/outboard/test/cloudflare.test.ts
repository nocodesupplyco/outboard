// The Worker's wiring: the site's own pages from its static assets,
// and each of the agent's runs a Workflow instance of its own.

import { afterEach, describe, expect, it } from "vitest";
import { OutboardAgent } from "../src/cloudflare/agent.js";
import { cloudflareOptions, withOutboard } from "../src/cloudflare/index.js";
import { assetVersion } from "../src/server/assets.js";
import type { Outboard } from "../src/server/index.js";

const KEY = Symbol.for("outboard.cloudflare");
afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[KEY];
});

describe("Outboard on a Cloudflare Worker", () => {
  it("is nothing until a Worker has run", () => {
    expect(cloudflareOptions()).toEqual({});
  });

  it("reads the site's own pages from its assets, and starts each run as a Workflow instance that works it", async () => {
    const assetsAsked: string[] = [];
    const created: unknown[] = [];
    const env = {
      ASSETS: { fetch: async (req: Request | string | URL) => (assetsAsked.push(new URL(req instanceof Request ? req.url : String(req)).pathname), new Response("<h1>Pricing</h1>", { headers: { "content-type": "text/html" } })) },
      OUTBOARD_AGENT_WORKFLOW: { create: async (options?: { params?: unknown }) => void created.push(options?.params) },
    };
    const worked: [string, string | undefined, string | undefined][] = [];
    let fail = 0;
    const outboard = { work: async (thread: string, origin?: string, _sent?: number, picture?: string) => {
      if (fail-- > 0) throw new Error("model down");
      worked.push([thread, origin, picture]);
    } } as unknown as Outboard;
    const worker = withOutboard({ fetch: async () => new Response("site") }, () => outboard);

    expect(await (await worker.fetch(new Request("https://acme-site.acme.workers.dev/pricing"), env, {})).text()).toBe("site");
    const options = cloudflareOptions();
    const page = await options.siteFetch!("https://acme-site.acme.workers.dev/pricing");
    expect(await page.text()).toBe("<h1>Pricing</h1>");
    expect(assetsAsked).toEqual(["/pricing"]);
    // Two at once: two instances, neither waiting on the other.
    await Promise.all([options.agentDispatch!({ thread: "main/3", origin: "https://acme-site.acme.workers.dev" }), options.agentDispatch!({ thread: "main/4", picture: "c2" })]);
    expect(created).toEqual([{ thread: "main/3", origin: "https://acme-site.acme.workers.dev" }, { thread: "main/4", picture: "c2" }]);

    // The runtime runs each instance: one step, tried again when it fails.
    const steps: string[] = [];
    const step = {
      do: async <T,>(name: string, config: { retries?: { limit: number } }, run: () => Promise<T>): Promise<T> => {
        steps.push(name);
        for (let attempt = 0; ; attempt++) {
          try {
            return await run();
          } catch (error) {
            if (attempt >= (config.retries?.limit ?? 0)) throw error;
          }
        }
      },
    };
    const agent = new OutboardAgent({}, env as never);
    await agent.run({ payload: created[0] as never }, step);
    fail = 1;
    await agent.run({ payload: created[1] as never }, step);
    await agent.run({ payload: { nothing: true } as never }, step);
    expect(steps).toEqual(["work main/3", "work main/4"]);
    expect(worked).toEqual([["main/3", "https://acme-site.acme.workers.dev", undefined], ["main/4", undefined, "c2"]]);
    fail = 3;
    await expect(agent.run({ payload: { thread: "main/5" } }, step)).rejects.toThrow(/model down/);

    // A message left on the old queue starts its run as an instance.
    const acks: string[] = [];
    const message = (body: unknown, id: string) => ({ body, ack: () => acks.push(`ack ${id}`), retry: () => acks.push(`retry ${id}`) });
    await worker.queue({ messages: [message({ thread: "main/6" }, "a"), message({ nothing: true }, "b")] }, env);
    expect(created.at(-1)).toEqual({ thread: "main/6" });
    expect(acks).toEqual(["ack a", "ack b"]);
  });

  it("takes screenshots through Browser Rendering, at the asked size and scroll", async () => {
    const calls: string[] = [];
    const page = {
      setViewport: async (v: { width: number; height: number }) => void calls.push(`viewport ${v.width}x${v.height}`),
      goto: async (url: string) => void calls.push(`goto ${url}`),
      evaluate: async (_fn: unknown, at: { x: number; y: number }) => void calls.push(`scroll ${at.x},${at.y}`),
      screenshot: async () => (calls.push("shot"), new Uint8Array([1, 2, 3])),
      $: async () => null,
      setCookie: async (...cookies: { name: string; url: string }[]) => void calls.push(...cookies.map((c) => `cookie ${c.name} ${c.url}`)),
    };
    const browser = { launch: async (binding: unknown) => (calls.push(`launch ${String(binding)}`), { newPage: async () => page, close: async () => void calls.push("close") }) };
    const worker = withOutboard({ fetch: async () => new Response("site") }, () => ({ basePath: "/outboard" }) as unknown as Outboard, { browser });

    await worker.fetch(new Request("https://acme-site.acme.workers.dev/"), {}, {});
    await expect(cloudflareOptions().capturer!.capture({ url: "https://acme-site.acme.workers.dev/" })).rejects.toThrow(/OUTBOARD_BROWSER/);

    await worker.fetch(new Request("https://acme-site.acme.workers.dev/"), { OUTBOARD_BROWSER: "browser" }, {});
    const png = await cloudflareOptions().capturer!.capture({ url: "https://acme-site.acme.workers.dev/pricing", width: 390, height: 844, scroll: { x: 0, y: 600 } });
    expect([...png]).toEqual([1, 2, 3]);
    expect(calls).toEqual(["launch browser", "viewport 390x844", "goto https://acme-site.acme.workers.dev/pricing", "scroll 0,600", "shot", "close"]);
    await expect(cloudflareOptions().capturer!.capture({ url: "https://acme-site.acme.workers.dev/", selector: ".gone" })).rejects.toThrow(/Nothing on the page/);
    // The live Outboard's pass through a release preview's lock goes in as a cookie at the page's origin.
    calls.length = 0;
    await cloudflareOptions().capturer!.capture({ url: "https://outboard-q1-sandbox.acme.workers.dev/pricing", cookies: [{ name: "outboard_pass", value: "t" }] });
    expect(calls.slice(0, 4)).toEqual(["launch browser", "viewport 1280x800", "cookie outboard_pass https://outboard-q1-sandbox.acme.workers.dev", "goto https://outboard-q1-sandbox.acme.workers.dev/pricing"]);
  });

  it("puts a release preview's lock before the site", async () => {
    let site = 0;
    const locked = { basePath: "/outboard", gate: async (req: Request) => (new URL(req.url).pathname === "/secret" ? new Response(null, { status: 303, headers: { Location: "/outboard?next=%2Fsecret" } }) : null) } as unknown as Outboard;
    const worker = withOutboard({ fetch: async () => (site++, new Response("site")) }, () => locked);
    expect((await worker.fetch(new Request("https://outboard-q1-sandbox.acme.workers.dev/secret"), {}, {})).status).toBe(303);
    expect(site).toBe(0);
    expect(await (await worker.fetch(new Request("https://outboard-q1-sandbox.acme.workers.dev/open"), {}, {})).text()).toBe("site");
  });

  it("keeps the repository's unchanging objects in the Worker's cache", async () => {
    const worker = withOutboard({ fetch: async () => new Response("site") }, () => ({ basePath: "/outboard" }) as unknown as Outboard);
    await worker.fetch(new Request("https://acme-site.acme.workers.dev/"), {}, {});
    const objects = cloudflareOptions().objects!;
    const had = Object.getOwnPropertyDescriptor(globalThis, "caches");
    const kept = new Map<string, Response>();
    const opened: string[] = [];
    Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async (name: string) => (opened.push(name), { match: async (key: string) => kept.get(key)?.clone(), put: async (key: string, value: Response) => void kept.set(key, value) }) } });
    try {
      expect(await objects.get("acme/site/commit/abc")).toBeNull();
      await objects.put("acme/site/commit/abc", '"def"');
      expect(await objects.get("acme/site/commit/abc")).toBe('"def"');
      expect(opened).toEqual(["outboard-objects"]);
      expect([...kept.keys()]).toEqual(["https://objects.outboard.invalid/acme/site/commit/abc"]);
      expect(kept.get("https://objects.outboard.invalid/acme/site/commit/abc")!.headers.get("cache-control")).toMatch(/immutable/);
    } finally {
      if (had) Object.defineProperty(globalThis, "caches", had);
      else delete (globalThis as { caches?: unknown }).caches;
    }
  });

  it("inspects an element through Browser Rendering, evaluating source text", async () => {
    const evaluated: unknown[] = [];
    const page = {
      setViewport: async () => undefined,
      goto: async () => undefined,
      evaluate: async (script: unknown) => (evaluated.push(script), { matches: 0, elements: [], stylesheets: { loaded: 1, failed: [] }, fonts: "loaded" }),
      screenshot: async () => new Uint8Array(),
      $: async () => null,
    };
    const browser = { launch: async () => ({ newPage: async () => page, close: async () => undefined }) };
    const worker = withOutboard({ fetch: async () => new Response("site") }, () => ({ basePath: "/outboard" }) as unknown as Outboard, { browser });
    await worker.fetch(new Request("https://acme-site.acme.workers.dev/"), { OUTBOARD_BROWSER: "browser" }, {});
    const found = await cloudflareOptions().capturer!.inspect!({ url: "https://acme-site.acme.workers.dev/", selector: ".k-step > .k-media-wrap" });
    expect(found).toEqual({ url: "https://acme-site.acme.workers.dev/", matches: 0, elements: [], stylesheets: { loaded: 1, failed: [] }, fonts: "loaded" });
    expect(evaluated).toHaveLength(1);
    expect(typeof evaluated[0]).toBe("string");
    expect(evaluated[0]).toMatch(/^\(function \(arg\)/);
  });

  it("hands Outboard's own requests straight to Outboard, and its files to the deployment's assets when Outboard can't read them", async () => {
    const siteAsked: string[] = [];
    const assetsAsked: string[] = [];
    const env = { ASSETS: { fetch: async (req: Request | string | URL) => (assetsAsked.push(new URL(req instanceof Request ? req.url : String(req)).pathname), new Response("asset")) } };
    const outboard = {
      basePath: "/outboard",
      handle: async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === "/outboard/overlay.js" || path.startsWith("/outboard/overlay-")) return new Response("not built", { status: 404 });
        if (path === "/outboard/api/nothing") return new Response("no", { status: 404 });
        return new Response(`outboard ${req.method} ${path}`);
      },
    } as unknown as Outboard;
    const worker = withOutboard({ fetch: async (req: Request) => (siteAsked.push(new URL(req.url).pathname), new Response("site")) }, () => outboard);
    const ask = async (path: string, method = "GET") => (await worker.fetch(new Request(`https://acme-site.acme.workers.dev${path}`, { method }), env, { waitUntil: () => {} })).text();
    expect(await ask("/outboard/api/threads/main/1", "DELETE")).toBe("outboard DELETE /outboard/api/threads/main/1");
    expect(await ask("/outboard/overlay.js")).toBe("asset");
    // A chunk of the overlay is one of Outboard's files too.
    expect(await ask("/outboard/overlay-ABCD1234.js")).toBe("asset");
    expect(await ask("/outboard/api/nothing")).toBe("no");
    expect(await ask("/pricing")).toBe("site");
    expect(assetsAsked).toEqual(["/outboard/overlay.js", "/outboard/overlay-ABCD1234.js"]);
    expect(siteAsked).toEqual(["/pricing"]);
  });

  it("keeps the deployment's overlay for good when it is the version asked for", async () => {
    const env = { ASSETS: { fetch: async () => new Response("overlay bytes", { headers: { "Cache-Control": "public, max-age=0, must-revalidate" } }) } };
    const outboard = { basePath: "/outboard", handle: async () => new Response("not built", { status: 404 }) } as unknown as Outboard;
    const worker = withOutboard({ fetch: async () => new Response("site") }, () => outboard);
    const ask = async (path: string) => worker.fetch(new Request(`https://acme-site.acme.workers.dev${path}`), env, { waitUntil: () => {} });
    const v = await assetVersion(new TextEncoder().encode("overlay bytes"));
    const kept = await ask(`/outboard/overlay.js?v=${v}`);
    expect(kept.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await kept.text()).toBe("overlay bytes");
    expect((await ask("/outboard/overlay.js?v=000000000000")).headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
  });
});
