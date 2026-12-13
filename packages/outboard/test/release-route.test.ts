// A release at an address on the site's own domain (Cloudflare Workers):
// the live Worker passes a request at `outboard-q1.acme.com` to that
// release's build on workers.dev, which answers as if asked there — its
// lock, its sign-in and its cookies are the address's own.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseRoute, withOutboard } from "../src/cloudflare/index.js";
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
  const liveWorker = withOutboard(site("live"), () => live);
  const buildWorker = withOutboard(site("release"), () => preview);
  const internet: Request[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    internet.push(req.clone());
    const origin = new URL(req.url).origin;
    if (origin === BUILD) return buildWorker.fetch(req, {}, {});
    if (origin === "https://www.acme.com") return liveWorker.fetch(req, {}, {});
    return new Response("someone else's", { status: 200 });
  });
  /** A browser asking the live Worker, as the wildcard route hands it over. */
  const ask = (url: string, init: { cookie?: string; method?: string; headers?: Record<string, string> } = {}) =>
    liveWorker.fetch(new Request(url, { method: init.method ?? "GET", headers: { accept: "text/html", ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers ?? {}) }, redirect: "manual" }), {}, {});
  return { live, ask, seen, toLive, internet, buildWorker };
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
    expect(a.beside("https://www.acme.com")).toBe(true);
    expect(a.beside(RELEASE)).toBe(false);
    expect(a.beside("https://acme.com")).toBe(false);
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
    // Without the setting the header is dropped, and nothing is passed on.
    vi.stubEnv("OUTBOARD_RELEASE_URL", "");
    expect(await said(BUILD, RELEASE)).toEqual({ url: `${BUILD}/pricing`, header: null });
    expect(await releaseRoute(new Request(`${RELEASE}/pricing`))).toBeNull();
  });

  it("leaves the live site alone, and hands the domain's other subdomains on once", async () => {
    const { ask, seen, internet } = setup();
    expect(await (await ask(`${ORIGIN}/pricing`)).text()).toBe("<h1>live</h1>");
    expect(internet).toHaveLength(0);
    // Another subdomain the wildcard route catches goes on to what answered it before.
    expect(await (await ask("https://blog.acme.com/post")).text()).toBe("someone else's");
    expect(internet.at(-1)!.url).toBe("https://blog.acme.com/post");
    // One that comes back to this Worker (its own second domain) is answered as the site, not passed on again.
    expect(await (await ask("https://www.acme.com/pricing")).text()).toBe("<h1>live</h1>");
    expect(internet.filter((r) => r.url === "https://www.acme.com/pricing")).toHaveLength(1);
    expect(seen).toEqual([`live ${ORIGIN}/pricing`, "live https://www.acme.com/pricing"]);
  });

  it("says so when the release's build doesn't answer", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    const out = await releaseRoute(new Request(`${RELEASE}/pricing`));
    expect((out as Response).status).toBe(502);
  });
});
