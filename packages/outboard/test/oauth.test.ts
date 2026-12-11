// Outboard as its own OAuth server: an app that connects with OAuth —
// Claude's and ChatGPT's custom connectors — finds sign-in from the MCP
// endpoint's 401, registers, sends the person through Outboard's own sign-in
// and consent, and trades the code (PKCE) for a person token.

import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { client, ORIGIN, seededStore, signIn, testOutboard, USERS, type Client } from "./helpers.js";
import type { Outboard } from "../src/server/index.js";

const decode = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const b64 = (b: Buffer) => b.toString("base64url");

async function rpc(outboard: Outboard, token: string | null, method: string, params: Record<string, unknown> = {}) {
  const res = (await outboard.handle(
    new Request(`${ORIGIN}/outboard/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  ))!;
  return { res, body: await res.json() };
}
async function get(outboard: Outboard, path: string, cookie = "") {
  return (await outboard.handle(new Request(`${ORIGIN}${path}`, { headers: cookie ? { cookie } : {} })))!;
}
async function post(outboard: Outboard, path: string, body: Record<string, string> | string, headers: Record<string, string> = {}) {
  const form = typeof body === "string";
  return (await outboard.handle(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": form ? "application/json" : "application/x-www-form-urlencoded", ...headers },
      body: form ? body : new URLSearchParams(body).toString(),
    }),
  ))!;
}

async function register(outboard: Outboard, uris = [REDIRECT]) {
  const res = await post(outboard, "/outboard/oauth/register", JSON.stringify({ client_name: "Claude", redirect_uris: uris, token_endpoint_auth_method: "client_secret_post" }));
  expect(res.status).toBe(201);
  return (await res.json()).client_id as string;
}

/** The whole dance for a signed-in person, up to the code. */
async function authorize(outboard: Outboard, person: Client, clientId: string, extra: Record<string, string> = {}) {
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash("sha256").update(verifier).digest());
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: `${ORIGIN}/outboard/mcp`, ...extra });
  const page = await get(outboard, `/outboard/oauth/authorize?${q}`, person.cookie);
  const html = await page.text();
  const consent = /name="consent" value="([^"]+)"/.exec(html)?.[1];
  return { page, html, consent, verifier };
}
async function allow(person: Client, consent: string, choice = "1") {
  return person.call("POST", "/outboard/oauth/authorize", new URLSearchParams({ consent, allow: choice }).toString(), { "content-type": "application/x-www-form-urlencoded" });
}
async function exchange(outboard: Outboard, clientId: string, code: string, verifier: string) {
  return post(outboard, "/outboard/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT });
}

describe("OAuth for MCP apps", () => {
  it("points an app from the MCP endpoint's 401 to its metadata, at the base path and the site's root", async () => {
    const { outboard } = testOutboard();
    const { res } = await rpc(outboard, null, "initialize");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${ORIGIN}/outboard/.well-known/oauth-protected-resource"`);

    for (const path of ["/outboard/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/outboard/mcp"]) {
      const meta = await get(outboard, path);
      expect(meta.headers.get("access-control-allow-origin")).toBe("*");
      expect(await meta.json()).toEqual({ resource: `${ORIGIN}/outboard/mcp`, authorization_servers: [`${ORIGIN}/outboard`], bearer_methods_supported: ["header"], resource_name: "Outboard · Test Site" });
    }
    for (const path of ["/outboard/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/outboard"]) {
      expect(await (await get(outboard, path)).json()).toMatchObject({
        issuer: `${ORIGIN}/outboard`,
        authorization_endpoint: `${ORIGIN}/outboard/oauth/authorize`,
        token_endpoint: `${ORIGIN}/outboard/oauth/token`,
        registration_endpoint: `${ORIGIN}/outboard/oauth/register`,
        code_challenge_methods_supported: ["S256"],
      });
    }
    // Any other root path is still the site's.
    expect(await outboard.handle(new Request(`${ORIGIN}/.well-known/security.txt`))).toBeNull();
    expect((await outboard.handle(new Request(`${ORIGIN}/outboard/oauth/token`, { method: "OPTIONS" })))!.status).toBe(204);
  });

  it("registers an app without storing it, and refuses addresses it can't trust", async () => {
    const { outboard, store } = testOutboard();
    const before = store.commits.length;
    const res = await post(outboard, "/outboard/oauth/register", JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT, "http://localhost:6274/oauth/callback"] }));
    const body = await res.json();
    expect(body).toMatchObject({ client_name: "Claude", redirect_uris: [REDIRECT, "http://localhost:6274/oauth/callback"], token_endpoint_auth_method: "none" });
    expect(store.commits.length).toBe(before);
    for (const uris of [[], ["http://evil.example/cb"], ["javascript:alert(1)"], ["https://claude.ai/cb#x"]]) {
      expect((await post(outboard, "/outboard/oauth/register", JSON.stringify({ redirect_uris: uris }))).status).toBe(400);
    }
  });

  it("signs the person in, asks them, and trades the code for a person token that works the MCP as them", async () => {
    const { outboard } = testOutboard();
    const clientId = await register(outboard);

    // Signed out: to Outboard's sign-in, coming back here after.
    const anon = await authorize(outboard, client(outboard), clientId);
    expect(anon.page.status).toBe(303);
    const next = new URL(anon.page.headers.get("location")!, ORIGIN);
    expect(next.pathname).toBe("/outboard");
    expect(next.searchParams.get("next")).toMatch(/^\/outboard\/oauth\/authorize\?response_type=code/);

    const ana = await signIn(outboard, "ana@example.com");
    const { html, consent, verifier } = await authorize(outboard, ana, clientId);
    expect(html).toContain("<h1>Connect Claude</h1>");
    expect(html).toContain("Claude at claude.ai wants to work in Test Site as you, Ana Ruiz. It can read and leave comments, change content, start releases and publish");
    const allowed = await allow(ana, consent!);
    expect(allowed.status).toBe(302);
    const back = new URL(allowed.headers.get("location")!);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("xyz");
    const code = back.searchParams.get("code")!;

    // A wrong verifier, another app, another address: refused.
    expect((await exchange(outboard, clientId, code, b64(randomBytes(32)))).status).toBe(400);
    const other = await register(outboard);
    expect((await (await exchange(outboard, other, code, verifier)).json()).error).toBe("invalid_grant");
    expect((await post(outboard, "/outboard/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: "https://claude.ai/other" })).status).toBe(400);

    const tokens = await (await exchange(outboard, clientId, code, verifier)).json();
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    const init = await rpc(outboard, tokens.access_token, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.body.result.instructions).toContain("You act for Ana Ruiz (@ana)");

    // A refresh gets a new pair, for this app only.
    expect((await post(outboard, "/outboard/oauth/token", { grant_type: "refresh_token", client_id: other, refresh_token: tokens.refresh_token })).status).toBe(400);
    const again = await (await post(outboard, "/outboard/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token })).json();
    expect((await rpc(outboard, again.access_token, "ping")).res.status).toBe(200);
  });

  it("sends Cancel back as access_denied, refuses a consent from another origin or person, and an unknown app", async () => {
    const { outboard } = testOutboard();
    const clientId = await register(outboard);
    const ana = await signIn(outboard, "ana@example.com");
    const bo = await signIn(outboard, "bo@example.com");
    const { consent, html } = await authorize(outboard, bo, clientId);
    expect(html).toContain("It can read and leave comments, and everything");

    const cancelled = await allow(bo, consent!, "0");
    expect(new URL(cancelled.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
    expect((await allow(ana, consent!)).status).toBe(400);
    const forged = await bo.call("POST", "/outboard/oauth/authorize", new URLSearchParams({ consent: consent!, allow: "1" }).toString(), { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" });
    expect(forged.status).toBe(403);

    const unknown = await get(outboard, `/outboard/oauth/authorize?response_type=code&client_id=nope&redirect_uri=${encodeURIComponent(REDIRECT)}`, ana.cookie);
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get("location")).toBeNull();
    const elsewhere = await get(outboard, `/outboard/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}`, ana.cookie);
    expect(elsewhere.status).toBe(400);
    // No PKCE: back to the app with why.
    const plain = await get(outboard, `/outboard/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(REDIRECT)}`, ana.cookie);
    expect(new URL(plain.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  });

  it("stops an app's tokens when the person signs out everywhere or leaves", async () => {
    const { outboard, store } = testOutboard({ store: seededStore() });
    const clientId = await register(outboard);
    const ana = await signIn(outboard, "ana@example.com");
    const { consent, verifier } = await authorize(outboard, ana, clientId);
    const code = new URL((await allow(ana, consent!)).headers.get("location")!).searchParams.get("code")!;
    const tokens = await (await exchange(outboard, clientId, code, verifier)).json();

    const users = (extra: Record<string, unknown>) => JSON.stringify({ ...USERS, users: USERS.users.map((u) => (u.handle === "ana" ? { ...u, ...extra } : u)) });
    store.put("main", "outboard/users.json", users({ tokensFrom: new Date(Date.now() + 60_000).toISOString() }));
    expect((await rpc(outboard, tokens.access_token, "ping")).res.status).toBe(401);
    expect((await post(outboard, "/outboard/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token })).status).toBe(400);
  });
});

describe("content tools for a person", () => {
  const PLAIN = fileURLToPath(new URL("../../../fixtures/corpus-plain", import.meta.url));
  async function setup() {
    const repo = mkdtempSync(join(tmpdir(), "outboard-oauth-content-"));
    cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
    const store = seededStore();
    const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
    return { outboard, store };
  }
  async function tool(outboard: Outboard, token: string, name: string, args: Record<string, unknown> = {}) {
    const { body } = await rpc(outboard, token, "tools/call", { name, arguments: args });
    const text = body.result.content.find((c: { type: string }) => c.type === "text")?.text ?? "";
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* words */
    }
    return { isError: body.result.isError as boolean | undefined, text, json };
  }

  it("finds, reads and edits an entry as the person, one commit, and refuses what doesn't fit", async () => {
    const { outboard, store } = await setup();
    const ana = await signIn(outboard, "ana@example.com");
    const token = (await ana.json("POST", "/outboard/api/connect", {})).body.token;

    const found = await tool(outboard, token, "find_content", { query: "review cycle" });
    expect(found.json.hits.map((h: { id: string }) => h.id)).toContain("customers/harbor");
    const read = await tool(outboard, token, "read_content", { id: "customers/harbor" });
    expect(read.json.doc.kind).toBe("json");
    const before = store.commits.length;
    const saved = await tool(outboard, token, "edit_content", { id: "customers/harbor", version: read.json.version, fields: [{ path: "quote", value: "We halved our review cycle." }] });
    expect(saved.text).toMatch(/^Saved customers\/harbor as a commit by Ana Ruiz on /);
    expect(store.commits.length).toBe(before + 1);
    expect(store.commits.at(-1)).toMatchObject({ author: { email: "ana@example.com" } });
    expect(JSON.parse(decode(await store.read("main", "outboard/content/collections/customers/harbor.json"))).quote).toBe("We halved our review cycle.");

    // A version from before someone else's save.
    expect((await tool(outboard, token, "edit_content", { id: "customers/harbor", version: "0000000000000000", fields: [{ path: "quote", value: "x" }] })).text).toContain("Someone saved this since");
    expect((await tool(outboard, token, "edit_content", { id: "customers/harbor", version: "v", title: "x" })).text).toContain("not `title`");
    expect((await tool(outboard, token, "edit_content", { id: "customers/harbor", version: "v", fields: [{ path: "nope", value: "x" }] })).text).toContain("no field `nope`");

    const page = await tool(outboard, token, "read_content", { id: "pages/pricing" });
    const retitled = await tool(outboard, token, "edit_content", { id: "pages/pricing", version: page.json.version, title: "Plans and pricing" });
    expect(retitled.isError).toBeUndefined();
    expect(JSON.parse(decode(await store.read("main", "outboard/content/pages/pricing/content.json"))).meta.title).toBe("Plans and pricing");

    // A commenter reads but can't edit.
    const bo = await signIn(outboard, "bo@example.com");
    const boToken = (await bo.json("POST", "/outboard/api/connect", {})).body.token;
    const boRead = await tool(outboard, boToken, "read_content", { id: "customers/harbor" });
    expect(boRead.json.readOnly).toBe("Your role can comment but not edit content.");
    expect((await tool(outboard, boToken, "edit_content", { id: "customers/harbor", version: boRead.json.version, fields: [{ path: "quote", value: "x" }] })).isError).toBe(true);
  });
});
