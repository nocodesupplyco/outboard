// Sign-in hardening: links from the site's address only, an explicit
// dev flag, links logged only on a developer's machine, agents' keys with an
// expiry and an end, sign-out that ends the session, captures kept to the
// site, and one capped body reader.

import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BodyTooLarge, readCapped, requestText } from "../src/server/body.js";
import { memoryStore, Signer, type Mailer } from "../src/server/index.js";
import { CONFIG, ORIGIN, PNG_1PX, USERS, client, signIn, testOutboard } from "./helpers.js";

const SECRET = "test-secret-0123456789abcdef0123456789";
const post = (url: string, body: unknown, headers: Record<string, string> = {}) => new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const mailbox = () => {
  const sent: { to: string; link: string }[] = [];
  const mailer: Mailer = { name: "test", sendMagicLink: async (m) => void sent.push(m) };
  return { sent, mailer };
};
/** A store whose outboard.json names no site address. */
const noSiteStore = () => memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, site: { name: "Test Site" } }) } });

afterEach(() => vi.restoreAllMocks());

describe("sign-in links", () => {
  it("never points a mailed link at the Host a request names", async () => {
    const { sent, mailer } = mailbox();
    const { outboard } = testOutboard({ dev: false, mailer, siteUrl: "https://site.example" });
    await outboard.handle(post("https://attacker.example/outboard/api/auth/start", { email: "ana@example.com" }));
    expect(sent[0]!.link.startsWith("https://site.example/outboard/auth/callback?token=")).toBe(true);
  });

  it("refuses to mail a link with no site address, whoever asks, and offers no email", async () => {
    const { sent, mailer } = mailbox();
    const { outboard } = testOutboard({ dev: false, mailer, store: noSiteStore() });
    for (const email of ["ana@example.com", "stranger@example.com"]) {
      const res = (await outboard.handle(post("https://anywhere.example/outboard/api/auth/start", { email })))!;
      expect(res.status).toBe(503);
      expect((await res.json()).error).toMatch(/site\.url/);
    }
    expect(sent).toEqual([]);
    expect(await (await outboard.handle(new Request("https://anywhere.example/outboard")))!.text()).not.toContain("Email me a sign-in link");
  });

  it("points links at the live Outboard when only OUTBOARD_URL names an address", async () => {
    const { sent, mailer } = mailbox();
    const { outboard } = testOutboard({ dev: false, mailer, store: noSiteStore(), outboardUrl: "https://outboard.example" });
    // Asked at the live Outboard itself, so nothing is forwarded.
    await outboard.handle(post("https://outboard.example/outboard/api/auth/start", { email: "ana@example.com" }, { origin: "https://outboard.example" }));
    expect(sent[0]!.link.startsWith("https://outboard.example/outboard/auth/callback?token=")).toBe(true);
  });

  it("builds an admin's copied link on the site's address, and refuses one with none", async () => {
    const { mailer } = mailbox();
    const { outboard } = testOutboard({ dev: false, mailer, siteUrl: "https://site.example" });
    const cobie = await signInByInvite(outboard, "cobie@example.com");
    const made = await cobie.json("POST", "/outboard/api/users/ana/link", {});
    expect(made.body.link.startsWith("https://site.example/outboard/auth/callback?token=")).toBe(true);

    const bare = testOutboard({ dev: false, store: noSiteStore(), mailer }).outboard;
    const admin = await signInByInvite(bare, "cobie@example.com");
    const refused = await admin.json("POST", "/outboard/api/users/ana/link", {});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/site\.url/);
  });

  it("logs a link only on a developer's machine", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deployed = testOutboard({ dev: false }).outboard;
    expect(await (await deployed.handle(post(`${ORIGIN}/outboard/api/auth/start`, { email: "ana@example.com" })))!.json()).toEqual({ ok: true });
    expect(log.mock.calls.flat().join("\n")).not.toContain("auth/callback");
    const dev = testOutboard().outboard;
    const local = await (await dev.handle(post(`${ORIGIN}/outboard/api/auth/start`, { email: "ana@example.com" }), { clientAddress: "127.0.0.1" }))!.json();
    expect(local.devLink).toMatch(/^http:\/\/localhost:4400\/outboard\/auth\/callback\?token=/);
    expect(log.mock.calls.flat().join("\n")).toContain("auth/callback");
  });
});

describe("agents' keys", () => {
  it("are minted on an admin's POST, last 90 days, and end with their agent's keys", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("GET", "/outboard/api/session")).body.mcp).toBeUndefined();
    const minted = await cobie.json("POST", "/outboard/api/agents/claude/token", {});
    expect(minted.status).toBe(200);
    const days = (Date.parse(minted.body.expires) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThanOrEqual(90);
    expect((await mcpPing(outboard, minted.body.token)).status).toBe(200);
    expect((await cobie.json("POST", "/outboard/api/agents/nobody/token", {})).status).toBe(404);

    // Ending its keys: one commit to outboard.json, and the old key stops.
    await new Promise((r) => setTimeout(r, 5));
    const ended = await cobie.json("POST", "/outboard/api/agents/claude/revoke", {});
    expect(ended.status).toBe(200);
    expect(store.commits.at(-1)!.message).toBe("Settings: end @claude’s keys");
    const config = JSON.parse(new TextDecoder().decode((await store.read(await store.currentBranch(), "outboard/outboard.json"))!));
    expect(Date.parse(config.agents[0].tokensFrom)).toBeGreaterThan(0);
    const refused = await mcpPing(outboard, minted.body.token);
    expect(refused.status).toBe(401);
    expect(refused.body.error.message).toMatch(/expired or was ended/);
    // A new one works.
    await new Promise((r) => setTimeout(r, 5));
    const fresh = await cobie.json("POST", "/outboard/api/agents/claude/token", {});
    expect((await mcpPing(outboard, fresh.body.token)).status).toBe(200);
    // Settings saved afterwards keep the line.
    await cobie.json("PUT", "/outboard/api/settings", { agents: [{ id: "claude", name: "Claude", context: "Edits." }] });
    const after = JSON.parse(new TextDecoder().decode((await store.read(await store.currentBranch(), "outboard/outboard.json"))!));
    expect(after.agents[0].tokensFrom).toBe(config.agents[0].tokensFrom);
  });

  it("refuses a key past its expiry, and an old key with none after 90 days", async () => {
    const { outboard } = testOutboard();
    const signer = new Signer(SECRET);
    const now = Date.now();
    const expired = await signer.sign({ typ: "agent", agent: "claude", scope: "*", iat: now - 1000, exp: now - 1 });
    expect((await mcpPing(outboard, expired)).status).toBe(401);
    const old = await signer.sign({ typ: "agent", agent: "claude", scope: "*", iat: now - 91 * 86_400_000 });
    expect((await mcpPing(outboard, old)).status).toBe(401);
    const recent = await signer.sign({ typ: "agent", agent: "claude", scope: "*", iat: now - 1000 });
    expect((await mcpPing(outboard, recent)).status).toBe(200);
    // The CLI's keys carry an expiry too.
    const cli = await outboard.agentToken("claude");
    expect(JSON.parse(Buffer.from(cli.split(".")[0]!, "base64url").toString()).exp).toBeGreaterThan(now + 89 * 86_400_000);
  });

  it("is an admin's to make or end", async () => {
    const { outboard } = testOutboard();
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("POST", "/outboard/api/agents/claude/token", {})).status).toBe(403);
    expect((await ana.json("POST", "/outboard/api/agents/claude/revoke", {})).status).toBe(403);
  });
});

describe("signing out", () => {
  it("ends that session for good, and leaves the person's others signed in", async () => {
    const { outboard, store } = testOutboard();
    const laptop = await signIn(outboard, "ana@example.com");
    const phone = await signIn(outboard, "ana@example.com");
    const out = await laptop.call("POST", "/outboard/api/auth/signout", {});
    expect(out.status).toBe(200);
    await outboard.idle();
    expect(store.commits.at(-1)!.message).toBe("Sign Ana Ruiz out of one session");
    // The old cookie, replayed, signs nobody in.
    expect((await laptop.json("GET", "/outboard/api/session")).status).toBe(401);
    expect((await phone.json("GET", "/outboard/api/session")).status).toBe(200);
    const users = JSON.parse(new TextDecoder().decode((await store.read(await store.currentBranch(), "outboard/users.json"))!));
    const ana = users.users.find((u: { handle: string }) => u.handle === "ana");
    expect(ana.sessionsEnded).toHaveLength(1);
    expect(Date.parse(ana.sessionsEnded[0].until)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });

  it("keeps ended sessions when an admin saves the people list", async () => {
    const { outboard, store } = testOutboard();
    const ana = await signIn(outboard, "ana@example.com");
    await ana.call("POST", "/outboard/api/auth/signout", {});
    await outboard.idle();
    const cobie = await signIn(outboard, "cobie@example.com");
    const list = USERS.users.map((u) => ({ ...u, ...(u.handle === "bo" ? { name: "Bo L." } : {}) }));
    expect((await cobie.json("PUT", "/outboard/api/users", { users: list })).status).toBe(200);
    expect((await ana.json("GET", "/outboard/api/session")).status).toBe(401);
    const users = JSON.parse(new TextDecoder().decode((await store.read(await store.currentBranch(), "outboard/users.json"))!));
    expect(users.users.find((u: { handle: string }) => u.handle === "ana").sessionsEnded).toHaveLength(1);
  });
});

describe("captures", () => {
  it("load the site's own pages only", async () => {
    const seen: string[] = [];
    const { outboard } = testOutboard({ siteUrl: "https://site.example", outboardUrl: undefined, capturer: { capture: async (o: { url: string }) => (seen.push(o.url), new Uint8Array(Buffer.from(PNG_1PX, "base64"))) } as never });
    const token = await outboard.agentToken("claude", "main");
    const ok = await mcpCall(outboard, token, "capture", { url: "https://site.example/pricing" });
    expect(ok.body.result.isError).toBeFalsy();
    for (const url of ["http://169.254.169.254/latest/meta-data/", "https://elsewhere.example/", "file:///etc/passwd"]) {
      const r = await mcpCall(outboard, token, "capture", { url });
      expect(r.body.result.isError).toBe(true);
      expect(r.body.result.content[0].text).toMatch(/isn’t one of this site’s pages/);
    }
    expect(seen).toEqual(["https://site.example/pricing"]);
  });

  it("crawl the site's address, not the Host a deployment is asked at", async () => {
    const asked: string[] = [];
    const siteFetch = (async (input: string | URL | Request) => (asked.push(new URL(input instanceof Request ? input.url : String(input)).origin), new Response("<html><body></body></html>", { headers: { "content-type": "text/html" } }))) as typeof fetch;
    const { mailer } = mailbox();
    const { outboard } = testOutboard({ dev: false, mailer, siteUrl: "https://site.example", siteFetch });
    const cobie = await signInByInvite(outboard, "cobie@example.com");
    const spoofed = client(outboard, cobie.cookie);
    await outboard.handle(new Request("http://internal.example/outboard/api/search?q=pricing", { headers: { cookie: spoofed.cookie } }));
    await outboard.idle();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((o) => o === "https://site.example")).toBe(true);
  });
});

describe("request bodies", () => {
  it("stop at the cap, whatever the length header says", async () => {
    const big = new Uint8Array(2048).fill(65);
    // A stream with no length header.
    await expect(readCapped(new Blob([big]).stream(), 1024)).rejects.toBeInstanceOf(BodyTooLarge);
    // A declared length over the cap is refused before reading.
    await expect(readCapped(new Blob([]).stream(), 1024, "4096")).rejects.toBeInstanceOf(BodyTooLarge);
    // A length header that lies low.
    await expect(readCapped(new Blob([big]).stream(), 1024, "10")).rejects.toBeInstanceOf(BodyTooLarge);
    // node:http's request is an async iterable of chunks.
    await expect(readCapped(Readable.from([Buffer.from(big)]), 1024)).rejects.toBeInstanceOf(BodyTooLarge);
    expect(new TextDecoder().decode(await readCapped(Readable.from([Buffer.from("ab"), Buffer.from("cd")]), 1024))).toBe("abcd");
    expect(await requestText(new Request("http://x/", { method: "POST", body: "hello" }), 10)).toBe("hello");
  });

  it("answer too-large in JSON on every route that reads one", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const huge = JSON.stringify({ name: "x".repeat(4 * 1024 * 1024) });
    const res = await cobie.call("PUT", "/outboard/api/users", huge);
    expect(res.status).toBe(413);
    expect((await res.json()).error).toMatch(/too large/);
    const token = await outboard.agentToken("claude", "*");
    const mcp = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "x".repeat(33 * 1024 * 1024) })))!;
    expect(mcp.status).toBe(413);
  });
});

// --- helpers ---------------------------------------------------------------

async function mcpPing(outboard: ReturnType<typeof testOutboard>["outboard"], token: string) {
  const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) })))!;
  return { status: res.status, body: await res.json() };
}

let ids = 0;
async function mcpCall(outboard: ReturnType<typeof testOutboard>["outboard"], token: string, name: string, args: Record<string, unknown>) {
  const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name, arguments: args } }) })))!;
  return { status: res.status, body: await res.json() };
}

/** Signed in off a developer's machine, with a link an admin copied (`outboard link`). */
async function signInByInvite(outboard: ReturnType<typeof testOutboard>["outboard"], email: string) {
  return signInWithLink(outboard, await outboard.signInLink(email, ORIGIN));
}

async function signInWithLink(outboard: ReturnType<typeof testOutboard>["outboard"], link: string) {
  const token = new URL(link).searchParams.get("token")!;
  const res = (await outboard.handle(post(`${ORIGIN}/outboard/api/auth/invite`, { token }, { origin: ORIGIN })))!;
  expect(res.status).toBe(200);
  return client(outboard, res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; "));
}
