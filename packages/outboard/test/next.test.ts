// The Next adapter: JSX source annotation, the route handlers, and
// the config wrapper.

import { parse } from "@babel/parser";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { annotateJsx, type BabelParse } from "../src/next/annotate.js";
import { outboard, ownForwarding, withOutboard } from "../src/next/index.js";
import { ORIGIN, seededStore } from "./helpers.js";

const ts = parse as unknown as BabelParse;

const PAGE = `import { Hero } from "../components/Hero";

export default function Page({ plans }: { plans: string[] }) {
  const few = plans.length < 3 && plans.length > 0;
  const list = new Array<string>();
  return (
    <main className="page">
      <Hero title="Pricing" />
      <h1 data-outboard-field="pages/pricing#b.hero.title">Plans for every team</h1>
      {few ? <p>Only {plans.length} plans.</p> : <ul>{plans.map((p) => <li key={p}>{p}</li>)}</ul>}
      <img src="/x.png" alt="" />
      <svg><path d="M0 0" /></svg>
    </main>
  );
}
`;

describe("annotateJsx", () => {
  it("marks each intrinsic element with its file, line and column, and nothing else", () => {
    const out = annotateJsx(PAGE, "app/pricing/page.tsx", ts);
    expect(out).toContain('<main data-outboard-src="app/pricing/page.tsx:7:5" className="page">');
    expect(out).toContain('<h1 data-outboard-src="app/pricing/page.tsx:9:7" data-outboard-field=');
    expect(out).toContain('<p data-outboard-src="app/pricing/page.tsx:10:14">Only');
    expect(out).toContain('<li data-outboard-src="app/pricing/page.tsx:10:72" key={p}>');
    expect(out).toContain('<img data-outboard-src="app/pricing/page.tsx:11:7" src="/x.png" alt="" />');
    expect(out).toContain('<svg data-outboard-src="app/pricing/page.tsx:12:7"><path d="M0 0" /></svg>');
    // Components, comparisons and generics are left alone.
    expect(out).toContain('<Hero title="Pricing" />');
    expect(out).toContain("plans.length < 3 && plans.length > 0");
    expect(out).toContain("new Array<string>()");
    expect(out.replace(/ data-outboard-src="[^"]*"/g, "")).toBe(PAGE);
    expect(annotateJsx(out, "app/pricing/page.tsx", ts)).toBe(out);
  });

  it("reads plain JSX too", () => {
    expect(annotateJsx(`export const A = () => <div>{1 < 2 ? "a" : "b"}</div>;`, "components/a.jsx", ts)).toBe(`export const A = () => <div data-outboard-src="components/a.jsx:1:24">{1 < 2 ? "a" : "b"}</div>;`);
  });
});

describe("outboard", () => {
  it("answers Outboard's routes, and 404 for anything else under the base", async () => {
    const { GET } = outboard({ store: seededStore(), secret: "next-test-secret-0123456789abcdefghij", mailer: null, tagger: null, basePath: "/outboard-next-test" });
    const signin = await GET(new Request(`${ORIGIN}/outboard-next-test`));
    expect(signin.status).toBe(200);
    expect(await signin.text()).toContain("Sign in");
    expect((await GET(new Request(`${ORIGIN}/outboard-next-test/loader.js`))).headers.get("content-type")).toMatch(/javascript/);
    // One instance per base path, whatever the route module's reloads.
    const again = outboard({ basePath: "/outboard-next-test" });
    expect((await again.GET(new Request(`${ORIGIN}/outboard-next-test/api/session`))).status).toBe(401);
  });

  it("builds and serves the checkout's outboard/mods/", async () => {
    const repo = mkdtempSync(join(tmpdir(), "outboard-next-ui-"));
    mkdirSync(join(repo, "outboard/mods"), { recursive: true });
    writeFileSync(join(repo, "outboard/mods/index.ts"), `import { defineOutboard } from "@nocodesupplyco/outboard/mods";\nexport default defineOutboard({ tabs: [] });\n`);
    const { GET } = outboard({ store: seededStore(), repoRoot: repo, secret: "next-test-secret-0123456789abcdefghij", mailer: null, tagger: null, basePath: "/outboard-next-ui" });
    const res = await GET(new Request(`${ORIGIN}/outboard-next-ui/mods.js`));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("__outboard");
  }, 30_000);
});

describe("the headers next dev writes itself", () => {
  const req = (headers: Record<string, string>) => new Request(`${ORIGIN}/outboard/api/auth/start`, { method: "POST", headers: { host: "localhost:4600", ...headers } });
  it("are taken off in dev, so the developer's own request is a local one", () => {
    const out = ownForwarding(req({ "x-forwarded-for": "::1", "x-forwarded-host": "localhost:4600", "x-forwarded-port": "4600", "x-forwarded-proto": "http" }), true);
    expect([...out.headers.keys()].filter((k) => k.startsWith("x-forwarded"))).toEqual([]);
    expect(ownForwarding(req({ "x-forwarded-for": "::ffff:127.0.0.1" }), true).headers.has("x-forwarded-for")).toBe(false);
  });
  it("stay when a proxy wrote them, and always outside dev", () => {
    const kept = (headers: Record<string, string>, dev = true) => ownForwarding(req(headers), dev).headers.has("x-forwarded-for");
    expect(kept({ "x-forwarded-for": "203.0.113.9", "x-forwarded-host": "localhost:4600" })).toBe(true);
    expect(kept({ "x-forwarded-for": "203.0.113.9, 127.0.0.1" })).toBe(true);
    expect(kept({ "x-forwarded-for": "127.0.0.1", "x-forwarded-host": "team.example.com" })).toBe(true);
    expect(kept({ "x-forwarded-for": "127.0.0.1", "cf-connecting-ip": "203.0.113.9" })).toBe(true);
    expect(kept({ "x-forwarded-for": "::1", "x-forwarded-host": "localhost:4600" }, false)).toBe(true);
  });
});

describe("withOutboard", () => {
  it("adds the dev-only loader for the site's own JSX, keeps the site's rules and webpack, and externalises Outboard", () => {
    const mine = { loaders: ["mine"] };
    const config = withOutboard({ reactStrictMode: true, turbopack: { rules: { "*.tsx": mine } }, serverExternalPackages: ["sharp"], webpack: (c: { module: { rules: unknown[] } }) => ({ ...c, marked: true }) });
    expect(config.reactStrictMode).toBe(true);
    const tsx = config.turbopack!.rules!["*.tsx"] as Record<string, unknown>[];
    expect(tsx[0]).toBe(mine);
    expect(tsx[1]).toMatchObject({ condition: { all: [{ not: "foreign" }, "development"] }, loaders: [expect.stringMatching(/next\/loader\.(js|ts)$/)] });
    expect(config.turbopack!.rules!["*.jsx"]).toMatchObject({ condition: { all: [{ not: "foreign" }, "development"] } });
    expect(config.serverExternalPackages).toEqual(["sharp", "@nocodesupplyco/outboard"]);
    const dev = config.webpack!({ module: { rules: [] } }, { dev: true }) as { module: { rules: { enforce?: string }[] }; marked?: boolean };
    expect(dev.marked).toBe(true);
    expect(dev.module.rules[0]).toMatchObject({ enforce: "pre" });
    expect((config.webpack!({ module: { rules: [] } }, { dev: false }) as { module: { rules: unknown[] } }).module.rules).toEqual([]);
  });
});
