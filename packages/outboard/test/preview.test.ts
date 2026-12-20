// A release's preview on a hosted site: where its pages render, the
// handoff that takes a signed-in person there, and the scope a preview
// deployment starts in.

import { describe, expect, it } from "vitest";
import { pagesOf } from "../src/server/preview.js";
import type { Preview, RepoStore } from "../src/server/store.js";
import { CONFIG, ORIGIN, seededStore, signIn, testOutboard } from "./helpers.js";

const PREVIEW = "https://q1-abc.preview.test";

/** The repository as a hosted deployment sees it: no checkout, builds reported by the host. */
function deployment(store: ReturnType<typeof seededStore>, previews: Record<string, Preview | null>, branch?: string) {
  return {
    ...store,
    switchTo: undefined,
    dirty: undefined,
    preview: async (b: string) => previews[b] ?? null,
    ...(branch ? { currentBranch: async () => branch } : {}),
  } as RepoStore;
}

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]!);

describe("pagesOf", () => {
  const local = { ...seededStore(), preview: async () => ({ url: PREVIEW, current: true, state: "ready" as const }) } as RepoStore;

  it("is the site when the working tree holds the branch", async () => {
    expect(await pagesOf(local, "main", ORIGIN)).toEqual({ origin: ORIGIN });
  });

  it("is the draft's preview on a hosted site, waiting for its newest change to build", async () => {
    const answers: Preview[] = [
      { url: PREVIEW, current: false, state: "building" },
      { url: "https://q1-def.preview.test/", current: true, state: "ready" },
    ];
    let asked = 0;
    const store = { ...deployment(seededStore(), {}), preview: async () => answers[Math.min(asked++, 1)]! } as RepoStore;
    const slept: number[] = [];
    const sleep = async (ms: number) => void slept.push(ms);
    expect(await pagesOf(store, "outboard/q1", ORIGIN, { waitMs: 60_000, pollMs: 5_000, sleep })).toEqual({ origin: "https://q1-def.preview.test" });
    expect(slept).toEqual([5_000]);
  });

  it("waits for a build the host hasn't reported yet, right after a commit", async () => {
    const answers: Preview[] = [
      { url: PREVIEW, current: false, state: "none" },
      { url: PREVIEW, current: false, state: "building" },
      { url: "https://q1-ghi.preview.test", current: true, state: "ready" },
    ];
    let asked = 0;
    const store = { ...deployment(seededStore(), {}), preview: async () => answers[Math.min(asked++, 2)]! } as RepoStore;
    const slept: number[] = [];
    expect(await pagesOf(store, "outboard/q1", ORIGIN, { waitMs: 60_000, pollMs: 1_000, sleep: async (ms) => void slept.push(ms) })).toEqual({ origin: "https://q1-ghi.preview.test" });
    expect(slept).toHaveLength(2);
  });

  it("says so when the newest change isn't there", async () => {
    const at = (p: Preview | null) => pagesOf(deployment(seededStore(), { "outboard/q1": p }), "outboard/q1", ORIGIN);
    expect(await at({ url: PREVIEW, current: false, state: "building" })).toEqual({ origin: PREVIEW, note: expect.stringMatching(/hasn’t built yet/) });
    expect(await at({ url: PREVIEW, current: false, state: "failed" })).toEqual({ origin: PREVIEW, note: expect.stringMatching(/didn’t build/) });
    expect(await at({ url: null, current: false, state: "building" })).toEqual({ origin: ORIGIN, note: expect.stringMatching(/published pages/) });
    expect(await at(null)).toEqual({ origin: ORIGIN, note: expect.stringMatching(/reports no preview builds/) });
  });

  it("carries a failed build's error lines when the host gives them", async () => {
    const failed: Preview = { url: PREVIEW, current: false, state: "failed" };
    const withLog = { ...deployment(seededStore(), { "outboard/q1": failed }), buildLog: async () => "error: Expected \">\" but found \"<\"" } as RepoStore;
    expect(await pagesOf(withLog, "outboard/q1", ORIGIN)).toEqual({ origin: PREVIEW, note: expect.stringMatching(/didn’t build/), log: 'error: Expected ">" but found "<"' });
    // A log that can't be read changes nothing.
    const broken = { ...deployment(seededStore(), { "outboard/q1": failed }), buildLog: async () => Promise.reject(new Error("no")) } as RepoStore;
    expect(await pagesOf(broken, "outboard/q1", ORIGIN)).toEqual({ origin: PREVIEW, note: expect.stringMatching(/didn’t build/) });
    // A build still under way has no failure to explain.
    let asked = 0;
    const building = { ...deployment(seededStore(), { "outboard/q1": { url: PREVIEW, current: false, state: "building" } }), buildLog: async () => (asked++, "x") } as RepoStore;
    expect(await pagesOf(building, "outboard/q1", ORIGIN)).not.toHaveProperty("log");
    expect(asked).toBe(0);
  });
});

describe("the handoff to a release's preview", () => {
  it("takes a signed-in person to the preview, signed in and in that release, and back", async () => {
    const store = seededStore();
    const site = testOutboard({ store: deployment(store, { "outboard/q1": { url: PREVIEW, current: true, state: "ready" } }) }).outboard;
    const cobie = await signIn(site, "cobie@example.com");
    const created = await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });
    expect(created.status).toBe(201);
    cobie.cookie += `; ${created.res.headers.get("set-cookie")!.split(";")[0]}`;
    expect((await cobie.json("GET", "/outboard/api/session")).body.preview).toEqual({ url: PREVIEW, current: true, state: "ready" });
    // A new release has changed nothing of the site's: it is the live site (Live, nothing to publish).
    expect((await cobie.json("GET", "/outboard/api/session")).body.changed).toBe(0);
    await store.commit("outboard/q1", [{ path: "src/pages/pricing.astro", content: new TextEncoder().encode("<h1>New</h1>") }], "A change", { name: "Cobie", email: "cobie@example.com" });
    expect((await cobie.json("GET", "/outboard/api/session")).body.changed).toBe(1);

    // Picking the release answers with the preview's own sign-in link: one hop.
    const picked = await cobie.json("POST", "/outboard/api/releases/q1/activate", { path: "/pricing" });
    expect(picked.body.active).toBe("q1");
    const callback = new URL(picked.body.go);
    expect(callback.origin).toBe(PREVIEW);
    expect(callback.pathname).toBe("/outboard/auth/callback");
    // The handoff route (a link from elsewhere) lands on the same kind of link.
    const out = await cobie.call("GET", "/outboard/handoff?scope=q1&path=%2Fpricing");
    expect(out.status).toBe(303);
    expect(new URL(out.headers.get("location")!).pathname).toBe("/outboard/auth/callback");

    // The preview deployment: the same repository and secret, on the release's branch.
    const preview = testOutboard({ store: deployment(store, { "outboard/q1": { url: PREVIEW, current: true, state: "ready" } }, "outboard/q1") }).outboard;
    const landed = (await preview.handle(new Request(callback)))!;
    expect(landed.status).toBe(303);
    expect(landed.headers.get("location")).toBe("/pricing");
    const cookies = cookiesOf(landed);
    expect(cookies.some((c) => c.startsWith("outboard_session="))).toBe(true);
    expect(cookies).toContain("outboard_release=q1");
    const session = (await preview.handle(new Request(`${PREVIEW}/outboard/api/session`, { headers: { cookie: cookies.join("; ") } })))!;
    expect((await session.json()).scope).toBe("q1");
    // Without a choice of release, a preview deployment is in its own release.
    const plain = (await preview.handle(new Request(`${PREVIEW}/outboard/api/session`, { headers: { cookie: cookies.filter((c) => !c.startsWith("outboard_release")).join("; ") } })))!;
    expect((await plain.json()).scope).toBe("q1");

    // A release without the page being left: its homepage, not a 404. A page it can't ask about stays as asked.
    const again = new URL((await cobie.json("POST", "/outboard/api/releases/q1/activate", { path: "/only-live" })).body.go);
    const asked: string[] = [];
    const without = testOutboard({
      store: deployment(store, { "outboard/q1": { url: PREVIEW, current: true, state: "ready" } }, "outboard/q1"),
      siteFetch: (async (input: string | URL | Request) => {
        asked.push(String(input instanceof Request ? input.url : input));
        return new Response("Not found", { status: 404 });
      }) as typeof fetch,
    }).outboard;
    const home = (await without.handle(new Request(again)))!;
    expect(home.status).toBe(303);
    expect(home.headers.get("location")).toBe("/");
    expect(asked).toContain(`${PREVIEW}/only-live`);

    // The token is good only at the origin it names.
    const replayed = (await site.handle(new Request(`${ORIGIN}/outboard/auth/callback${callback.search}`)))!;
    expect(replayed.headers.get("location")).toMatch(/\?error=expired/);

    // Back to general feedback: the site itself.
    const back = (await preview.handle(new Request(`${PREVIEW}/outboard/handoff?scope=main&path=/`, { headers: { cookie: cookies.join("; ") } })))!;
    expect(new URL(back.headers.get("location")!).origin).toBe(new URL(CONFIG.site.url).origin);
  });

  it("signs out of the live site too when signing out on the preview, and back to the page", async () => {
    const store = seededStore();
    const previews = { "outboard/q1": { url: PREVIEW, current: true, state: "ready" as const } };
    const site = testOutboard({ store: deployment(store, previews) }).outboard;
    const cobie = await signIn(site, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });
    const picked = await cobie.json("POST", "/outboard/api/releases/q1/activate", { path: "/analytics" });
    const preview = testOutboard({ store: deployment(store, previews, "outboard/q1") }).outboard;
    const there = cookiesOf((await preview.handle(new Request(picked.body.go)))!).join("; ");

    const out = (await preview.handle(new Request(`${PREVIEW}/outboard/api/auth/signout`, { method: "POST", headers: { cookie: there, "content-type": "application/json" }, body: JSON.stringify({ next: "/analytics?range=90" }) })))!;
    expect(out.headers.getSetCookie().some((c) => c.startsWith("outboard_session=;"))).toBe(true);
    const then = new URL((await out.json()).then);
    expect(then.origin).toBe(ORIGIN);
    expect(then.pathname).toBe("/outboard/auth/signout");

    // The token is good only at the origin it names, and not without it.
    const wrong = (await preview.handle(new Request(`${PREVIEW}/outboard/auth/signout${then.search}`, { headers: { cookie: there } })))!;
    expect(wrong.headers.get("location")).toBe("/outboard");
    expect(wrong.headers.getSetCookie()).toEqual([]);
    const bare = await cobie.call("GET", "/outboard/auth/signout");
    expect(bare.headers.get("location")).toBe("/outboard");
    expect(bare.headers.getSetCookie()).toEqual([]);
    // Someone else's session in that browser is left alone.
    const ana = await signIn(site, "ana@example.com");
    const other = await ana.call("GET", `/outboard/auth/signout${then.search}`);
    expect(other.headers.get("location")).toBe(`${PREVIEW}/analytics?range=90`);
    expect(other.headers.getSetCookie()).toEqual([]);

    // The live site's session ends, cookie and all, and the browser is back on the page.
    const home = await cobie.call("GET", `/outboard/auth/signout${then.search}`);
    expect(home.status).toBe(303);
    expect(home.headers.get("location")).toBe(`${PREVIEW}/analytics?range=90`);
    expect(home.headers.getSetCookie().some((c) => c.startsWith("outboard_session=;"))).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect((await cobie.json("GET", "/outboard/api/session")).status).toBe(401);

    // A session that began on the site signs out where it is.
    const plain = await ana.json("POST", "/outboard/api/auth/signout", { next: "/pricing" });
    expect(plain.body).toEqual({ ok: true });
  });

  it("stays put when the release has no preview, and asks for sign-in first", async () => {
    const { outboard } = testOutboard({ store: deployment(seededStore(), {}) });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Q1" });
    const picked = await cobie.json("POST", "/outboard/api/releases/q1/activate", { path: "/pricing" });
    expect(picked.body).toEqual({ active: "q1", go: null });
    const here = await cobie.call("GET", "/outboard/handoff?scope=q1&path=/pricing");
    expect(here.headers.get("location")).toBe("/pricing");
    expect(here.headers.get("set-cookie")).toMatch(/^outboard_release=q1;/);
    expect((await cobie.call("GET", "/outboard/handoff?scope=nope&path=/")).status).toBe(404);
    const anon = (await outboard.handle(new Request(`${ORIGIN}/outboard/handoff?scope=q1&path=/pricing`)))!;
    // Signing in leads on to the same handoff, so the release isn't lost.
    expect(anon.headers.get("location")).toBe(`/outboard?next=${encodeURIComponent("/outboard/handoff?scope=q1&path=%2Fpricing")}`);
  });
});
