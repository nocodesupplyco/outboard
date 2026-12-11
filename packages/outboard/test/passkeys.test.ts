// Sign-in without email: links an admin copies, passkeys kept in
// users.json, signing someone out everywhere, and the SSO hook.

import { describe, expect, it, vi } from "vitest";
import { base64url, derToRaw, verifyAssertion, verifyRegistration } from "../src/server/passkey.js";
import { client, ORIGIN, signIn, testOutboard } from "./helpers.js";

const enc = new TextEncoder();
const sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) (out.set(p, i), (i += p.length));
  return out;
};

/** r‖s → ASN.1 DER, as an authenticator sends an ES256 signature. */
function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if (v[0]! & 0x80) v = cat(new Uint8Array([0]), v);
    return cat(new Uint8Array([0x02, v.length]), v);
  };
  const body = cat(int(raw.slice(0, 32)), int(raw.slice(32)));
  return cat(new Uint8Array([0x30, body.length]), body);
}

/** A software authenticator: one ES256 passkey for a host. */
async function authenticator(host = "localhost") {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const id = crypto.getRandomValues(new Uint8Array(16));
  const rpIdHash = await sha(enc.encode(host));
  return {
    id: base64url(id),
    async create(challenge: string, origin = `http://${host}:4400`) {
      const clientData = enc.encode(JSON.stringify({ type: "webauthn.create", challenge, origin }));
      // rpIdHash, flags (UP | UV | AT), counter, aaguid, credential id length + id.
      const auth = cat(rpIdHash, new Uint8Array([0x45, 0, 0, 0, 0]), new Uint8Array(16), new Uint8Array([0, id.length]), id);
      return { id: base64url(id), clientDataJSON: base64url(clientData), authenticatorData: base64url(auth), publicKey: base64url(spki), alg: -7 };
    },
    async get(challenge: string, opts: { origin?: string; flags?: number; tamper?: boolean } = {}) {
      const clientData = enc.encode(JSON.stringify({ type: "webauthn.get", challenge, origin: opts.origin ?? `http://${host}:4400` }));
      const auth = cat(rpIdHash, new Uint8Array([opts.flags ?? 0x05, 0, 0, 0, 1]));
      const signed = cat(auth, await sha(clientData));
      const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed));
      if (opts.tamper) raw[5] ^= 1;
      return { id: base64url(id), clientDataJSON: base64url(clientData), authenticatorData: base64url(auth), signature: base64url(rawToDer(raw)) };
    },
  };
}

const cookieOf = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .find((c) => c.startsWith(`${name}=`));

describe("passkey checks", () => {
  it("turn a DER signature into r‖s, padding short integers", () => {
    const raw = new Uint8Array(64).fill(7);
    raw[0] = 0;
    raw[1] = 0x90;
    raw[32] = 0x80;
    expect(derToRaw(rawToDer(raw))).toEqual(raw);
    expect(derToRaw(new Uint8Array([0x30, 2, 0x02, 0]))).toBeNull();
  });

  it("take a passkey made for this host and refuse one made elsewhere", async () => {
    const a = await authenticator();
    const made = await verifyRegistration(await a.create("abc"), "abc", [ORIGIN]);
    expect(made).toMatchObject({ id: a.id, alg: -7 });
    expect(await verifyRegistration(await a.create("abc"), "xyz", [ORIGIN])).toMatch(/expired/);
    expect(await verifyRegistration(await a.create("abc", "https://evil.example"), "abc", [ORIGIN])).toMatch(/another site/);
    const other = await authenticator("evil.example");
    expect(await verifyRegistration(await other.create("abc", ORIGIN), "abc", [ORIGIN])).toMatch(/another site/);
  });

  it("check a signature, the person's presence and the ceremony", async () => {
    const a = await authenticator();
    const made = (await verifyRegistration(await a.create("c1"), "c1", [ORIGIN])) as { id: string; key: string; alg: number };
    const pk = { ...made, name: "Mac", added: new Date().toISOString() };
    expect(await verifyAssertion(await a.get("c2"), pk, "c2", [ORIGIN])).toBe(true);
    expect(await verifyAssertion(await a.get("c2", { tamper: true }), pk, "c2", [ORIGIN])).toMatch(/signature/);
    expect(await verifyAssertion(await a.get("c2", { flags: 0x04 }), pk, "c2", [ORIGIN])).toMatch(/there/);
    expect(await verifyAssertion(await a.get("c2"), pk, "other", [ORIGIN])).toMatch(/expired/);
    // A create answer offered as a sign-in.
    const asGet = { ...(await a.get("c3")), clientDataJSON: (await a.create("c3")).clientDataJSON };
    expect(await verifyAssertion(asGet, pk, "c3", [ORIGIN])).toMatch(/different question/);
    // Another passkey's signature under this key.
    const b = await authenticator();
    expect(await verifyAssertion(await b.get("c4"), pk, "c4", [ORIGIN])).toMatch(/signature/);
  });
});

describe("signing in without email", () => {
  async function adminLink(outboard: Parameters<typeof signIn>[0], handle: string): Promise<string> {
    const cobie = await signIn(outboard, "cobie@example.com");
    const res = await cobie.json("POST", `/outboard/api/users/${handle}/link`, {});
    expect(res.status).toBe(200);
    return new URL(res.body.link).searchParams.get("token")!;
  }

  it("lets an admin copy a sign-in link that signs in only from its button", async () => {
    const { outboard } = testOutboard();
    const token = await adminLink(outboard, "ana");
    // Only an admin mints one.
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("POST", "/outboard/api/users/ana/link", {})).status).toBe(403);
    // The GET (a chat app's link preview, too) shows a page and sets no cookie.
    const page = (await outboard.handle(new Request(`${ORIGIN}/outboard/auth/callback?token=${encodeURIComponent(token)}`)))!;
    expect(page.status).toBe(200);
    expect(page.headers.getSetCookie()).toEqual([]);
    const html = await page.text();
    expect(html).toContain("Continue as Ana Ruiz");
    expect(html).toContain("Save a passkey");
    // The button signs in.
    const anon = client(outboard);
    const res = await anon.call("POST", "/outboard/api/auth/invite", { token });
    expect(res.status).toBe(200);
    const ana = client(outboard, cookieOf(res, "outboard_session")!);
    expect((await ana.json("GET", "/outboard/api/session")).body.user.handle).toBe("ana");
    // Never as another kind of token.
    expect((await anon.call("POST", "/outboard/api/auth/invite", { token: "x.y" })).status).toBe(401);
  });

  it("saves a passkey to users.json, signs in with it, and ends the copied link", async () => {
    const { outboard, store } = testOutboard();
    const token = await adminLink(outboard, "ana");
    const anon = client(outboard);
    const ana = client(outboard, cookieOf(await anon.call("POST", "/outboard/api/auth/invite", { token }), "outboard_session")!);
    const a = await authenticator();
    const opts = await ana.call("POST", "/outboard/api/passkeys/options", {});
    const { publicKey } = await opts.json();
    expect(publicKey.rp.id).toBe("localhost");
    expect(publicKey.user.name).toBe("ana@example.com");
    const withChallenge = client(outboard, `${ana.cookie}; ${cookieOf(opts, "outboard_challenge")}`);
    const saved = await withChallenge.json("POST", "/outboard/api/passkeys", { name: "Mac", credential: await a.create(publicKey.challenge) });
    expect(saved.status).toBe(200);
    expect(saved.body.passkeys).toEqual([{ id: a.id, name: "Mac", added: expect.any(String) }]);
    // In git, beside her — a public key, never anything secret.
    const users = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/users.json"))!));
    const entry = users.users.find((u: { handle: string }) => u.handle === "ana");
    expect(entry.passkeys).toEqual([{ id: a.id, key: expect.any(String), alg: -7, name: "Mac", added: expect.any(String) }]);
    // The challenge is spent with the cookie: the same answer again is refused.
    expect((await ana.json("POST", "/outboard/api/passkeys", { credential: await a.create(publicKey.challenge) })).status).toBe(400);
    // The copied link stops working once a passkey is saved after it.
    expect((await anon.call("POST", "/outboard/api/auth/invite", { token })).status).toBe(401);
    const page = await (await outboard.handle(new Request(`${ORIGIN}/outboard/auth/callback?token=${encodeURIComponent(token)}`)))!.text();
    expect(page).toContain("no longer valid");
    expect(page).not.toContain("Continue as");

    // Signing in with it.
    const ask = await anon.call("POST", "/outboard/api/auth/passkey/options", {});
    const req = (await ask.json()).publicKey;
    expect(req.rpId).toBe("localhost");
    expect(req.allowCredentials).toEqual([]);
    const signer = client(outboard, cookieOf(ask, "outboard_challenge")!);
    const done = await signer.call("POST", "/outboard/api/auth/passkey", { next: "/pricing", credential: await a.get(req.challenge) });
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ ok: true, next: "/pricing" });
    const again = client(outboard, cookieOf(done, "outboard_session")!);
    expect((await again.json("GET", "/outboard/api/session")).body.user).toMatchObject({ handle: "ana", passkeys: [{ id: a.id, name: "Mac" }] });
    // Without the challenge's cookie, or with a forged signature: refused.
    expect((await anon.call("POST", "/outboard/api/auth/passkey", { credential: await a.get(req.challenge) })).status).toBe(400);
    const ask2 = await anon.call("POST", "/outboard/api/auth/passkey/options", {});
    const c2 = (await ask2.json()).publicKey.challenge;
    const forged = await client(outboard, cookieOf(ask2, "outboard_challenge")!).call("POST", "/outboard/api/auth/passkey", { credential: await a.get(c2, { tamper: true }) });
    expect(forged.status).toBe(401);
    expect(cookieOf(forged, "outboard_session")).toBeUndefined();
    // A passkey Outboard doesn't know.
    const b = await authenticator();
    const ask3 = await anon.call("POST", "/outboard/api/auth/passkey/options", {});
    const c3 = (await ask3.json()).publicKey.challenge;
    expect((await client(outboard, cookieOf(ask3, "outboard_challenge")!).call("POST", "/outboard/api/auth/passkey", { credential: await b.get(c3) })).status).toBe(401);
    // A save's challenge never signs anyone in.
    const save = await again.call("POST", "/outboard/api/passkeys/options", {});
    const sc = (await save.json()).publicKey.challenge;
    expect((await client(outboard, cookieOf(save, "outboard_challenge")!).call("POST", "/outboard/api/auth/passkey", { credential: await a.get(sc) })).status).toBe(400);

    // Removed: it signs no one in.
    expect((await again.json("DELETE", `/outboard/api/passkeys/${encodeURIComponent(a.id)}`)).body.passkeys).toEqual([]);
    const ask4 = await anon.call("POST", "/outboard/api/auth/passkey/options", {});
    const c4 = (await ask4.json()).publicKey.challenge;
    expect((await client(outboard, cookieOf(ask4, "outboard_challenge")!).call("POST", "/outboard/api/auth/passkey", { credential: await a.get(c4) })).status).toBe(401);
  });

  it("prints a link from the command line for the first admin", async () => {
    const { outboard } = testOutboard();
    const link = await outboard.signInLink("Cobie@Example.com", "https://site.example/");
    expect(link.startsWith("https://site.example/outboard/auth/callback?token=")).toBe(true);
    const token = new URL(link).searchParams.get("token")!;
    const res = await client(outboard).call("POST", "/outboard/api/auth/invite", { token });
    expect(res.status).toBe(200);
  });

  it("signs someone out everywhere: sessions and copied links", async () => {
    const { outboard } = testOutboard();
    const token = await adminLink(outboard, "ana");
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("GET", "/outboard/api/session")).status).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("POST", "/outboard/api/users/ana/signout", {})).status).toBe(200);
    expect((await ana.json("GET", "/outboard/api/session")).status).toBe(401);
    expect((await client(outboard).call("POST", "/outboard/api/auth/invite", { token })).status).toBe(401);
    // A new sign-in works.
    await new Promise((r) => setTimeout(r, 5));
    const back = await signIn(outboard, "ana@example.com");
    expect((await back.json("GET", "/outboard/api/session")).status).toBe(200);
    // Only an admin.
    expect((await back.json("POST", "/outboard/api/users/cobie/signout", {})).status).toBe(403);
  });

  it("emails an added person their sign-in link when a mailer is set up", async () => {
    const sent: { to: string; link: string; invite?: { from: string } }[] = [];
    const { outboard } = testOutboard({ mailer: { name: "test", sendMagicLink: async (m) => void sent.push(m) } });
    const cobie = await signIn(outboard, "cobie@example.com", sent);
    expect((await cobie.json("GET", "/outboard/api/session")).body.mail).toBe(true);
    const res = await cobie.json("POST", "/outboard/api/users/ana/link", { send: true });
    expect(res.status).toBe(200);
    // The link goes to them, not back to the admin.
    expect(res.body).toEqual({ sent: "ana@example.com", expires: expect.any(String) });
    const mail = sent.at(-1)!;
    expect(mail.to).toBe("ana@example.com");
    expect(mail.invite?.from).toBe("Cobie Moss");
    // It is the same 7-day link Copy makes: its button signs in.
    const token = new URL(mail.link).searchParams.get("token")!;
    expect((await client(outboard).call("POST", "/outboard/api/auth/invite", { token })).status).toBe(200);
    // Only an admin sends one, and a failed send says so.
    const bo = await signIn(outboard, "bo@example.com", sent);
    expect((await bo.json("POST", "/outboard/api/users/ana/link", { send: true })).status).toBe(403);
    expect((await bo.json("GET", "/outboard/api/session")).body.mail).toBeUndefined();
    let down = false;
    const box: { link: string }[] = [];
    const broken = testOutboard({ mailer: { name: "test", sendMagicLink: async (m) => (down ? Promise.reject(new Error("down")) : void box.push(m)) } }).outboard;
    const admin = await signIn(broken, "cobie@example.com", box);
    down = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = await admin.json("POST", "/outboard/api/users/ana/link", { send: true });
    err.mockRestore();
    expect(failed.status).toBe(502);
    expect(failed.body.error).toContain("ana@example.com");
  });

  it("says it can't email a link when no mailer is set up", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("GET", "/outboard/api/session")).body.mail).toBe(false);
    const res = await cobie.json("POST", "/outboard/api/users/ana/link", { send: true });
    expect(res.status).toBe(409);
  });

  it("offers email on the sign-in page only when it can send it", async () => {
    // Not a developer's machine: no link on the page.
    const remote = (await testOutboard({ dev: false }).outboard.handle(new Request("https://site.example/outboard")))!;
    const html = await remote.text();
    expect(html).toContain("Sign in with a passkey");
    expect(html).toContain("Ask an admin for a sign-in link");
    expect(html).not.toContain("Email me a sign-in link");
    const withMail = testOutboard({ dev: false, mailer: { name: "test", sendMagicLink: async () => undefined } }).outboard;
    expect(await (await withMail.handle(new Request("https://site.example/outboard")))!.text()).toContain("Email me a sign-in link");
    // Its script parses (it is a string inside a template literal: escapes count twice).
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    expect(() => new Function(script)).not.toThrow();
    // Locally the link shows on the page, so email stays.
    expect(await (await testOutboard().outboard.handle(new Request(`${ORIGIN}/outboard`)))!.text()).toContain("Email me a sign-in link");
  });

  it("takes who someone is from a site's SSO, for people in users.json only", async () => {
    const { outboard } = testOutboard({ identity: (req) => req.headers.get("x-test-sso") });
    const sso = (email: string) => client(outboard).call("GET", "/outboard/api/session", undefined, { "x-test-sso": email });
    const res = await sso("Ana@Example.com");
    expect(res.status).toBe(200);
    expect((await res.json()).user.handle).toBe("ana");
    expect((await sso("stranger@example.com")).status).toBe(401);
    expect((await client(outboard).call("GET", "/outboard/api/session")).status).toBe(401);
  });
});
