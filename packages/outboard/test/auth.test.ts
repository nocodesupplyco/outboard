import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { base64url, cookie, ensureGitignored, parseCookies, resolveSecret, safeNext, Signer, timingSafeEqual } from "../src/server/auth.js";

const signer = new Signer("a-secret-that-is-long-enough-0123456789");

describe("tokens", () => {
  it("round-trip a magic link, a session and an agent token", async () => {
    const link = await signer.sign({ typ: "link", email: "a@b.co", next: "/x", exp: Date.now() + 60_000 });
    expect(await signer.verify(link, "link")).toMatchObject({ email: "a@b.co", next: "/x" });
    const agent = await signer.sign({ typ: "agent", agent: "claude", scope: "main", iat: 1 });
    expect(await signer.verify(agent, "agent")).toMatchObject({ agent: "claude", scope: "main" });
  });

  it("refuse a tampered payload or signature", async () => {
    const token = await signer.sign({ typ: "session", email: "a@b.co", exp: Date.now() + 60_000 });
    const [body, sig] = token.split(".") as [string, string];
    const forged = base64url(new TextEncoder().encode(JSON.stringify({ typ: "session", email: "admin@b.co", exp: Date.now() + 60_000 })));
    expect(await signer.verify(`${forged}.${sig}`, "session")).toBeNull();
    const flipped = sig.slice(0, -2) + (sig.endsWith("A") ? "BB" : "AA");
    expect(await signer.verify(`${body}.${flipped}`, "session")).toBeNull();
    expect(await signer.verify(`${body}`, "session")).toBeNull();
    expect(await signer.verify(`${body}.${sig}.x`, "session")).toBeNull();
    expect(await signer.verify("", "session")).toBeNull();
    expect(await signer.verify(undefined, "session")).toBeNull();
    // Another secret's token.
    const other = await new Signer("another-secret-0123456789-abcdefghij").sign({ typ: "session", email: "a@b.co", exp: Date.now() + 60_000 });
    expect(await signer.verify(other, "session")).toBeNull();
  });

  it("refuse an expired token", async () => {
    const token = await signer.sign({ typ: "link", email: "a@b.co", next: "/", exp: Date.now() - 1 });
    expect(await signer.verify(token, "link")).toBeNull();
    const fresh = await signer.sign({ typ: "link", email: "a@b.co", next: "/", exp: 1_000 });
    expect(await signer.verify(fresh, "link", 999)).not.toBeNull();
    expect(await signer.verify(fresh, "link", 1_000)).toBeNull();
  });

  it("never pass one kind of token as another", async () => {
    const link = await signer.sign({ typ: "link", email: "a@b.co", next: "/", exp: Date.now() + 60_000 });
    expect(await signer.verify(link, "session")).toBeNull();
    expect(await signer.verify(link, "agent")).toBeNull();
  });

  it("compares in constant time over equal lengths", () => {
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});

describe("cookies and next", () => {
  it("parse and write cookies", () => {
    expect(parseCookies("a=1; outboard_session=x.y; b=%20c")).toEqual({ a: "1", outboard_session: "x.y", b: " c" });
    const c = cookie("outboard_session", "t", { maxAge: 10, httpOnly: true, secure: true });
    expect(c).toBe("outboard_session=t; Path=/; Max-Age=10; SameSite=Lax; HttpOnly; Secure");
    expect(cookie("outboard_on", "1", { maxAge: 10, httpOnly: false, secure: false })).toBe("outboard_on=1; Path=/; Max-Age=10; SameSite=Lax");
  });

  it("keeps next on this site", () => {
    expect(safeNext("/pricing#outboard=main/3")).toBe("/pricing#outboard=main/3");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("/a\nb")).toBe("/");
    expect(safeNext(42)).toBe("/");
  });
});

describe("the secret", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("prefers an explicit secret, then the environment", async () => {
    const env = "from-env-0123456789abcdef0123456789";
    const explicit = "explicit-0123456789abcdef0123456789";
    vi.stubEnv("OUTBOARD_SECRET", env);
    expect(await resolveSecret({ secret: explicit })).toBe(explicit);
    expect(await resolveSecret({})).toBe(env);
  });

  it("refuses one shorter than 32 characters, and says how to make one", async () => {
    vi.stubEnv("OUTBOARD_SECRET", "hunter2");
    await expect(resolveSecret({})).rejects.toThrow(/7 characters.*at least 32.*openssl rand -base64 32/);
    await expect(resolveSecret({ secret: "short" })).rejects.toThrow(/at least 32/);
  });

  it("is generated once into .outboard/ and .outboard/ is gitignored", async () => {
    vi.stubEnv("OUTBOARD_SECRET", "");
    const dir = mkdtempSync(join(tmpdir(), "outboard-secret-"));
    dirs.push(dir);
    writeFileSync(join(dir, ".gitignore"), "node_modules/");
    const a = await resolveSecret({ repoRoot: dir });
    const b = await resolveSecret({ repoRoot: dir });
    expect(a).toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(statSync(join(dir, ".outboard/secret")).mode & 0o777).toBe(0o600);
    const ignore = readFileSync(join(dir, ".gitignore"), "utf8");
    expect(ignore.startsWith("node_modules/\n")).toBe(true);
    expect(ignore).toContain("\n.outboard/\n");
    await ensureGitignored(dir);
    expect(readFileSync(join(dir, ".gitignore"), "utf8").match(/\.outboard\//g)?.length).toBe(1);
  });
});

describe("a local request", () => {
  it("is never one a proxy forwarded", async () => {
    const { isLocalRequest } = await import("../src/server/index.js");
    const at = "http://localhost:4321/outboard/api/auth/start";
    expect(isLocalRequest(new Request(at), { clientAddress: "127.0.0.1" }, true)).toBe(true);
    expect(isLocalRequest(new Request(at, { headers: { "x-forwarded-for": "203.0.113.9" } }), { clientAddress: "127.0.0.1" }, true)).toBe(false);
    expect(isLocalRequest(new Request(at, { headers: { "x-real-ip": "203.0.113.9" } }), undefined, true)).toBe(false);
    expect(isLocalRequest(new Request(at), { clientAddress: "203.0.113.9" }, true)).toBe(false);
  });
  it("is asked for at this machine's own name, and never by another site's page", async () => {
    const { isLocalRequest } = await import("../src/server/index.js");
    const here = { clientAddress: "127.0.0.1" };
    for (const at of ["http://127.0.0.1:4400/outboard/api/auth/start", "http://[::1]:4400/outboard/api/auth/start", "http://site.localhost:4400/outboard/api/auth/start"]) expect(isLocalRequest(new Request(at), here, true), at).toBe(true);
    // A name that only resolves here, or the public name a proxy kept.
    for (const at of ["http://rebind.example.com:4400/outboard/api/auth/start", "https://www.example.com/outboard/api/auth/start"]) expect(isLocalRequest(new Request(at), here, true), at).toBe(false);
    const at = "http://localhost:4400/outboard/api/auth/start";
    expect(isLocalRequest(new Request(at, { headers: { "sec-fetch-site": "same-origin" } }), here, true)).toBe(true);
    expect(isLocalRequest(new Request(at, { headers: { "sec-fetch-site": "cross-site" } }), here, true)).toBe(false);
  });

  it("is only ever one on a developer's machine, whatever Host it names", async () => {
    const { isLocalRequest } = await import("../src/server/index.js");
    expect(isLocalRequest(new Request("http://localhost:4321/outboard"), { clientAddress: "127.0.0.1" }, false)).toBe(false);
    expect(isLocalRequest(new Request("http://127.0.0.1/outboard"), undefined, false)).toBe(false);
  });
});
