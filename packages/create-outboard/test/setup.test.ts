// What `npm create outboard` detects and the lines it adds to a site's own files.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { astroConfig, bind, detect, installCommand, managerOf, nextConfig, nextLayout } from "../src/setup.js";

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "create-outboard-"));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
}
const pkg = (manifest: object) => JSON.stringify(manifest);
const text = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");

describe("detect", () => {
  it("knows an Astro site, a Next.js site, a folder of pages and a site with its own server", () => {
    expect(detect(site({ "package.json": pkg({ dependencies: { astro: "^7.2.6" } }) }), "").kind).toBe("astro");
    expect(detect(site({ "package.json": pkg({ dependencies: { next: "16.0.1" } }) }), "").kind).toBe("next");
    expect(detect(site({ "index.html": "<h1>Hi</h1>" }), "")).toMatchObject({ kind: "html", hasPackage: false });
    expect(detect(site({ "package.json": pkg({ devDependencies: { prettier: "3" } }) }), "").kind).toBe("html");
    expect(detect(site({ "package.json": pkg({ scripts: { dev: "vite" } }) }), "").kind).toBe("other");
  });

  it("puts a framework older than its binding behind the proxy, and says why", () => {
    const found = detect(site({ "package.json": pkg({ dependencies: { next: "^15.3.0" } }) }), "");
    expect(found.kind).toBe("other");
    expect(found.note).toContain("Next.js 16 or later, and this site has 15");
  });

  it("sees Outboard already installed", () => {
    expect(detect(site({ "package.json": pkg({ dependencies: { "@nocodesupplyco/outboard": "^0.1.0" } }) }), "").installed).toBe(true);
  });

  it("takes the package manager from the lockfile, then from whoever ran it", () => {
    expect(managerOf(site({ "pnpm-lock.yaml": "" }), "npm/11")).toBe("pnpm");
    expect(managerOf(site({ "app/yarn.lock": "" }), "")).toBe("npm");
    expect(managerOf(site({}), "bun/1.2 npm/? node/v22")).toBe("bun");
    expect(installCommand("npm")).toEqual(["npm", ["install", "@nocodesupplyco/outboard"]]);
    expect(installCommand("pnpm")).toEqual(["pnpm", ["add", "@nocodesupplyco/outboard"]]);
  });
});

describe("astroConfig", () => {
  it("adds the integration to a list, on one line or several", () => {
    expect(astroConfig(`import { defineConfig } from "astro/config";\nimport react from "@astrojs/react";\n\nexport default defineConfig({\n  integrations: [react()],\n});\n`)).toBe(
      `import { defineConfig } from "astro/config";\nimport react from "@astrojs/react";\nimport outboard from "@nocodesupplyco/outboard/astro";\n\nexport default defineConfig({\n  integrations: [outboard(), react()],\n});\n`,
    );
    expect(astroConfig(`import { defineConfig } from "astro/config";\nexport default defineConfig({\n  integrations: [\n    react(),\n    mdx(),\n  ],\n});\n`)).toContain("integrations: [\n    outboard(),\n    react(),\n    mdx(),\n  ],");
    expect(astroConfig(`import { defineConfig } from "astro/config";\nexport default defineConfig({ integrations: [] });\n`)).toContain("integrations: [outboard()] }");
  });

  it("adds a list to a config that has none", () => {
    expect(astroConfig(`import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n`)).toBe(
      `import { defineConfig } from 'astro/config';\nimport outboard from "@nocodesupplyco/outboard/astro";\n\nexport default defineConfig({\n  integrations: [outboard()],\n});\n`,
    );
    expect(astroConfig(`import { defineConfig } from "astro/config";\nexport default defineConfig({\n  site: "https://example.com",\n});\n`)).toContain(`defineConfig({\n  integrations: [outboard()],\n  site: "https://example.com",\n});`);
  });

  it("leaves a config with Outboard as it is, and gives up on one it can't read", () => {
    const done = `import outboard from "@nocodesupplyco/outboard/astro";\nexport default { integrations: [outboard()] };\n`;
    expect(astroConfig(done)).toBe(done);
    expect(astroConfig(`export default makeConfig();\n`)).toBeNull();
  });
});

describe("nextConfig", () => {
  it("wraps a named config or one call", () => {
    expect(nextConfig(`import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {};\n\nexport default nextConfig;\n`)).toBe(
      `import type { NextConfig } from "next";\nimport { withOutboard } from "@nocodesupplyco/outboard/next";\n\nconst nextConfig: NextConfig = {};\n\nexport default withOutboard(nextConfig);\n`,
    );
    expect(nextConfig(`const nextConfig = {};\nexport default withMDX(nextConfig)\n`)).toBe(`import { withOutboard } from "@nocodesupplyco/outboard/next";\nconst nextConfig = {};\nexport default withOutboard(withMDX(nextConfig));\n`);
  });

  it("gives up on anything else", () => {
    expect(nextConfig(`module.exports = { reactStrictMode: true };\n`)).toBeNull();
    expect(nextConfig(`export default {\n  reactStrictMode: true,\n};\n`)).toBeNull();
    expect(nextConfig(`export default (phase) => ({});\n`)).toBeNull();
    expect(nextConfig(`export default async function config() {\n  return {};\n}\n`)).toBeNull();
  });
});

describe("nextLayout", () => {
  it("puts the loader's tag last in the body, once", () => {
    const out = nextLayout(`    <html lang="en">\n      <body>\n        {children}\n      </body>\n    </html>\n`);
    expect(out).toBe(`    <html lang="en">\n      <body>\n        {children}\n        <script src="/outboard/loader.js" defer />\n      </body>\n    </html>\n`);
    expect(nextLayout(out!)).toBe(out);
    expect(nextLayout(`<html><body className={font.className}>{children}</body></html>`)).toBe(`<html><body className={font.className}>{children}<script src="/outboard/loader.js" defer /></body></html>`);
    expect(nextLayout(`export default function Layout({ children }) { return children; }`)).toBeNull();
  });
});

describe("bind", () => {
  it("adds nothing to a plain HTML site", () => {
    expect(bind(site({ "index.html": "" }), "html")).toEqual({ changed: [], todo: [] });
  });

  it("writes the Next.js files beside the app folder, in the site's language", () => {
    const dir = site({
      "tsconfig.json": "{}",
      "next.config.ts": `const nextConfig = {};\nexport default nextConfig;\n`,
      "src/app/layout.tsx": `<html>\n  <body>\n    {children}\n  </body>\n</html>\n`,
    });
    expect(bind(dir, "next")).toEqual({ changed: ["src/app/outboard/[[...path]]/route.ts", "src/proxy.ts", "next.config.ts", "src/app/layout.tsx"], todo: [] });
    expect(text(dir, "src/app/outboard/[[...path]]/route.ts")).toContain(`export const { GET, HEAD, POST, PUT, PATCH, DELETE } = outboard();`);
    expect(text(dir, "src/proxy.ts")).toContain(`export { proxy } from "@nocodesupplyco/outboard/next/gate";`);
    // A second run changes nothing.
    expect(bind(dir, "next")).toEqual({ changed: [], todo: [] });
  });

  it("keeps a site's own proxy and config, and says what to add", () => {
    const dir = site({
      "next.config.js": `module.exports = {};\n`,
      "proxy.js": `export function proxy() {}\n`,
      "app/layout.js": `<html>\n  <body>{children}</body>\n</html>\n`,
    });
    const bound = bind(dir, "next");
    expect(bound.changed).toEqual(["app/outboard/[[...path]]/route.js", "app/layout.js"]);
    expect(bound.todo).toHaveLength(2);
    expect(text(dir, "proxy.js")).toBe(`export function proxy() {}\n`);
    expect(text(dir, "next.config.js")).toBe(`module.exports = {};\n`);
  });

  it("writes an Astro config when the site has none", () => {
    const dir = site({ "package.json": pkg({ dependencies: { astro: "^7" } }) });
    expect(bind(dir, "astro").changed).toEqual(["astro.config.mjs"]);
    expect(existsSync(join(dir, "astro.config.mjs"))).toBe(true);
  });
});
