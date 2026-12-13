// A release at an address on the site's own domain (Cloudflare Workers):
// a router Worker with no assets holds the wildcard route and hands a
// request at `outboard-q1.acme.com` to the live Worker, which passes it to
// that release's build on workers.dev, which answers as if asked there —
// its lock, its sign-in and its cookies are the address's own.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseRoute, withOutboard } from "../src/cloudflare/index.js";
import router, { releaseHost } from "../src/cloudflare/router.js";
import { trustedOrigin } from "../src/server/forward.js";
import { githubStoreFromEnv as hostedStore } from "../src/server/hosted.js";
import { pagesOf, previewAddress, releaseAddresses } from "../src/server/preview.js";
import { createOutboard } from "../src/server/index.js";
import { ORIGIN, seededStore, signIn, testOutboard } from "./helpers.js";

const PATTERN = "https://{branch}-acme-site.acme.workers.dev";
const BUILD = "https://outboard-q1-acme-site.acme.workers.dev";
const RELEASES = "https://{branch}.acme.com";
const RELEASE = "https://outboard-q1.acme.com";

beforeEach(() => {
  vi.stubEnv("OUTBOARD_PREVIEW_URL", PATTERN);
  vi.stubEnv("OUTBOARD_RELEASE_URL", RELEASES);
  vi.stubEnv("OUTBOARD_URL", ORIGIN);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The live Worker at ORIGIN and the Worker version built from `outboard/q1`,
 *  with the internet between them: the build's workers.dev address, and
 *  whatever else the zone's other subdomains reach. */
function setup() {
  const store = seededStore();
  const live = testOutboard({
    outboardUrl: ORIGIN,
    store: { ...store, switchTo: undefined, dirty: undefined, preview: async (b: string) => (b === "outboard/q1" ? { url: RELEASE, reads: BUILD, current: true, state: "ready" as const } : null) } as typeof store,
  }).outboard;
  const toLive: Request[] = [];
  const preview = createOutboard({
    outboardUrl: ORIGIN,
    deployBranch: "outboard/q1",
    deployCommit: "abc1234",
    siteFetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      toLive.push(req.clone());
      return (await live.handle(req)) ?? new Response("not found", { status: 404 });
    }) as typeof fetch,
  });
  const seen: string[] = [];
  const site = (name: string) => ({ fetch: async (req: Request) => (seen.push(`${name} ${req.url}`), new Response(`<h1>${name}</h1>`, { headers: { "Content-Type": "text/html" } })) });
  const liveCode = withOutboard(site("live"), () => live);
  // The live Worker as Cloudflare runs it: its static files answer before
  // its code, at any address, for every path but Outboard's own.
  const liveWorker = { fetch: async (req: Request, env: unknown, ctx: unknown) => (new URL(req.url).pathname.startsWith("/outboard/") || new URL(req.url).pathname === "/outboard" ? liveCode.fetch(req, env, ctx) : (seen.push(`live file ${req.url}`), new Response("<h1>live file</h1>", { headers: { "Content-Type": "text/html" } }))) };
  const buildWorker = withOutboard(site("release"), () => preview);
  const internet: Request[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    internet.push(req.clone());
    const origin = new URL(req.url).origin;
    if (origin === BUILD) return buildWorker.fetch(req, {}, {});
    return new Response("someone else's", { status: 200 });
  });
  /** A browser asking at an address under the domain: the wildcard route
   *  runs the router, which has the live Worker bound. */
  const ask = (url: string, init: { cookie?: string; method?: string; headers?: Record<string, string> } = {}) =>
    router.fetch(new Request(url, { method: init.method ?? "GET", headers: { accept: "text/html", ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers ?? {}) }, redirect: "manual" }), { OUTBOARD_SITE: { fetch: (req: Request) => liveWorker.fetch(req, {}, {}) } });
  return { live, ask, seen, toLive, internet, buildWorker, liveWorker };
}

describe("a release's address on the site's own domain", () => {
  it("maps a release's address to its build and back, and no other name", async () => {
    const a = releaseAddresses(PATTERN, RELEASES)!;
    expect(a.open(BUILD)).toBe(RELEASE);
    expect(a.behind(RELEASE)).toBe(BUILD);
    expect(a.open("https://outboard-general-acme-site.acme.workers.dev")).toBe("https://outboard-general.acme.com");
    // A branch that isn't Outboard's keeps its workers.dev address, and no other subdomain is a release.
    expect(a.open("https://feature-x-acme-site.acme.workers.dev")).toBeNull();
    expect(a.behind("https://www.acme.com")).toBeNull();
    expect(a.behind("https://outboard-q1.evil.com")).toBeNull();
    expect(a.behind("https://outboard-q1.acme.com.evil.com")).toBeNull();
    expect(releaseHost("outboard-q1.acme.com")).toBe(true);
    expect(releaseHost("www.acme.com")).toBe(false);
    expect(releaseHost("outboard.acme.com")).toBe(false);
    // A name cut to fit workers.dev keeps the same alias here.
    const long = await previewAddress(PATTERN, `outboard/${"very-long-release-name-".repeat(4)}`);
    expect(a.behind(a.open(long)!)).toBe(long);
    // Unusable patterns are refused, not guessed at.
    expect(releaseAddresses(PATTERN, "https://acme.com/{branch}")).toBeNull();
    expect(releaseAddresses(PATTERN, "http://{branch}.acme.com")).toBeNull();
    expect(() => hostedStore({ OUTBOARD_GITHUB_REPO: "acme/site", OUTBOARD_GITHUB_TOKEN: "t", OUTBOARD_RELEASE_URL: RELEASES })).toThrow(/OUTBOARD_PREVIEW_URL/);
    expect(() => hostedStore({ OUTBOARD_GITHUB_REPO: "acme/site", OUTBOARD_GITHUB_TOKEN: "t", OUTBOARD_PREVIEW_URL: PATTERN, OUTBOARD_RELEASE_URL: "https://acme.com/{branch}" })).toThrow(/OUTBOARD_RELEASE_URL/);
  });

  it("is believed as the site's own only for a release", () => {
    const own = { siteUrl: "https://acme.com", outboardUrl: ORIGIN, previewUrl: PATTERN, releaseUrl: RELEASES };
    expect(trustedOrigin(RELEASE, own)).toBe(true);
    expect(trustedOrigin(BUILD, own)).toBe(true);
    expect(trustedOrigin("https://www.acme.com", own)).toBe(false);
    expect(trustedOrigin("https://blog.acme.com", own)).toBe(false);
    expect(trustedOrigin(RELEASE, { ...own, releaseUrl: undefined })).toBe(false);
  });

  it("keeps Outboard's own reads on the build, and gives people the release's address", async () => {
    const store = { preview: async () => ({ url: RELEASE, reads: BUILD, current: true, state: "ready" as const }) };
    expect(await pagesOf(store as never, "outboard/q1", ORIGIN)).toEqual({ origin: BUILD });
  });

  it("locks the release to the team at its own address", async () => {
    const { ask, seen, toLive } = setup();
    const out = await ask(`${RELEASE}/pricing?plan=team`);
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe(`/outboard?next=${encodeURIComponent("/pricing?plan=team")}`);
    expect(out.headers.get("x-robots-tag")).toBe("noindex");
    expect(seen).toEqual([]);
    // Anything but a page is refused outright.
    expect((await ask(`${RELEASE}/_astro/a.css`, { headers: { accept: "text/css" } })).status).toBe(401);
    expect(toLive).toHaveLength(0);
  });

  it("signs someone in on the live site and brings them back to the release's address", async () => {
    const { live, ask, seen, toLive } = setup();
    const cobie = await signIn(live, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });

    // Signed out at the release's address: on to the live site's handoff, for this release and page.
    const signin = await ask(`${RELEASE}/outboard?next=%2Fpricing`);
    expect(signin.status).toBe(303);
    const handoff = new URL(signin.headers.get("location")!);
    expect(handoff.origin).toBe(ORIGIN);
    expect(handoff.searchParams.get("scope")).toBe("q1");
    // The live Outboard was asked on the release's behalf, by name.
    expect(toLive.at(-1)!.headers.get("x-outboard-forwarded-origin")).toBe(RELEASE);

    // Signed in there, the handoff comes back to the release's address, never workers.dev …
    const go = await cobie.call("GET", `${handoff.pathname}${handoff.search}`);
    const callback = new URL(go.headers.get("location")!);
    expect(callback.origin).toBe(RELEASE);
    // … where the session is the address's own.
    const landed = await ask(callback.href);
    expect(landed.status).toBe(303);
    expect(landed.headers.get("location")).toBe("/pricing");
    const cookies = landed.headers.getSetCookie().map((c) => c.split(";")[0]!);
    expect(cookies.some((c) => c.startsWith("outboard_session="))).toBe(true);
    expect(landed.headers.getSetCookie().every((c) => !/domain=/i.test(c))).toBe(true);

    // And the release's pages open, served by its build as the address asked.
    const page = await ask(`${RELEASE}/pricing`, { cookie: cookies.join("; ") });
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<h1>release</h1>");
    // Never the live site's own file of the same name.
    expect(seen).toEqual([`release ${RELEASE}/pricing`]);
    // A token made for the release's address opens nothing at the build's own.
    const { buildWorker } = setup();
    const direct = await buildWorker.fetch(new Request(`${BUILD}${callback.pathname}${callback.search}`, { headers: { accept: "text/html" } }), {}, {});
    expect(direct.headers.getSetCookie().some((c) => c.startsWith("outboard_session="))).toBe(false);
  });

  it("believes the passed-on address only when it is the build's own release", async () => {
    const said = async (origin: string, header: string) => {
      const out = await releaseRoute(new Request(`${origin}/pricing`, { headers: { "x-outboard-release-origin": header } }));
      return out instanceof Request ? { url: out.url, header: out.headers.get("x-outboard-release-origin") } : out;
    };
    expect(await said(BUILD, RELEASE)).toEqual({ url: `${RELEASE}/pricing`, header: null });
    // Another release's address, or anyone else's, changes nothing but the header.
    expect(await said(BUILD, "https://outboard-q2.acme.com")).toEqual({ url: `${BUILD}/pricing`, header: null });
    expect(await said(BUILD, "https://evil.test")).toEqual({ url: `${BUILD}/pricing`, header: null });
    expect(await said("https://acme-site.acme.workers.dev", RELEASE)).toEqual({ url: "https://acme-site.acme.workers.dev/pricing", header: null });
    // Without the setting the header is dropped.
    vi.stubEnv("OUTBOARD_RELEASE_URL", "");
    expect(await said(BUILD, RELEASE)).toEqual({ url: `${BUILD}/pricing`, header: null });
    expect(await releaseRoute(new Request(`${RELEASE}/pricing`))).toBeNull();
  });

  it("passes on only what the router handed over at a release's address", async () => {
    const { liveWorker, internet } = setup();
    // The handing-over path at the live site's own address, or any that isn't a release's, reaches no build.
    for (const origin of [ORIGIN, "https://www.acme.com", "https://outboard-q1.evil.com"]) {
      const res = await liveWorker.fetch(new Request(`${origin}/outboard/~release/pricing`, { headers: { "x-outboard-release-origin": RELEASE } }), {}, {});
      expect(res.status).toBe(404);
    }
    expect(internet).toHaveLength(0);
    // Without the setting, a release's address reaches none either.
    vi.stubEnv("OUTBOARD_RELEASE_URL", "");
    expect((await liveWorker.fetch(new Request(`${RELEASE}/outboard/~release/pricing`), {}, {})).status).toBe(404);
  });

  it("leaves the live site and the domain's other subdomains as they were", async () => {
    const { ask, seen, internet, liveWorker } = setup();
    // The live site is never the router's: its files are served as ever.
    expect(await (await liveWorker.fetch(new Request(`${ORIGIN}/pricing`), {}, {})).text()).toBe("<h1>live file</h1>");
    expect(internet).toHaveLength(0);
    // Another subdomain the wildcard route catches goes on to what answered it before, untouched.
    const res = await ask("https://files.acme.com/report.pdf", { cookie: "a=1" });
    expect(await res.text()).toBe("someone else's");
    expect(internet).toHaveLength(1);
    expect(internet[0]!.url).toBe("https://files.acme.com/report.pdf");
    expect(internet[0]!.headers.get("x-outboard-release-origin")).toBeNull();
    expect(seen).toEqual([`live file ${ORIGIN}/pricing`]);
    // A router with nothing bound passes everything on.
    expect(await (await router.fetch(new Request(`${RELEASE}/pricing`), {})).text()).toBe("someone else's");
  });

  it("sends sign-in to where Outboard runs, whatever the site calls its own address", async () => {
    // A site still on staging: its canonical address is a domain it hasn't moved to.
    const store = seededStore();
    const live = testOutboard({ outboardUrl: "https://staging.acme.com", siteUrl: "https://www.acme.com", dev: false, store: { ...store, switchTo: undefined, dirty: undefined, preview: async () => ({ url: RELEASE, reads: BUILD, current: true, state: "ready" as const }) } as typeof store }).outboard;
    vi.stubEnv("OUTBOARD_URL", "https://staging.acme.com");
    const res = (await live.handle(new Request("https://staging.acme.com/outboard?next=%2Fwork", { headers: { accept: "text/html", "x-outboard-forwarded-origin": RELEASE, "x-outboard-branch": "outboard/q1" } })))!;
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).origin).toBe("https://staging.acme.com");
    expect(new URL(res.headers.get("location")!).pathname).toBe("/outboard/handoff");
  });

  it("says so, once, when a release's build is older than its address", async () => {
    const { live } = setup();
    const cobie = await signIn(live, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });
    const go = await cobie.call("GET", "/outboard/handoff?scope=q1&path=%2Fpricing");
    const callback = new URL(go.headers.get("location")!);
    expect(callback.origin).toBe(RELEASE);
    // An old build doesn't take the passed-on address: it asks the live Outboard as its workers.dev self.
    const res = (await live.handle(new Request(`${ORIGIN}${callback.pathname}${callback.search}`, { headers: { accept: "text/html", "x-outboard-forwarded-origin": BUILD, "x-outboard-branch": "outboard/q1" } })))!;
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("built before releases had their own address");
    expect(res.headers.getSetCookie()).toEqual([]);
    // A token for anywhere else is only refused, as before.
    const other = (await live.handle(new Request(`${ORIGIN}${callback.pathname}${callback.search}`, { headers: { accept: "text/html", "x-outboard-forwarded-origin": "https://outboard-q2-acme-site.acme.workers.dev" } })))!;
    expect(other.status).toBe(303);
  });

  it("carries a post through to the release's build", async () => {
    const { liveWorker, toLive } = setup();
    const res = await router.fetch(new Request(`${RELEASE}/outboard/api/auth/start`, { method: "POST", headers: { "Content-Type": "application/json", Origin: RELEASE }, body: JSON.stringify({ email: "cobie@example.com", next: "/pricing" }) }), { OUTBOARD_SITE: { fetch: (req: Request) => liveWorker.fetch(req, {}, {}) } });
    expect(res.status).toBe(200);
    expect(toLive.at(-1)!.headers.get("x-outboard-forwarded-origin")).toBe(RELEASE);
    expect(await toLive.at(-1)!.json()).toMatchObject({ email: "cobie@example.com" });
  });

  it("says so when the release's build doesn't answer", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    const out = await releaseRoute(new Request(`${RELEASE}/outboard/~release/pricing`));
    expect((out as Response).status).toBe(502);
  });
});
