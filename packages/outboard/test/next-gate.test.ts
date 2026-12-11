// The lock in a Next.js app's proxy: the same as everywhere else
// (gate.test.ts), read from the deployment's environment, with nothing of
// Outboard's server in it.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { outboardGate } from "../src/next/gate.js";

const PREVIEW = "https://site-git-outboard-q1-acme.vercel.app";
afterEach(() => vi.unstubAllEnvs());
const page = (path: string, cookie?: string) => new Request(`${PREVIEW}${path}`, { headers: { accept: "text/html", ...(cookie ? { cookie } : {}) } });

describe("@nocodesupplyco/outboard/next/gate", () => {
  it("locks a release's deployment, asking the live Outboard", async () => {
    vi.stubEnv("OUTBOARD_URL", "https://site.example");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "outboard/q1");
    const asked: string[] = [];
    let said = 401;
    vi.stubGlobal("fetch", async (input: string) => (asked.push(input), new Response(null, { status: said })));
    const gate = outboardGate();
    const out = (await gate(page("/pricing")))!;
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe("/outboard?next=%2Fpricing");
    expect(asked).toEqual([]);
    // Outboard's own routes are never locked.
    expect(await gate(page("/outboard"))).toBeUndefined();
    // Signed in: the live Outboard says so, and the page goes on.
    said = 204;
    expect(await gate(page("/pricing", "outboard_session=abc"))).toBeUndefined();
    expect(asked).toEqual(["https://site.example/outboard/api/gate"]);
    vi.unstubAllGlobals();
  });

  it("lets everything through anywhere else", async () => {
    vi.stubEnv("OUTBOARD_URL", "https://site.example");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "main");
    expect(await outboardGate()(page("/pricing"))).toBeUndefined();
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "outboard/q1");
    vi.stubEnv("OUTBOARD_URL", "");
    expect(await outboardGate()(page("/pricing"))).toBeUndefined();
  });

  it("brings nothing of Outboard's server into Next's proxy", () => {
    const imports = (file: string) => [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
    expect(imports("../src/next/gate.ts")).toEqual(["../server/gate.js"]);
    expect(imports("../src/server/gate.ts")).toEqual(["./forward.js"]);
    expect(imports("../src/server/forward.ts")).toEqual(["./body.js"]);
    expect(imports("../src/server/body.ts")).toEqual([]);
  });
});
