// One Outboard for every deployment: a release's preview answers its
// loader and its own build, and forwards everything else to the live
// Outboard, which answers as if asked at the preview — for the site's own
// addresses only.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forwardedFrom, forwardTarget, previewOriginPattern, trustedOrigin } from "../src/server/forward.js";
import { previewAddress } from "../src/server/preview.js";
import { createOutboard, type Outboard } from "../src/server/index.js";
import { ORIGIN, seededStore, signIn, testOutboard } from "./helpers.js";

const PATTERN = "https://{branch}-acme-site.acme.workers.dev";
const PREVIEW = "https://outboard-q1-acme-site.acme.workers.dev";

beforeEach(() => vi.stubEnv("OUTBOARD_PREVIEW_URL", PATTERN));
afterEach(() => vi.unstubAllEnvs());

/** The live Outboard at ORIGIN (a hosted store: releases ride in cookies), and a preview of `outboard/q1` that forwards to it. */
function setup() {
  const store = seededStore();
  const live = testOutboard({ store: { ...store, switchTo: undefined, dirty: undefined, preview: async (b: string) => (b === "outboard/q1" ? { url: PREVIEW, current: true, state: "ready" as const } : null) } as typeof store,
    // The site's own pages, never the network: every page asked for is there.
    siteFetch: (async () => new Response("<!doctype html><title>Page</title>", { status: 200, headers: { "Content-Type": "text/html" } })) as typeof fetch,
  });
  const hops: Request[] = [];
  const preview = createOutboard({
    outboardUrl: ORIGIN,
    deployBranch: "outboard/q1",
    deployCommit: "abc1234",
    // No store, no secret: a preview needs none.
    siteFetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      hops.push(req.clone());
      return (await live.outboard.handle(req)) ?? new Response("not found", { status: 404 });
    }) as typeof fetch,
  });
  return { live: live.outboard, preview, store, hops };
}

/** A request at the preview's address, as a browser there sends it. */
function at(outboard: Outboard, path: string, init: { method?: string; cookie?: string; body?: unknown; origin?: string; headers?: Record<string, string> } = {}) {
  const headers = new Headers({ Origin: init.origin ?? PREVIEW, ...(init.headers ?? {}) });
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  return outboard.handle(new Request(`${PREVIEW}${path}`, { method: init.method ?? "GET", headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) }));
}

describe("one Outboard for every deployment", () => {
  it("knows what a deployment answers itself, and what is forwarded", () => {
    const req = (u: string) => new Request(u);
    expect(forwardTarget(req(`${PREVIEW}/outboard/api/session`), ORIGIN, "/outboard")).toBe(ORIGIN);
    expect(forwardTarget(req(`${PREVIEW}/outboard/overlay.js`), ORIGIN, "/outboard")).toBe(ORIGIN);
    expect(forwardTarget(req(`${PREVIEW}/outboard/api/build`), ORIGIN, "/outboard")).toBeNull();
    expect(forwardTarget(req(`${PREVIEW}/outboard/loader.js`), ORIGIN, "/outboard")).toBeNull();
    expect(forwardTarget(req(`${ORIGIN}/outboard/api/session`), ORIGIN, "/outboard")).toBeNull();
    expect(forwardTarget(req(`${PREVIEW}/outboard/api/session`), undefined, "/outboard")).toBeNull();
  });

  it("trusts only the site's own addresses: the live site, the Outboard and its previews", async () => {
    const own = { siteUrl: "https://acme.com", outboardUrl: ORIGIN, previewUrl: PATTERN };
    expect(trustedOrigin("https://acme.com", own)).toBe(true);
    expect(trustedOrigin(PREVIEW, own)).toBe(true);
    expect(trustedOrigin(await previewAddress(PATTERN, `outboard/${"very-long-release-name-".repeat(4)}`), own)).toBe(true);
    expect(trustedOrigin("https://408c1eff-acme-site.acme.workers.dev", own)).toBe(true);
    expect(trustedOrigin("https://evil.test", own)).toBe(false);
    expect(trustedOrigin("https://outboard-q1-acme-site.acme.workers.dev.evil.test", own)).toBe(false);
    expect(previewOriginPattern(PATTERN)!.test("https://a.b-acme-site.acme.workers.dev")).toBe(false);
    // A host proxy's X-Forwarded-Host counts too; a request's own address doesn't.
    expect(forwardedFrom(new Request(`${ORIGIN}/outboard/api/session`, { headers: { "x-forwarded-host": "acme.com" } }))).toEqual({ origin: "https://acme.com", branch: null });
    expect(forwardedFrom(new Request(`${ORIGIN}/outboard/api/session`))).toBeNull();
  });

  it("answers its own build and loader, and forwards the rest with where it was asked", async () => {
    const { preview, hops } = setup();
    expect(await (await at(preview, "/outboard/api/build"))!.json()).toEqual({ branch: "outboard/q1", commit: "abc1234" });
    expect((await at(preview, "/outboard/loader.js"))!.status).toBe(200);
    expect(hops).toHaveLength(0);
    const res = await at(preview, "/outboard/api/session");
    expect(res!.status).toBe(401);
    expect(hops).toHaveLength(1);
    expect(hops[0]!.url).toBe(`${ORIGIN}/outboard/api/session`);
    expect(hops[0]!.headers.get("x-outboard-forwarded-origin")).toBe(PREVIEW);
    expect(hops[0]!.headers.get("x-outboard-branch")).toBe("outboard/q1");
    expect(hops[0]!.headers.get("origin")).toBe(PREVIEW);
    expect(hops[0]!.redirect).toBe("manual");
  });

  it("is the live Outboard at the preview's address: its release, its cookies, its origin check", async () => {
    const { live, preview } = setup();
    const cobie = await signIn(live, "cobie@example.com");
    const made = await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });
    expect(made.body.slug).toBe("q1");

    // Without a release cookie, the preview's own branch is the release.
    const session = await at(preview, "/outboard/api/session", { cookie: cobie.cookie.replace(/;?\s*outboard_release=[^;]*/, "") });
    expect(session!.status).toBe(200);
    const body = (await session!.json()) as { scope: string };
    expect(body.scope).toBe("q1");
    // Claude Code connects to the Outboard itself, not to a preview that may go;
    // an agent's key is minted on asking, for the preview's release.
    const key = await at(preview, "/outboard/api/agents/claude/token", { method: "POST", cookie: cobie.cookie.replace(/;?\s*outboard_release=[^;]*/, ""), body: {} });
    const minted = (await key!.json()) as { url: string; token: string };
    expect(minted.url).toBe(`${ORIGIN}/outboard/mcp`);
    expect(JSON.parse(Buffer.from(minted.token.split(".")[0]!, "base64url").toString())).toMatchObject({ typ: "agent", agent: "claude", scope: "q1" });
    // Asked at the live address with no cookie, the same person is in general updates.
    expect((await cobie.json("GET", "/outboard/api/session")).body.scope).toBe("main");

    // A write passes the origin check as the preview's, and its cookie comes back for the preview.
    const activate = await at(preview, "/outboard/api/releases/main/activate", { method: "POST", cookie: cobie.cookie, body: { path: "/" } });
    expect(activate!.status).toBe(200);
    expect(activate!.headers.getSetCookie().join("\n")).toMatch(/outboard_release=main; Path=\/; SameSite=Lax; Max-Age=\d+; Secure/);
    const thread = await at(preview, "/outboard/api/threads", { method: "POST", cookie: cobie.cookie, body: { page: { path: "/" }, anchor: null, meta: {}, body: "From the preview" } });
    expect(thread!.status).toBe(201);
  });

  it("answers an address that isn't the site's as itself, never on its behalf", async () => {
    const { live } = setup();
    const cobie = await signIn(live, "cobie@example.com");
    const spoofed = await live.handle(new Request(`${ORIGIN}/outboard/api/threads`, { method: "POST", headers: { Cookie: cobie.cookie, Origin: "https://evil.test", "Content-Type": "application/json", "x-outboard-forwarded-origin": "https://evil.test" }, body: JSON.stringify({ page: { path: "/" }, anchor: null, meta: {}, body: "x" }) }));
    expect(spoofed!.status).toBe(403);
    // Asked for another deployment's build, the live Outboard says nothing.
    const build = await live.handle(new Request(`${ORIGIN}/outboard/api/build`, { headers: { "x-forwarded-host": "outboard-q1-acme-site.acme.workers.dev" } }));
    expect(await build!.json()).toEqual({ branch: null, commit: null });
  });

  it("never forwards a forwarded request: no loop", async () => {
    const { preview, hops } = setup();
    const res = await at(preview, "/outboard/api/session", { headers: { "x-outboard-forwarded-origin": "https://elsewhere.test" } });
    expect(res!.status).toBe(508);
    expect(hops).toHaveLength(0);
  });

  it("passes redirects back as they are, for the browser to follow", async () => {
    const { preview } = setup();
    const res = await at(preview, "/outboard/new?path=/careers");
    expect(res!.status).toBe(303);
    expect(res!.headers.get("location")).toMatch(/^\/outboard\?next=/);
  });

  it("signs someone in on the live site from a release's page, and brings them back to it", async () => {
    const { live, preview } = setup();
    const cobie = await signIn(live, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });

    // Signed out at the preview: to the live site's handoff, for this release and this page.
    const page = (await at(preview, "/outboard?next=%2Fpricing%3Fplan%3Dteam"))!;
    expect(page.status).toBe(303);
    const handoff = new URL(page.headers.get("location")!);
    expect(handoff.origin).toBe(ORIGIN);
    expect(handoff.pathname).toBe("/outboard/handoff");
    expect(handoff.searchParams.get("scope")).toBe("q1");
    expect(handoff.searchParams.get("path")).toBe("/pricing?plan=team");

    // Signed out at the live site too: sign in there, the handoff kept as where to go next.
    const anon = (await live.handle(new Request(handoff)))!;
    const signin = new URL(anon.headers.get("location")!, ORIGIN);
    expect(signin.pathname).toBe("/outboard");
    expect(signin.searchParams.get("next")).toBe("/outboard/handoff?scope=q1&path=%2Fpricing%3Fplan%3Dteam");

    // Signed in at the live site: no Continue to press, straight on to the handoff …
    const on = await cobie.call("GET", `/outboard?next=${encodeURIComponent(signin.searchParams.get("next")!)}`);
    expect(on.status).toBe(303);
    expect(on.headers.get("location")).toBe("/outboard/handoff?scope=q1&path=%2Fpricing%3Fplan%3Dteam");
    // … which signs them in at the preview, back on the page they were sent.
    const go = await cobie.call("GET", on.headers.get("location")!);
    const callback = new URL(go.headers.get("location")!);
    expect(callback.origin).toBe(PREVIEW);
    const landed = (await at(preview, `${callback.pathname}${callback.search}`))!;
    expect(landed.status).toBe(303);
    expect(landed.headers.get("location")).toBe("/pricing?plan=team");
    const cookies = landed.headers.getSetCookie().map((c) => c.split(";")[0]!);
    expect(cookies.some((c) => c.startsWith("outboard_session="))).toBe(true);
    expect(cookies).toContain("outboard_release=q1");

    // Signed in at the preview, its sign-in page is its own, as before.
    const there = (await at(preview, "/outboard?next=%2F", { cookie: cookies.join("; ") }))!;
    expect(there.status).toBe(200);
    // And any other next on the live site still shows the page with Continue.
    expect((await cobie.call("GET", "/outboard?next=%2Fpricing")).status).toBe(200);

    // Signing out at the preview goes on to sign out of the live site, then back to the page …
    const out = (await at(preview, "/outboard/api/auth/signout", { method: "POST", cookie: cookies.join("; "), body: { next: "/pricing?plan=team" } }))!;
    const then = new URL(((await out.json()) as { then: string }).then);
    expect(`${then.origin}${then.pathname}`).toBe(`${ORIGIN}/outboard/auth/signout`);
    const home = await cobie.call("GET", `${then.pathname}${then.search}`);
    expect(home.headers.get("location")).toBe(`${PREVIEW}/pricing?plan=team`);
    expect(home.headers.getSetCookie().some((c) => c.startsWith("outboard_session=;"))).toBe(true);
    // … and so does a preview's session from before sessions said where they came from.
    const ana = await signIn(live, "ana@example.com");
    const older = (await at(preview, "/outboard/api/auth/signout", { method: "POST", cookie: ana.cookie, body: {} }))!;
    expect(new URL(((await older.json()) as { then: string }).then).origin).toBe(ORIGIN);
  });

  it("keeps the live site's own sign-in, and a preview of no release, as they were", async () => {
    const { live } = setup();
    expect((await live.handle(new Request(`${ORIGIN}/outboard?next=%2F`)))!.status).toBe(200);
    // A branch that isn't a release's: signed in where it is, as before.
    const other = (await live.handle(new Request(`${ORIGIN}/outboard?next=%2F`, { headers: { "x-outboard-forwarded-origin": PREVIEW, "x-outboard-branch": "feature/x" } })))!;
    expect(other.status).toBe(200);
  });
});
