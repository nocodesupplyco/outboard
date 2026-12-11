import { describe, expect, it, vi } from "vitest";
import { client, ORIGIN, PNG_1PX, signIn, testOutboard } from "./helpers.js";
import { servedLoader } from "../src/server/assets.js";

const PREVIEW_ORIGIN = "https://outboard-q1-site.example.workers.dev";
import type { Thread } from "../src/server/types.js";

const newThread = (body: string, extra: Record<string, unknown> = {}) => ({
  page: { path: "/pricing", title: "Pricing" },
  anchor: { selector: "main > h2", offset: { x: 0.3, y: 0.5 }, text: "Plans", tag: "H2", classes: ["k-title"], source: { file: "src/pricing.astro", line: 42, column: 7 }, field: { entry: "pages/pricing", path: "b.plans.title" }, quote: { exact: " every team ", prefix: "Plans for", suffix: "", extra: 1 }, junk: "dropped" },
  meta: { url: `${ORIGIN}/pricing`, viewport: { width: 390, height: 844, dpr: 3 }, scroll: { x: 0, y: 812 }, browser: "Safari 18 · iOS", colorScheme: "light", evil: "<script>" },
  body,
  ...extra,
});

describe("routing", () => {
  it("returns null outside the base path so hosts fall through", async () => {
    const { outboard } = testOutboard();
    expect(await outboard.handle(new Request(`${ORIGIN}/pricing`))).toBeNull();
    expect(await outboard.handle(new Request(`${ORIGIN}/outboardical`))).toBeNull();
    expect((await outboard.handle(new Request(`${ORIGIN}/outboard/nope`)))!.status).toBe(404);
  });

  it("honours a custom base path", async () => {
    const { outboard } = testOutboard({ basePath: "/_outboard/" });
    expect(outboard.basePath).toBe("/_outboard");
    expect(await outboard.handle(new Request(`${ORIGIN}/outboard`))).toBeNull();
    expect((await outboard.handle(new Request(`${ORIGIN}/_outboard`)))!.status).toBe(200);
  });

  it("serves the loader, the overlay and the font", async () => {
    const { outboard } = testOutboard();
    const loader = (await outboard.handle(new Request(`${ORIGIN}/outboard/loader.js`)))!;
    expect(loader.status).toBe(200);
    expect(loader.headers.get("content-type")).toContain("javascript");
    expect((await loader.text()).length).toBeLessThan(1536);
    expect((await outboard.handle(new Request(`${ORIGIN}/outboard/overlay.js`)))!.status).toBe(200);
    const font = (await outboard.handle(new Request(`${ORIGIN}/outboard/fonts/Geist-latin.woff2`)))!;
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(font.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("keeps the overlay out of a tab opened by Open live site", async () => {
    const { outboard } = testOutboard();
    const loader = await (await outboard.handle(new Request(`${ORIGIN}/outboard/loader.js`)))!.text();
    expect(loader).toContain("#outboard=off");
    expect(loader).toContain("outboard_off");
    // …and /outboard, in that tab, brings the dock back.
    expect(await (await outboard.handle(new Request(`${ORIGIN}/outboard`)))!.text()).toContain('sessionStorage.removeItem("outboard_off")');
  });

  it("on a release's build, sends a signed-out visitor to sign in and back; nowhere else", async () => {
    const { outboard } = testOutboard();
    const plain = await (await outboard.handle(new Request(`${ORIGIN}/outboard/loader.js`)))!.text();
    const release = new TextDecoder().decode((await servedLoader("/outboard", "outboard/q1"))!);
    expect(new TextDecoder().decode((await servedLoader("/outboard", "main"))!)).toBe(plain);
    /** Run a loader as a page at /pricing?plan=team#top would: where it sends the visitor, if anywhere. */
    const run = (code: string, opts: { cookie?: string; webdriver?: boolean } = {}) => {
      let went: string | null = null;
      const location = { hash: "#top", pathname: "/pricing", search: "?plan=team", replace: (to: string) => void (went = to) };
      const sessionStorage = { getItem: () => null, setItem: () => undefined };
      const document = { currentScript: { src: `${PREVIEW_ORIGIN}/outboard/loader.js` }, cookie: opts.cookie ?? "", head: { appendChild: () => undefined }, createElement: () => ({ setAttribute: () => undefined }) };
      const win = { addEventListener: () => undefined };
      new Function("window", "document", "location", "sessionStorage", "navigator", "history", "fetch", "console", code)(win, document, location, sessionStorage, { webdriver: !!opts.webdriver }, {}, () => Promise.resolve(), { error: () => undefined });
      return went;
    };
    expect(run(release)).toBe(`${PREVIEW_ORIGIN}/outboard?next=${encodeURIComponent("/pricing?plan=team#top")}`);
    // The live site's visitors, signed-in people and the agent's pictures stay where they are.
    expect(run(plain)).toBeNull();
    expect(run(release, { cookie: "outboard_on=1" })).toBeNull();
    expect(run(release, { webdriver: true })).toBeNull();
  });

  it("asks for the overlay by its version, which is then kept for good", async () => {
    const { outboard } = testOutboard();
    const loader = await (await outboard.handle(new Request(`${ORIGIN}/outboard/loader.js`)))!.text();
    const v = /overlay\.js\?v=([0-9a-f]{12})/.exec(loader)?.[1];
    expect(v).toBeDefined();
    const asked = (await outboard.handle(new Request(`${ORIGIN}/outboard/overlay.js?v=${v}`)))!;
    expect(asked.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    // Another build's version (a preview's loader, forwarded here) isn't this overlay: not kept.
    const other = (await outboard.handle(new Request(`${ORIGIN}/outboard/overlay.js?v=000000000000`)))!;
    expect(other.headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("loads the overlay as a module, the chunks it imports named in the loader and kept for good", async () => {
    const { outboard } = testOutboard();
    const loader = await (await outboard.handle(new Request(`${ORIGIN}/outboard/loader.js`)))!.text();
    expect(loader).toContain('type="module"');
    const listed = /of"([A-Z0-9,]+)"/.exec(loader)?.[1]?.split(",") ?? [];
    expect(listed.length).toBeGreaterThan(0);
    const overlay = await (await outboard.handle(new Request(`${ORIGIN}/outboard/overlay.js`)))!.text();
    // Every chunk overlay.js imports before it runs is one the loader fetches beside it.
    const imported = [...overlay.matchAll(/from\s*"\.\/overlay-([A-Z0-9]{8})\.js"/g)].map((m) => m[1]);
    expect(imported.length).toBeGreaterThan(0);
    for (const hash of imported) expect(listed).toContain(hash);
    for (const hash of listed) {
      const chunk = (await outboard.handle(new Request(`${ORIGIN}/outboard/overlay-${hash}.js`)))!;
      expect(chunk.status).toBe(200);
      expect(chunk.headers.get("content-type")).toContain("javascript");
      expect(chunk.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    }
    // The views' own chunks, imported when they open, are served the same way.
    const later = [...overlay.matchAll(/import\("\.\/overlay-([A-Z0-9]{8})\.js"\)/g)].map((m) => m[1]!);
    for (const hash of later) expect((await outboard.handle(new Request(`${ORIGIN}/outboard/overlay-${hash}.js`)))!.status).toBe(200);
    expect((await outboard.handle(new Request(`${ORIGIN}/outboard/overlay-AAAAAAAA.js`)))!.status).toBe(404);
    expect((await outboard.handle(new Request(`${ORIGIN}/outboard/overlay-../server/index.js`)))!.status).toBe(404);
  });

  it("says which commit it was built from, with no one signed in", async () => {
    const { outboard } = testOutboard({ deployBranch: "outboard/q1", deployCommit: "b".repeat(40) });
    const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/api/build`)))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ branch: "outboard/q1", commit: "b".repeat(40) });
  });
});

describe("sign-in", () => {
  it("serves an escaped sign-in page", async () => {
    const { outboard } = testOutboard();
    const res = (await outboard.handle(new Request(`${ORIGIN}/outboard?next=${encodeURIComponent('/x"><script>alert(1)</script>')}`)))!;
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Email me a sign-in link");
    expect(html).toContain('type="email" autocomplete="email" autocapitalize="none"');
    expect(html).toContain("/outboard/fonts/Geist-latin.woff2");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("runs the magic-link flow and sets both cookies", async () => {
    const { outboard } = testOutboard();
    const anon = client(outboard);
    const start = await anon.json("POST", "/outboard/api/auth/start", { email: "Cobie@Example.com", next: "/pricing#outboard=main/1" });
    expect(start.status).toBe(200);
    expect(start.body.ok).toBe(true);
    expect(start.body.devLink).toMatch(/^http:\/\/localhost:4400\/outboard\/auth\/callback\?token=/);
    const cb = (await outboard.handle(new Request(start.body.devLink)))!;
    expect(cb.status).toBe(303);
    expect(cb.headers.get("location")).toBe("/pricing#outboard=main/1");
    const cookies = cb.headers.getSetCookie();
    expect(cookies.find((c) => c.startsWith("outboard_session="))).toMatch(/HttpOnly/);
    expect(cookies.find((c) => c.startsWith("outboard_on=1"))).not.toMatch(/HttpOnly/);
    const me = client(outboard, cookies.map((c) => c.split(";")[0]).join("; "));
    const signedIn = await (await me.call("GET", "/outboard")).text();
    expect(signedIn).toContain("signed in");
    expect(signedIn).toContain("Cobie Moss");
  });

  it("keeps the link in the terminal once the site has a live address", async () => {
    const { localSite } = await import("../src/server/index.js");
    for (const address of [undefined, "", "http://localhost:4400", "http://127.0.0.1:4321/", "http://[::1]:3000"]) expect(localSite(address), String(address)).toBe(true);
    for (const address of ["https://www.example.com", "http://192.168.1.20:4400", "not an address"]) expect(localSite(address), address).toBe(false);
    const { outboard } = testOutboard({ siteUrl: "https://www.example.com" });
    const start = await client(outboard).json("POST", "/outboard/api/auth/start", { email: "ana@example.com" });
    expect(start.body).toEqual({ ok: true });
  });

  it("gives no devLink to a request from elsewhere, and none for an unknown email", async () => {
    const { outboard } = testOutboard();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    // Not a developer's machine: a loopback Host is no proof.
    const deployed = testOutboard({ dev: false }).outboard;
    const remote = await deployed.handle(new Request(`${ORIGIN}/outboard/api/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "cobie@example.com" }) }));
    expect(await remote!.json()).toEqual({ ok: true });
    expect(log.mock.calls.flat().join(" ")).not.toContain("auth/callback");
    // A developer's machine, but a remote client.
    const spoofed = await outboard.handle(new Request(`${ORIGIN}/outboard/api/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "cobie@example.com" }) }), { clientAddress: "203.0.113.9" });
    expect(await spoofed!.json()).toEqual({ ok: true });
    const unknown = await client(outboard).json("POST", "/outboard/api/auth/start", { email: "stranger@example.com" });
    expect(unknown.body).toEqual({ ok: true });
    log.mockRestore();
  });

  it("mails through a mailer when one is set up, pointing links at the site", async () => {
    const sent: { to: string; link: string }[] = [];
    const { outboard } = testOutboard({ dev: false, mailer: { name: "test", sendMagicLink: async (m) => void sent.push(m) }, siteUrl: "https://site.example" });
    const res = await outboard.handle(new Request("https://evil.example/outboard/api/auth/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "ana@example.com" }) }));
    expect(await res!.json()).toEqual({ ok: true });
    expect(sent[0]!.to).toBe("ana@example.com");
    expect(sent[0]!.link.startsWith("https://site.example/outboard/auth/callback?token=")).toBe(true);
  });

  it("rejects a bad email and limits how many links an address gets", async () => {
    const { outboard } = testOutboard();
    const anon = client(outboard);
    expect((await anon.json("POST", "/outboard/api/auth/start", { email: "nope" })).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await anon.json("POST", "/outboard/api/auth/start", { email: "bo@example.com" })).status).toBe(200);
    expect((await anon.json("POST", "/outboard/api/auth/start", { email: "bo@example.com" })).status).toBe(429);
  });

  it("sends a bad or expired link back to the sign-in page", async () => {
    const { outboard } = testOutboard();
    const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/auth/callback?token=garbage&next=/about`)))!;
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/outboard?error=expired&next=%2Fabout");
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("signs out by clearing both cookies", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const res = await me.call("POST", "/outboard/api/auth/signout", {});
    expect(res.status).toBe(200);
    const cookies = res.headers.getSetCookie();
    expect(cookies.every((c) => c.includes("Max-Age=0"))).toBe(true);
    expect(cookies.map((c) => c.split("=")[0])).toEqual(["outboard_session", "outboard_on"]);
  });

  it("drops a session whose person left users.json", async () => {
    const { outboard, store } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.call("GET", "/outboard/api/session")).status).toBe(200);
    store.put("main", "outboard/users.json", JSON.stringify({ users: [{ email: "cobie@example.com", name: "Cobie", handle: "cobie", role: "admin" }] }));
    expect((await bo.call("GET", "/outboard/api/session")).status).toBe(401);
  });
});

describe("guards", () => {
  it("needs a session on every API route but sign-in", async () => {
    const { outboard } = testOutboard();
    const anon = client(outboard);
    for (const [method, path] of [
      ["GET", "/outboard/api/session"],
      ["GET", "/outboard/api/threads"],
      ["POST", "/outboard/api/threads"],
      ["GET", "/outboard/api/releases"],
      ["GET", "/outboard/api/notifications"],
      ["GET", "/outboard/api/files/main/1.webp"],
    ] as const) {
      expect((await anon.call(method, path, method === "POST" ? {} : undefined)).status, `${method} ${path}`).toBe(401);
    }
  });

  it("refuses mutations that are not JSON or come from another origin", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const form = await me.call("POST", "/outboard/api/threads", "body=x", { "content-type": "application/x-www-form-urlencoded" });
    expect(form.status).toBe(415);
    const cross = await me.call("POST", "/outboard/api/threads", newThread("x"), { origin: "https://evil.example" });
    expect(cross.status).toBe(403);
    const noOrigin = await me.call("POST", "/outboard/api/threads", newThread("x"), { origin: "" });
    expect(noOrigin.status).toBe(201);
    // A DELETE has no body to type, but another origin still can't send one.
    const crossDelete = await me.call("DELETE", "/outboard/api/threads/main/1", undefined, { origin: "https://evil.example" });
    expect(crossDelete.status).toBe(403);
  });

  it("validates path params", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    for (const path of ["/outboard/api/threads/..%2F..%2Fetc/1", "/outboard/api/threads/main/0", "/outboard/api/threads/main/abc", "/outboard/api/threads/Main/1", "/outboard/api/files/main/..%2Fusers.json", "/outboard/api/files/main/1.json", "/outboard/api/files/main/1.svg"]) {
      const res = await me.call(path.includes("files") ? "GET" : "PATCH", path, path.includes("files") ? undefined : { resolved: true });
      expect(res.status, path).toBe(404);
    }
    expect((await me.call("GET", "/outboard/api/threads?scope=../x")).status).toBe(400);
    expect((await me.call("GET", "/outboard/api/threads?scope=nope")).status).toBe(404);
  });
});

describe("session", () => {
  it("describes me, the people, agents, tags and scope; an agent's key for admins only, on asking", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const s = (await cobie.json("GET", "/outboard/api/session")).body;
    expect(s.user).toEqual({ handle: "cobie", name: "Cobie Moss", role: "admin", email: "cobie@example.com", can: { label: "Admin", edit: true, agent: "anything", publish: true, manage: true }, passkeys: [] });
    expect(s.users).toHaveLength(3);
    expect(s.users[0].email).toBeUndefined();
    expect(s.agents).toEqual([{ id: "claude", name: "Claude", runtime: "session" }]);
    expect(s.tags).toContain("copy");
    expect(s.scope).toBe("main");
    expect(s.release).toBeNull();
    expect(s.releases).toEqual([]);
    // No key rides along with the session: an admin mints one.
    expect(s.mcp).toBeUndefined();
    const key = await cobie.json("POST", "/outboard/api/agents/claude/token", {});
    expect(key.body.command).toMatch(/^claude mcp add --transport http outboard-claude http:\/\/localhost:4400\/outboard\/mcp --header "Authorization: Bearer [^"]+"$/);
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("POST", "/outboard/api/agents/claude/token", {})).status).toBe(403);
  });
});

describe("threads", () => {
  it("creates a thread with a screenshot, sanitised fields, keyword tags and a readable commit", async () => {
    const { outboard, store } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const res = await me.json<Thread>("POST", "/outboard/api/threads", newThread("@claude fix the typo in this heading", { screenshot: `data:image/png;base64,${PNG_1PX}` }));
    expect(res.status).toBe(201);
    const t = res.body;
    expect(t).toMatchObject({ $schema: "outboard-thread/v0.1", id: "main/1", scope: "main", number: 1, screenshot: "1.png", resolved: null });
    expect(t.anchor).toEqual({ selector: "main > h2", offset: { x: 0.3, y: 0.5 }, text: "Plans", tag: "h2", classes: ["k-title"], source: { file: "src/pricing.astro", line: 42, column: 7 }, field: { entry: "pages/pricing", path: "b.plans.title" }, quote: { exact: "every team", prefix: "Plans for" } });
    expect(t.meta).toEqual({ url: `${ORIGIN}/pricing`, viewport: { width: 390, height: 844, dpr: 3 }, scroll: { x: 0, y: 812 }, browser: "Safari 18 · iOS", colorScheme: "light" });
    expect(t.comments).toEqual([{ id: "c1", author: "cobie", body: "@claude fix the typo in this heading", mentions: ["claude"], at: expect.any(String) }]);
    expect(t.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
    expect(t.tags).toEqual([{ name: "copy", by: "agent" }]);
    expect(store.commits.at(-1)).toMatchObject({ branch: "main", message: "Comment #1 on /pricing", author: { name: "Cobie Moss", email: "cobie@example.com" }, paths: ["outboard/threads/main/1.json", "outboard/threads/main/1.png"] });
    const file = new TextDecoder().decode((await store.read("main", "outboard/threads/main/1.json"))!);
    expect(file.endsWith("}\n")).toBe(true);
    expect(file).toContain('\n  "id": "main/1"');

    const img = await me.call("GET", "/outboard/api/files/main/1.png");
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");

    const second = await me.json<Thread>("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "Unpinned thought" });
    expect(second.body.number).toBe(2);
    expect(second.body.anchor).toBeNull();
    expect(second.body.agent).toBeNull();
  });

  it("keeps a comment's area as fractions of its element, and refuses half of one", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const anchor = { selector: "main > section", offset: { x: 0.6, y: 0.2 }, area: { x: 0.1, y: 0.2, w: 0.5, h: 0.9, junk: 1 } };
    const res = await me.json<Thread>("POST", "/outboard/api/threads", { ...newThread("This part"), anchor });
    expect(res.status).toBe(201);
    // Clipped to the element: it can't run past its bottom edge.
    expect(res.body.anchor!.area).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.8 });
    expect((await me.json("POST", "/outboard/api/threads", { ...newThread("x"), anchor: { ...anchor, area: { x: 0.1, y: 0.2 } } })).status).toBe(400);
  });

  it("keeps a drawing's marks on its area, rounded and clipped, and refuses a malformed one", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const anchor = { selector: "main > section", offset: { x: 1, y: 0 }, area: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, ink: [[0, 0, 0.12345, 0.5, 1.4, 1], [0.2, 0.2, 0.8, 0.8]] };
    const res = await me.json<Thread>("POST", "/outboard/api/threads", { ...newThread("Circled"), anchor });
    expect(res.status).toBe(201);
    expect(res.body.anchor!.ink).toEqual([[0, 0, 0.123, 0.5, 1, 1], [0.2, 0.2, 0.8, 0.8]]);
    // Marks without an area have nothing to sit on: dropped.
    const bare = await me.json<Thread>("POST", "/outboard/api/threads", { ...newThread("x"), anchor: { selector: "main", offset: { x: 0.5, y: 0.5 }, ink: [[0, 0, 1, 1]] } });
    expect(bare.body.anchor!.ink).toBeUndefined();
    for (const ink of [[[0, 0, 1]], [[0, 0]], "no", [[0, "a", 1, 1]], Array.from({ length: 25 }, () => [0, 0, 1, 1]), [Array.from({ length: 402 }, () => 0.5)]])
      expect((await me.json("POST", "/outboard/api/threads", { ...newThread("x"), anchor: { ...anchor, ink } })).status).toBe(400);
  });

  it("refuses bad input", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    expect((await me.json("POST", "/outboard/api/threads", { ...newThread(""), body: "  " })).status).toBe(400);
    expect((await me.json("POST", "/outboard/api/threads", { ...newThread("x"), page: { path: "pricing" } })).status).toBe(400);
    expect((await me.json("POST", "/outboard/api/threads", { ...newThread("x"), anchor: { offset: {} } })).status).toBe(400);
    expect((await me.json("POST", "/outboard/api/threads", newThread("x", { screenshot: "data:image/svg+xml;base64,PHN2Zz4=" }))).status).toBe(400);
    expect((await me.json("POST", "/outboard/api/threads", newThread("x", { screenshot: `data:image/webp;base64,${PNG_1PX}` }))).status).toBe(400);
    const huge = `data:image/png;base64,${"A".repeat(3 * 1024 * 1024)}`;
    expect((await me.json("POST", "/outboard/api/threads", newThread("x", { screenshot: huge }))).status).toBe(413);
    expect((await me.call("POST", "/outboard/api/threads", "{not json")).status).toBe(400);
  });

  it("lists threads with an ETag and answers If-None-Match with 304", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const empty = await me.json("GET", "/outboard/api/threads");
    expect(empty.body).toEqual({ scope: "main", threads: [] });
    await me.json("POST", "/outboard/api/threads", newThread("first"));
    const list = await me.call("GET", "/outboard/api/threads?scope=main");
    const etag = list.headers.get("etag")!;
    expect(etag).toMatch(/^W\/"/);
    expect((await list.json()).threads).toHaveLength(1);
    expect((await me.call("GET", "/outboard/api/threads", undefined, { "if-none-match": etag })).status).toBe(304);
    await me.json("POST", "/outboard/api/threads", newThread("second"));
    const changed = await me.call("GET", "/outboard/api/threads", undefined, { "if-none-match": etag });
    expect(changed.status).toBe(200);
    expect((await changed.json()).threads.map((t: Thread) => t.number)).toEqual([1, 2]);
  });

  it("replies, resolves, reopens and tags — each one commit", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    await cobie.json("POST", "/outboard/api/threads", newThread("Looks off"));
    const reply = await ana.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "@claude can you tighten it? cc @cobie" });
    expect(reply.body.comments[1]).toMatchObject({ id: "c2", author: "ana", mentions: ["claude", "cobie"] });
    expect(reply.body.agent).toMatchObject({ state: "queued", requestedBy: "ana" });
    expect(store.commits.at(-1)!.message).toBe("Reply on #1");

    const resolved = await ana.json<Thread>("PATCH", "/outboard/api/threads/main/1", { resolved: true });
    expect(resolved.body.resolved).toMatchObject({ by: "ana" });
    expect(store.commits.at(-1)!.message).toBe("Resolve #1");
    const before = store.commits.length;
    await ana.json("PATCH", "/outboard/api/threads/main/1", { resolved: true });
    expect(store.commits.length).toBe(before); // nothing changed, nothing committed
    expect((await ana.json<Thread>("PATCH", "/outboard/api/threads/main/1", { resolved: false })).body.resolved).toBeNull();
    expect(store.commits.at(-1)!.message).toBe("Reopen #1");

    const tagged = await cobie.json<Thread>("PATCH", "/outboard/api/threads/main/1", { tags: ["Copy", "Hero Section", "", 3] });
    expect(tagged.body.tags).toEqual([
      { name: "copy", by: "cobie" },
      { name: "hero-section", by: "cobie" },
    ]);
    expect(store.commits.at(-1)!.message).toBe("Tag #1");
    expect((await cobie.json("PATCH", "/outboard/api/threads/main/1", { tags: "copy" })).status).toBe(400);
    expect((await cobie.json("POST", "/outboard/api/threads/main/9/comments", { body: "x" })).status).toBe(404);
  });

  it("deletes comments and threads for their author or an admin only", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    const bo = await signIn(outboard, "bo@example.com");
    await ana.json("POST", "/outboard/api/threads", newThread("Ana's thread", { screenshot: `data:image/png;base64,${PNG_1PX}` }));
    await bo.json("POST", "/outboard/api/threads/main/1/comments", { body: "Bo's reply" });

    expect((await bo.json("DELETE", "/outboard/api/threads/main/1")).status).toBe(403);
    expect((await ana.json("DELETE", "/outboard/api/threads/main/1/comments/c2")).status).toBe(403);
    const afterReply = await bo.json<Thread>("DELETE", "/outboard/api/threads/main/1/comments/c2");
    expect(afterReply.body.comments.map((c) => c.id)).toEqual(["c1"]);
    expect(store.commits.at(-1)!.message).toBe("Delete a reply on #1");
    expect((await bo.json("DELETE", "/outboard/api/threads/main/1/comments/c2")).status).toBe(404);

    // Deleting the first comment deletes the thread and its screenshot.
    expect((await ana.json("DELETE", "/outboard/api/threads/main/1/comments/c1")).body).toEqual({ ok: true, deleted: true });
    expect(await store.read("main", "outboard/threads/main/1.png")).toBeNull();
    expect(store.commits.at(-1)).toMatchObject({ message: "Delete #1", paths: ["outboard/threads/main/1.json", "outboard/threads/main/1.png"] });

    // Numbers are max + 1 over what is there.
    expect((await bo.json<Thread>("POST", "/outboard/api/threads", newThread("Bo's thread"))).body.number).toBe(1);
    expect((await cobie.json("DELETE", "/outboard/api/threads/main/1")).body).toEqual({ ok: true }); // admin
    expect((await cobie.json("GET", "/outboard/api/threads")).body.threads).toEqual([]);
  });

  it("never loses a thread when two people post at once", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    const results = await Promise.all([cobie, ana, cobie, ana].map((c, i) => c.json<Thread>("POST", "/outboard/api/threads", newThread(`comment ${i}`))));
    expect(results.map((r) => r.body.number).sort()).toEqual([1, 2, 3, 4]);
  });

  it("auto-tags in the background with a tagger, committing as the agent", async () => {
    const asked: string[] = [];
    const { outboard, store } = testOutboard({
      tagger: async (req) => {
        asked.push(req.body);
        return ["design", "not-a-configured-tag"];
      },
    });
    const me = await signIn(outboard, "cobie@example.com");
    const created = await me.json<Thread>("POST", "/outboard/api/threads", newThread("The colour is wrong"));
    expect(created.body.tags).toEqual([]); // the response never waits for the model
    await outboard.idle();
    expect(asked).toEqual(["The colour is wrong"]);
    const t = (await me.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.tags).toEqual([{ name: "design", by: "agent" }]);
    expect(store.commits.at(-1)).toMatchObject({ message: "Tag #1", author: { name: "Claude", email: "claude@outboard.local" } });
  });
});

describe("releases", () => {
  it("creates a release on its own branch, makes it active, and scopes threads to it", async () => {
    const { outboard, store } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const created = await me.json("POST", "/outboard/api/releases", { name: "Q1 launch" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ $schema: "outboard-release/v0.1", slug: "q1-launch", name: "Q1 launch", branch: "outboard/q1-launch", createdBy: "cobie", pr: null });
    expect(store.commits.at(-1)).toMatchObject({ branch: "outboard/q1-launch", message: "New release “Q1 launch”", paths: ["outboard/releases/q1-launch.json"] });
    expect(await store.currentBranch()).toBe("outboard/q1-launch");

    const session = (await me.json("GET", "/outboard/api/session")).body;
    expect(session.scope).toBe("q1-launch");
    expect(session.release.name).toBe("Q1 launch");

    const t = await me.json<Thread>("POST", "/outboard/api/threads", newThread("On the release"));
    expect(t.body.id).toBe("q1-launch/1");
    expect(store.commits.at(-1)!.branch).toBe("outboard/q1-launch");
    // General feedback is still reachable by scope.
    const general = await me.json<Thread>("POST", "/outboard/api/threads", newThread("General", { scope: "main" }));
    expect(general.body.id).toBe("main/1");
    expect(store.commits.at(-1)!.branch).toBe("main");

    // Same name again: a new slug.
    expect((await me.json("POST", "/outboard/api/releases", { name: "Q1 launch" })).body.slug).toBe("q1-launch-2");
    expect((await me.json("POST", "/outboard/api/releases", { name: "  " })).status).toBe(400);
    expect((await me.json("POST", "/outboard/api/releases", { name: "Main" })).body.slug).toBe("main-release");

    const list = (await me.json("GET", "/outboard/api/releases")).body;
    expect(list.active).toBe("main-release");
    expect(list.releases.map((r: { slug: string }) => r.slug).sort()).toEqual(["main-release", "q1-launch", "q1-launch-2"]);

    expect((await me.json("POST", "/outboard/api/releases/main/activate", {})).body).toEqual({ active: "main", go: null });
    expect(await store.currentBranch()).toBe("main");
    expect((await me.json("POST", "/outboard/api/releases/q1-launch/activate", {})).body).toEqual({ active: "q1-launch", go: null });
    expect((await me.json("GET", "/outboard/api/threads")).body.threads.map((x: Thread) => x.id)).toEqual(["q1-launch/1"]);
    expect((await me.json("POST", "/outboard/api/releases/nope/activate", {})).status).toBe(404);
  });
});

describe("notifications", () => {
  it("lists what is for me, newest first, with since", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    await cobie.json("POST", "/outboard/api/threads", newThread("Thoughts?"));
    await ana.json("POST", "/outboard/api/threads/main/1/comments", { body: "Agreed" });
    await ana.json("POST", "/outboard/api/threads", newThread("@cobie look at this"));
    const items = (await cobie.json("GET", "/outboard/api/notifications")).body.items;
    // (Both can land in the same millisecond, so compare as a set.)
    expect(items.map((i: { kind: string; thread: string; by: string }) => [i.kind, i.thread, i.by]).sort()).toEqual([
      ["mention", "main/2", "ana"],
      ["reply", "main/1", "ana"],
    ]);
    expect(items[0].at >= items[1].at).toBe(true);
    const since = (await cobie.json("GET", `/outboard/api/notifications?since=${encodeURIComponent(items[0].at)}`)).body.items;
    expect(since).toEqual([]);
  });
});
