import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import outboard, { OPTIONS_KEY, VIRTUAL_CORPUS, VIRTUAL_OPTIONS } from "../src/astro/index.js";

type Hook = (params: Record<string, unknown>) => void | Promise<void>;

describe("the Astro integration", () => {
  it("injects an on-demand route, the loader, and the options module", async () => {
    const routes: { pattern: string; entrypoint: string | URL; prerender?: boolean }[] = [];
    const scripts: [string, string][] = [];
    const configs: { vite: { plugins: { resolveId(id: string): string | undefined; load(id: string): string | undefined }[]; ssr: { noExternal: string[] } } }[] = [];
    const integration = outboard({ basePath: "/outboard/", root: "outboard" });
    expect(integration.name).toBe("@nocodesupplyco/outboard");
    await (integration.hooks["astro:config:setup"] as unknown as Hook)({
      injectRoute: (r: (typeof routes)[number]) => routes.push(r),
      injectScript: (stage: string, content: string) => scripts.push([stage, content]),
      updateConfig: (c: (typeof configs)[number]) => configs.push(c),
      config: { site: "https://meridian.example" },
      command: "dev",
    });

    // Outboard's routes, and OAuth discovery at the site's root.
    expect(routes.map((r) => r.pattern)).toEqual(["/outboard/[...path]", "/.well-known/oauth-authorization-server/outboard", "/.well-known/oauth-protected-resource/outboard/mcp"]);
    expect(routes[0]!.prerender).toBe(false);
    const entry = routes[0]!.entrypoint as URL;
    expect(entry.href.endsWith("/endpoint.js")).toBe(true);
    // The built file exists beside the built integration (src during tests → dist after build).
    expect(existsSync(fileURLToPath(new URL("../../dist/astro/endpoint.js", new URL("../src/astro/index.ts", import.meta.url))))).toBe(true);

    expect(scripts).toEqual([["head-inline", expect.stringContaining('"/outboard/loader.js"')]]);
    expect(scripts[0]![1].length).toBeLessThan(200);

    const plugin = configs[0]!.vite.plugins[0]!;
    expect(plugin.resolveId(VIRTUAL_OPTIONS)).toBe(`\0${VIRTUAL_OPTIONS}`);
    expect(plugin.resolveId("other")).toBeUndefined();
    const code = plugin.load(`\0${VIRTUAL_OPTIONS}`)!;
    expect(JSON.parse(code.replace(/^export default /, "").replace(/;$/, ""))).toEqual({ root: "outboard", basePath: "/outboard", siteUrl: "https://meridian.example", dev: true });
    expect(configs[0]!.vite.ssr.noExternal).toContain("@nocodesupplyco/outboard");
    expect((globalThis as Record<symbol, unknown>)[OPTIONS_KEY]).toMatchObject({ basePath: "/outboard", root: "outboard" });
  });

  it("builds for a deployment: repository paths, and the overlay as static files", async () => {
    const configs: { vite: { plugins: { name: string; load?(id: string): string | undefined; generateBundle?(this: unknown): Promise<void> }[] } }[] = [];
    const repo = fileURLToPath(new URL("../../../", import.meta.url));
    // Workers Builds names the branch only while it builds.
    vi.stubEnv("WORKERS_CI_BRANCH", "outboard/spring-launch");
    vi.stubEnv("WORKERS_CI_COMMIT_SHA", "a".repeat(40));
    const integration = outboard({ basePath: "/outboard", corpus: `${repo}fixtures/corpus` });
    await (integration.hooks["astro:config:setup"] as unknown as Hook)({
      injectRoute: () => {},
      injectScript: () => {},
      addMiddleware: () => {},
      updateConfig: (c: (typeof configs)[number]) => configs.push(c),
      config: { site: "https://meridian.example", adapter: { name: "test" }, root: new URL("../../../apps/astro-site/", import.meta.url) },
      command: "build",
      logger: { info: () => {} },
    });
    const plugins = configs[0]!.vite.plugins;
    const options = JSON.parse(plugins.find((p) => p.name === "outboard-options")!.load!(`\0${VIRTUAL_OPTIONS}`)!.replace(/^export default /, "").replace(/;$/, ""));
    // Built here, run there: the corpus is where it is in the repository.
    expect(options.corpus).toBe("fixtures/corpus");
    expect(options.deployBranch).toBe("outboard/spring-launch");
    expect(options.deployCommit).toBe("a".repeat(40));
    vi.unstubAllEnvs();

    const emitted = new Map<string, Uint8Array>();
    const assets = plugins.find((p) => p.name === "outboard-assets")!;
    await assets.generateBundle!.call({ environment: { name: "ssr" }, emitFile: () => "", warn: () => {} });
    expect(emitted.size).toBe(0);
    await assets.generateBundle!.call({ environment: { name: "client" }, emitFile: (f: { fileName: string; source: Uint8Array }) => (emitted.set(f.fileName, f.source), f.fileName), warn: (m: string) => { throw new Error(m); } });
    const files = [...emitted.keys()].sort();
    expect(files.filter((f) => !/^outboard\/overlay-[A-Z0-9]{8}\.js$/.test(f) && !f.startsWith("outboard/fonts/themes/"))).toEqual(["outboard/capture.js", "outboard/fonts/Geist-latin.woff2", "outboard/fonts/GeistMono-latin.woff2", "outboard/live.js", "outboard/loader.js", "outboard/mods.js", "outboard/overlay.js"]);
    // The built-in themes' fonts, each served for the theme that draws in it.
    expect(files.filter((f) => f.startsWith("outboard/fonts/themes/"))).toHaveLength(8);
    // …and every chunk of the overlay, the ones the loader names among them.
    const listed = /of"([A-Z0-9,]+)"/.exec(new TextDecoder().decode(emitted.get("outboard/loader.js")))?.[1]?.split(",") ?? [];
    expect(listed.length).toBeGreaterThan(0);
    for (const hash of listed) expect(files).toContain(`outboard/overlay-${hash}.js`);
    // The repository's own outboard/mods/, built when the build began, named in the options.
    expect(options.siteModsVersion).toMatch(/^[0-9a-f]{12}$/);
    // The loader knows where it was put.
    expect(new TextDecoder().decode(emitted.get("outboard/loader.js"))).toContain('"/outboard"');
  });

  it("renders a draft's preview on request, the live build static", async () => {
    const repo = fileURLToPath(new URL("../../../", import.meta.url));
    const setUp = async (branch: string) => {
      const configs: { output?: string; vite: { plugins: { name: string; load?(id: string): string | undefined }[] } }[] = [];
      const middleware: { entrypoint: string | URL; order: string }[] = [];
      vi.stubEnv("WORKERS_CI_BRANCH", branch);
      vi.stubEnv("WORKERS_CI_COMMIT_SHA", "b".repeat(40));
      const integration = outboard({ corpus: `${repo}fixtures/corpus`, defaultBranch: "sandbox", drafts: "on-request" });
      await (integration.hooks["astro:config:setup"] as unknown as Hook)({
        injectRoute: () => {},
        injectScript: () => {},
        updateConfig: (c: (typeof configs)[number]) => configs.push(c),
        addMiddleware: (m: (typeof middleware)[number]) => middleware.push(m),
        config: { site: "https://meridian.example", adapter: { name: "test" }, root: new URL("../../../apps/astro-site/", import.meta.url) },
        command: "build",
        logger: { info: () => {} },
      });
      vi.unstubAllEnvs();
      const plugins = configs[0]!.vite.plugins;
      const read = (name: string, id: string) => JSON.parse(plugins.find((p) => p.name === name)!.load!(`\0${id}`)!.replace(/^export default /, "").replace(/;$/, ""));
      return { output: configs[0]!.output, middleware, options: read("outboard-options", VIRTUAL_OPTIONS), corpus: read("outboard-corpus", VIRTUAL_CORPUS) as Record<string, string> };
    };
    const draft = await setUp("outboard/spring-launch");
    expect(draft.output).toBe("server");
    expect(draft.options.drafts).toBe("on-request");
    // A release's preview: locked to the team first, then its pages from the draft.
    expect(draft.middleware).toHaveLength(2);
    expect(String(draft.middleware[0]!.entrypoint).endsWith("/gate.js")).toBe(true);
    expect(String(draft.middleware[1]!.entrypoint).endsWith("/drafts.js")).toBe(true);
    // The build's own copy of the corpus, for when the branch can't be read.
    expect(draft.corpus["corpus.config.json"]).toBeDefined();
    expect(Object.keys(draft.corpus).some((k) => k.startsWith("pages/"))).toBe(true);
    expect(Object.keys(draft.corpus).every((k) => /\.(json|md)$/.test(k))).toBe(true);

    const live = await setUp("sandbox");
    expect(live.output).toBeUndefined();
    expect(live.options.drafts).toBeUndefined();
    expect(live.middleware).toHaveLength(0);
    expect(live.corpus).toEqual({});
  });
});

describe("dev source annotation on a real Astro dev server", () => {
  // Astro compiles a component in a `pre` transform ahead of an integration's plugins, so the
  // annotation has to reach the template first. Only a real server shows whether it does.
  it("writes each element's own line and column in the .astro file", async () => {
    const root = fileURLToPath(new URL("../../../examples/starter-astro/", import.meta.url));
    const page = readFileSync(`${root}src/pages/index.astro`, "utf8");
    const before = page.slice(0, page.indexOf("<h1"));
    const line = before.split("\n").length;
    const column = before.length - before.lastIndexOf("\n");
    // The starter's own `astro dev`, with the built integration, as a site runs it.
    const port = 4487;
    // The test runner's own variables would start Astro in its test mode, which serves no pages.
    const env = Object.fromEntries(Object.entries({ ...process.env, ASTRO_TELEMETRY_DISABLED: "1" }).filter(([k]) => !/^(VITEST|VITE_|NODE_ENV$|MODE$|TEST$|DEV$|PROD$|SSR$|BASE_URL$)/.test(k)));
    const child = spawn(process.execPath, [join(root, "node_modules/astro/bin/astro.mjs"), "dev", "--port", String(port), "--ignore-lock"], { cwd: root, stdio: "ignore", env });
    try {
      let html = "";
      for (let i = 0; i < 100 && !html.includes("<h1"); i++) {
        await new Promise((r) => setTimeout(r, 300));
        html = await fetch(`http://localhost:${port}/`).then((r) => r.text(), () => "");
      }
      expect(html).toMatch(new RegExp(`<h1 data-outboard-src="[^"]*src/pages/index\\.astro:${line}:${column}"`));
    } finally {
      child.kill();
    }
  }, 60_000);
});
