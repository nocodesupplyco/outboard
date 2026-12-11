// A release's preview, locked to the team: its pages ask the live
// Outboard who is signed in before the site answers, and the live Outboard's own
// reads of a preview carry its pass.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOutboard, type Outboard } from "../src/server/index.js";
import { previewGate } from "../src/server/gate.js";
import { Signer } from "../src/server/auth.js";
import { ORIGIN, seededStore, signIn, testOutboard } from "./helpers.js";

const PATTERN = "https://{branch}-site.acme.workers.dev";
const PREVIEW = "https://outboard-q1-site.acme.workers.dev";
const SECRET = "test-secret-0123456789abcdef0123456789";

beforeEach(() => vi.stubEnv("OUTBOARD_PREVIEW_URL", PATTERN));
afterEach(() => vi.unstubAllEnvs());

/** The live Outboard at ORIGIN, and a deployment of `branch` that forwards to it and serves its own pages behind the lock. */
function setup(branch = "outboard/q1") {
  const store = seededStore();
  const asked: Request[] = [];
  let preview: Outboard;
  /** The preview's site: the lock first, then the page. */
  const previewSite = async (req: Request): Promise<Response> => {
    const locked = await preview.gate(req);
    if (locked) return locked;
    const path = new URL(req.url).pathname;
    return path === "/" ? new Response("<html><head><link rel=\"stylesheet\" href=\"/release-only.css\"></head><body><h1>Home</h1></body></html>", { headers: { "Content-Type": "text/html" } }) : new Response("Not found", { status: 404 });
  };
  const live = testOutboard({
    store: { ...store, switchTo: undefined, dirty: undefined } as typeof store,
    siteFetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      return new URL(req.url).origin === PREVIEW ? previewSite(req) : new Response("<html><body></body></html>", { headers: { "Content-Type": "text/html" } });
    }) as typeof fetch,
  }).outboard;
  preview = createOutboard({
    outboardUrl: ORIGIN,
    deployBranch: branch,
    siteFetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      asked.push(req.clone());
      return (await live.handle(req)) ?? new Response("not found", { status: 404 });
    }) as typeof fetch,
  });
  return { live, preview: preview!, asked, previewSite };
}

const page = (path: string, cookie?: string) => new Request(`${PREVIEW}${path}`, { headers: { accept: "text/html,application/xhtml+xml", ...(cookie ? { cookie } : {}) } });

describe("a release preview's lock", () => {
  it("sends someone signed out to sign in and back, and refuses anything else", async () => {
    const { preview } = setup();
    const out = (await preview.gate(page("/pricing?plan=team")))!;
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe(`/outboard?next=${encodeURIComponent("/pricing?plan=team")}`);
    expect(out.headers.get("cache-control")).toBe("no-store");
    const asset = (await preview.gate(new Request(`${PREVIEW}/_astro/pricing.css`)))!;
    expect(asset.status).toBe(401);
    // A cookie that signs in no one is no one.
    expect((await preview.gate(page("/", "outboard_session=forged.token")))!.status).toBe(303);
    // Outboard's own routes and files stay open: signing in goes through them.
    expect(await preview.gate(page("/outboard"))).toBeNull();
    expect(await preview.gate(new Request(`${PREVIEW}/outboard/loader.js`))).toBeNull();
  });

  it("lets someone signed in through, asking the live Outboard once a minute", async () => {
    const { live, preview, asked } = setup();
    const cobie = await signIn(live, "cobie@example.com");
    const session = cobie.cookie.split("; ").find((c) => c.startsWith("outboard_session="))!;
    expect(await preview.gate(page("/pricing", `${session}; theme=dark`))).toBeNull();
    expect(await preview.gate(new Request(`${PREVIEW}/_astro/a.css`, { headers: { cookie: session } }))).toBeNull();
    expect(asked.filter((r) => new URL(r.url).pathname === "/outboard/api/gate")).toHaveLength(1);
    // The question names the preview, and carries only Outboard's cookies.
    expect(asked[0]!.headers.get("x-outboard-forwarded-origin")).toBe(PREVIEW);
    expect(asked[0]!.headers.get("cookie")).toBe(session);
  });

  it("lets the live Outboard's own reads through with its pass, at that preview only", async () => {
    const { live } = setup();
    const cobie = await signIn(live, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });
    // The new-page flow reads the preview's pages from the live Outboard: they come back, not a sign-in.
    const res = (await live.handle(new Request(`${PREVIEW}/outboard/new?path=/careers`, { headers: { cookie: cobie.cookie, "x-outboard-forwarded-origin": PREVIEW, "x-outboard-branch": "outboard/q1" } })))!;
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("release-only.css");
    // A pass for another origin opens nothing here.
    const elsewhere = await new Signer(SECRET).sign({ typ: "pass", aud: "https://outboard-q2-site.acme.workers.dev", exp: Date.now() + 60_000 });
    const { preview } = setup();
    expect((await preview.gate(page("/", `outboard_pass=${elsewhere}`)))!.status).toBe(303);
    const here = await new Signer(SECRET).sign({ typ: "pass", aud: PREVIEW, exp: Date.now() + 60_000 });
    expect(await preview.gate(page("/", `outboard_pass=${here}`))).toBeNull();
    const expired = await new Signer(SECRET).sign({ typ: "pass", aud: PREVIEW, exp: Date.now() - 1 });
    expect((await preview.gate(page("/", `outboard_pass=${expired}`)))!.status).toBe(303);
  });

  it("carries the pass into the agent's pictures", async () => {
    const seen: { url: string; cookies?: { name: string; value: string }[] }[] = [];
    const { outboard } = testOutboard({ capturer: { capture: async (req) => (seen.push(req), new Uint8Array()) } });
    // The MCP capture tool is one way in; every capturer Outboard hands out is the wrapped one.
    const token = await outboard.agentToken("claude");
    const call = await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "capture", arguments: { url: `${ORIGIN}/pricing` } } }) }));
    expect(call!.status).toBe(200);
    expect(seen[0]?.cookies?.[0]?.name).toBe("outboard_pass");
  });

  it("is closed, never open, when the live Outboard can't be asked", async () => {
    const gate = previewGate({ home: ORIGIN, basePath: "/outboard", branch: "outboard/q1", fetch: (async () => { throw new Error("down"); }) as typeof fetch });
    expect((await gate(page("/", "outboard_session=x")))!.status).toBe(503);
  });

  it("locks nothing but a release's preview", async () => {
    // A branch that isn't a release's, and the live deployment itself.
    expect(await setup("feature/x").preview.gate(page("/"))).toBeNull();
    expect(await setup().preview.gate(new Request(`${ORIGIN}/pricing`, { headers: { accept: "text/html" } }))).toBeNull();
    // Without OUTBOARD_URL every deployment is its own Outboard, and nothing is locked.
    const { outboard } = testOutboard({ deployBranch: "outboard/q1" });
    expect(await outboard.gate(page("/"))).toBeNull();
  });
});
