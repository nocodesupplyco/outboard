// Single sign-on with Cloudflare Access: the token is checked, never
// believed; the environment turns it on; and `/outboard/sso` turns who it
// names into a session of Outboard's own.

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { accessIssuer, cloudflareAccess } from "../src/cloudflare/access.js";
import { cloudflareOptions, withOutboard } from "../src/cloudflare/index.js";
import type { Outboard } from "../src/server/index.js";
import { client, testOutboard } from "./helpers.js";

const TEAM = "https://acme.cloudflareaccess.com";
const AUD = "4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2";
const NOW = Date.UTC(2026, 11, 12, 12);
const S = Math.floor(NOW / 1000);

const b64 = (bytes: Uint8Array | string): string => Buffer.from(bytes).toString("base64url");

interface Pair {
  kid: string;
  privateKey: CryptoKey;
  jwk: JsonWebKey & { kid: string };
}
async function pair(kid: string): Promise<Pair> {
  const made = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  return { kid, privateKey: made.privateKey, jwk: { ...(await crypto.subtle.exportKey("jwk", made.publicKey)), kid } };
}

async function token(by: Pair, claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}): Promise<string> {
  const head = b64(JSON.stringify({ alg: "RS256", kid: by.kid, typ: "JWT", ...header }));
  const body = b64(JSON.stringify({ aud: [AUD], email: "ana@example.com", iss: TEAM, iat: S - 10, nbf: S - 10, exp: S + 3600, type: "app", sub: "1", ...claims }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", by.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64(new Uint8Array(sig))}`;
}

const asked = (jwt?: string, extra: Record<string, string> = {}) => new Request("https://acme.com/outboard/sso", { headers: { ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}), ...extra } });

let key: Pair;
let other: Pair;
beforeAll(async () => {
  [key, other] = await Promise.all([pair("k1"), pair("k2")]);
});

/** The team's certs endpoint, counting how often it is asked. */
function certs(keys: () => Pair[]) {
  const calls: string[] = [];
  const fetcher = (async (input: Request | string | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ keys: keys().map((k) => k.jwk) }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetcher };
}

describe("cloudflareAccess", () => {
  const verifier = (extra: Partial<Parameters<typeof cloudflareAccess>[0]> = {}, keys: () => Pair[] = () => [key]) => {
    const { calls, fetcher } = certs(keys);
    return { calls, identity: cloudflareAccess({ teamDomain: "acme", aud: AUD, fetch: fetcher, now: () => NOW, ...extra }) };
  };

  it("reads a team's address from its name, its domain or its URL", () => {
    expect(accessIssuer("acme")).toBe(TEAM);
    expect(accessIssuer("acme.cloudflareaccess.com")).toBe(TEAM);
    expect(accessIssuer("https://Acme.cloudflareaccess.com/")).toBe(TEAM);
    expect(accessIssuer("not a domain")).toBeNull();
  });

  it("names the person in a token Access signed for this application, keeping the team's keys", async () => {
    const { identity, calls } = verifier();
    expect(await identity(asked(await token(key, { email: "Ana@Example.com" })))).toBe("ana@example.com");
    expect(await identity(asked(await token(key, { aud: AUD })))).toBe("ana@example.com");
    expect(calls).toEqual([`${TEAM}/cdn-cgi/access/certs`]);
  });

  it("is nobody without a token, and never believes the email header alone", async () => {
    const { identity, calls } = verifier();
    expect(await identity(asked())).toBeNull();
    expect(await identity(asked(undefined, { "cf-access-authenticated-user-email": "cobie@example.com" }))).toBeNull();
    expect(await identity(asked("not.a.jwt"))).toBeNull();
    expect(calls).toEqual([]);
  });

  it("refuses another application's token", async () => {
    const { identity } = verifier();
    expect(await identity(asked(await token(key, { aud: ["someone-elses-application"] })))).toBeNull();
    expect(await identity(asked(await token(key, { aud: undefined })))).toBeNull();
  });

  it("refuses another team's token", async () => {
    const { identity } = verifier();
    expect(await identity(asked(await token(key, { iss: "https://evil.cloudflareaccess.com" })))).toBeNull();
    expect(await identity(asked(await token(key, { iss: undefined })))).toBeNull();
  });

  it("refuses a token that expired, has no expiry, or isn't good yet", async () => {
    const { identity } = verifier();
    expect(await identity(asked(await token(key, { exp: S - 3600 })))).toBeNull();
    expect(await identity(asked(await token(key, { exp: undefined })))).toBeNull();
    expect(await identity(asked(await token(key, { nbf: S + 3600 })))).toBeNull();
    // A clock a few seconds off is still the same minute.
    expect(await identity(asked(await token(key, { exp: S - 5 })))).toBe("ana@example.com");
  });

  it("refuses a signature that isn't the key's, and a token changed after signing", async () => {
    const { identity } = verifier();
    // Signed by a key of someone's own, under the real key's name.
    expect(await identity(asked(await token({ ...other, kid: "k1" })))).toBeNull();
    const [head, , sig] = (await token(key)).split(".");
    const forged = b64(JSON.stringify({ aud: [AUD], email: "cobie@example.com", iss: TEAM, exp: S + 3600 }));
    expect(await identity(asked(`${head}.${forged}.${sig}`))).toBeNull();
  });

  it("refuses any algorithm but RS256", async () => {
    const { identity } = verifier();
    expect(await identity(asked(await token(key, {}, { alg: "none" })))).toBeNull();
    expect(await identity(asked(await token(key, {}, { alg: "HS256" })))).toBeNull();
  });

  it("refuses a key the team doesn't publish, and learns a rotated one without asking on every request", async () => {
    let published = [key];
    let at = NOW;
    const { calls, fetcher } = certs(() => published);
    const identity = cloudflareAccess({ teamDomain: "acme", aud: AUD, fetch: fetcher, now: () => at });
    expect(await identity(asked(await token(key)))).toBe("ana@example.com");
    expect(await identity(asked(await token(other)))).toBeNull();
    expect(await identity(asked(await token(other)))).toBeNull();
    expect(calls).toHaveLength(1);
    // Access rotated its keys: a minute on, the unknown key is looked up.
    published = [other];
    at += 61_000;
    expect(await identity(asked(await token(other, { exp: S + 7200 })))).toBe("ana@example.com");
    expect(calls).toHaveLength(2);
  });

  it("is nobody when the team's keys can't be read, or for a service token", async () => {
    const down = cloudflareAccess({ teamDomain: "acme", aud: AUD, now: () => NOW, fetch: (async () => new Response("no", { status: 500 })) as typeof fetch });
    const errors = console.error;
    console.error = () => undefined;
    try {
      expect(await down(asked(await token(key)))).toBeNull();
    } finally {
      console.error = errors;
    }
    const { identity } = verifier();
    expect(await identity(asked(await token(key, { email: undefined, common_name: "service.access" })))).toBeNull();
  });
});

describe("Access on a Worker", () => {
  const KEY = Symbol.for("outboard.cloudflare");
  const realFetch = globalThis.fetch;
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[KEY];
    globalThis.fetch = realFetch;
  });
  const site = { fetch: async () => new Response("site") };
  const none = { basePath: "/outboard", handle: async () => null } as unknown as Outboard;

  it("is off until both settings are there", async () => {
    await withOutboard(site, () => none).fetch(new Request("https://acme.com/"), { OUTBOARD_ACCESS_TEAM_DOMAIN: "acme" }, {});
    const options = cloudflareOptions();
    expect(options.identity).toBeUndefined();
    expect(options.sso).toBeUndefined();
  });

  it("turns on from the environment alone", async () => {
    globalThis.fetch = certs(() => [key]).fetcher;
    await withOutboard(site, () => none).fetch(new Request("https://acme.com/"), { OUTBOARD_ACCESS_TEAM_DOMAIN: "acme", OUTBOARD_ACCESS_AUD: AUD }, {});
    const options = cloudflareOptions();
    expect(options.sso).toBe(true);
    expect(await options.identity!(asked(await token(key, { exp: Math.floor(Date.now() / 1000) + 600, nbf: undefined })))).toBe("ana@example.com");
    expect(await options.identity!(asked(undefined, { "cf-access-authenticated-user-email": "ana@example.com" }))).toBeNull();
  });

  it("has the Worker's bindings before the site's Outboard is first made", async () => {
    let made: ReturnType<typeof cloudflareOptions> | undefined;
    const lazy = () => ((made ??= cloudflareOptions()), none);
    await withOutboard(site, lazy).fetch(new Request("https://acme.com/"), { OUTBOARD_ACCESS_TEAM_DOMAIN: "acme", OUTBOARD_ACCESS_AUD: AUD }, {});
    expect(made?.sso).toBe(true);
    expect(made?.agentDispatch).toBeTypeOf("function");
  });

  it("names the provider on the button when the environment does", async () => {
    await withOutboard(site, () => none).fetch(new Request("https://acme.com/"), { OUTBOARD_ACCESS_TEAM_DOMAIN: "acme", OUTBOARD_ACCESS_AUD: AUD, OUTBOARD_ACCESS_LABEL: " Google " }, {});
    expect(cloudflareOptions().sso).toBe("Google");
    // A label alone turns nothing on.
    delete (globalThis as Record<symbol, unknown>)[KEY];
    await withOutboard(site, () => none).fetch(new Request("https://acme.com/"), { OUTBOARD_ACCESS_LABEL: "Google" }, {});
    expect(cloudflareOptions().sso).toBeUndefined();
  });

  it("lets the Worker's own identity win over the environment", async () => {
    globalThis.fetch = certs(() => [key]).fetcher;
    const own = (req: Request) => req.headers.get("x-own-sso");
    await withOutboard(site, () => none, { identity: own }).fetch(new Request("https://acme.com/"), { OUTBOARD_ACCESS_TEAM_DOMAIN: "acme", OUTBOARD_ACCESS_AUD: AUD }, {});
    const options = cloudflareOptions();
    expect(options.sso).toBe(true);
    expect(await options.identity!(asked(undefined, { "x-own-sso": "bo@example.com" }))).toBe("bo@example.com");
    // Access's token is not asked at all.
    expect(await options.identity!(asked(await token(key, { exp: Math.floor(Date.now() / 1000) + 600, nbf: undefined })))).toBeNull();
  });

  it("offers single sign-on from options alone, with no environment", async () => {
    await withOutboard(site, () => none, { identity: () => "ana@example.com" }).fetch(new Request("https://acme.com/"), {}, {});
    expect(cloudflareOptions().sso).toBe(true);
  });
});

describe("/outboard/sso", () => {
  const sso = { identity: (req: Request) => req.headers.get("x-test-sso"), sso: true };

  it("signs in the person single sign-on names, with a session of Outboard's own", async () => {
    const { outboard } = testOutboard(sso);
    const c = client(outboard);
    const res = await c.call("GET", "/outboard/sso?next=%2Fpricing", undefined, { "x-test-sso": "Ana@Example.com" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/pricing");
    const set = res.headers.getSetCookie().join("\n");
    expect(set).toContain("outboard_session=");
    expect(set).toContain("outboard_on=1");
    // From here on the session alone: no header from any proxy.
    const session = await client(outboard, res.headers.getSetCookie().map((x) => x.split(";")[0]!).join("; ")).call("GET", "/outboard/api/session");
    expect(session.status).toBe(200);
    expect((await session.json()).user.handle).toBe("ana");
  });

  it("sends someone single sign-on approved, but who isn't one of the site's people, back with the reason", async () => {
    const { outboard, store } = testOutboard(sso);
    const before = store.commits.length;
    const res = await client(outboard).call("GET", "/outboard/sso", undefined, { "x-test-sso": "stranger@example.com" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/outboard?error=stranger&next=%2F");
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(store.commits.length).toBe(before);
    const page = await (await client(outboard).call("GET", "/outboard?error=stranger")).text();
    expect(page).toContain("isn’t one of Test Site’s people yet");
  });

  it("sends a request single sign-on says nothing of back to sign in another way", async () => {
    const { outboard } = testOutboard(sso);
    const res = await client(outboard).call("GET", "/outboard/sso?next=https%3A%2F%2Fevil.example%2F");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/outboard?error=sso&next=%2F");
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("isn't there without an identity", async () => {
    const { outboard } = testOutboard();
    expect((await client(outboard).call("GET", "/outboard/sso")).status).toBe(404);
  });

  it("puts its button on the sign-in page only when it is set up, beside the other ways in", async () => {
    const page = async (extra: Parameters<typeof testOutboard>[0]) => (await client(testOutboard(extra).outboard).call("GET", "/outboard?next=%2Fpricing")).text();
    const on = await page(sso);
    expect(on).toContain('href="/outboard/sso?next=%2Fpricing"');
    expect(on).toContain("Continue with single sign-on");
    expect(on).toContain('id="passkey"');
    const named = await page({ ...sso, sso: "Google" });
    expect(named).toContain(">Continue with Google</a>");
    expect(await page({ ...sso, sso: "<b>Okta</b>" })).toContain(">Continue with &lt;b&gt;Okta&lt;/b&gt;</a>");
    expect(await page({})).not.toContain("/outboard/sso");
    expect(await page({ identity: sso.identity })).not.toContain("/outboard/sso");
  });
});
