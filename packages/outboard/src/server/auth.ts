// Sign-in links, sessions, agent and person tokens (contracts §3 Auth, §5).
// One token shape for all of them: base64url(JSON payload) + "." +
// base64url(HMAC-SHA256(payload)), the payload carrying `typ` so a token
// minted for one purpose never passes as another. Signing is Web Crypto.

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const LINK_TTL_MS = 15 * 60 * 1000;
export const HANDOFF_TTL_MS = 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const PERSON_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** An agent's key: 90 days, like a person's. */
export const AGENT_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = "outboard_session";
export const ON_COOKIE = "outboard_on";

export interface LinkPayload {
  typ: "link";
  email: string;
  next: string;
  exp: number;
}
/** A signed-in person moving to another of the site's deployments — a
 *  release's preview, or back to the site: good for one minute, and
 *  only at the origin it names. */
export interface HandoffPayload {
  typ: "handoff";
  email: string;
  next: string;
  /** The origin whose callback may take it. */
  aud: string;
  /** The release to be in there (`main` for general feedback). */
  scope: string;
  /** The deployment that made it, where the person is signed in too. */
  from?: string;
  exp: number;
}
export interface SessionPayload {
  typ: "session";
  email: string;
  exp: number;
  /** When it was issued; older sessions carry none (their `exp` less 30 days). */
  iat?: number;
  /** Its own id: signing out lists it in the person's `sessionsEnded`, so it stops here and nowhere else. */
  sid?: string;
  /** The deployment whose handoff started it: signing out here signs out there too. */
  from?: string;
}
/** Signing out of the deployment a session was handed from: good for
 *  one minute, only at the origin it names, and only for that person's
 *  session there. */
export interface SignoutPayload {
  typ: "signout";
  email: string;
  /** The origin whose session ends. */
  aud: string;
  /** Where the browser goes after: the page it signed out on. */
  back: string;
  exp: number;
}
/** A sign-in link an admin copies and sends however they like: good
 *  for seven days, until the person saves a passkey after it was made, or
 *  until their `tokensFrom` passes it. */
export interface InvitePayload {
  typ: "invite";
  email: string;
  iat: number;
  exp: number;
}
/** A passkey ceremony's challenge, in an HttpOnly cookie for five minutes:
 *  `email` when it saves a passkey for someone signed in. */
export interface ChallengePayload {
  typ: "challenge";
  c: string;
  email?: string;
  exp: number;
}
export interface AgentPayload {
  typ: "agent";
  agent: string;
  /** A scope (release slug or `main`), or `*` for every scope. */
  scope: string;
  iat: number;
  /** When it stops working; keys minted before it had one count 90 days from `iat`. */
  exp?: number;
}
/** Claude Code acting for a person: what their role allows, as them. */
export interface PersonPayload {
  typ: "person";
  email: string;
  iat: number;
  exp: number;
}
/** An app registered for OAuth: its redirect addresses and name,
 *  carried in its own client id, so registering stores nothing. */
export interface ClientPayload {
  typ: "client";
  uris: string[];
  name: string;
  iat: number;
}
/** A person's yes on the consent page, waiting for their Allow. */
export interface ConsentPayload {
  typ: "consent";
  email: string;
  /** The client id's hash. */
  client: string;
  uri: string;
  challenge: string;
  state?: string;
  exp: number;
}
/** An authorization code: good for two minutes, only with the PKCE
 *  verifier its challenge names and at the address it was asked for. */
export interface CodePayload {
  typ: "code";
  email: string;
  client: string;
  uri: string;
  challenge: string;
  exp: number;
}
/** What an app trades for a new access token: 90 days from its last
 *  use, refused with the person's other tokens once they leave or sign out
 *  everywhere. */
export interface RefreshPayload {
  typ: "refresh";
  email: string;
  client: string;
  iat: number;
  exp: number;
}
/** The live Outboard's own pass through a release preview's lock: what
 *  its agent, QA and pictures carry to read a preview's pages. Good for ten
 *  minutes, and only at the preview it names. */
export interface PassPayload {
  typ: "pass";
  /** The preview's origin. */
  aud: string;
  exp: number;
}
export type TokenPayload = LinkPayload | HandoffPayload | SessionPayload | AgentPayload | PersonPayload | InvitePayload | ChallengePayload | ClientPayload | ConsentPayload | CodePayload | RefreshPayload | PassPayload | SignoutPayload;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}
function fromBase64url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  return new Uint8Array(Buffer.from(text, "base64url"));
}

/** Equal length and every byte compared, whatever differs first. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export class Signer {
  private keyPromise: Promise<CryptoKey>;
  constructor(secret: string) {
    this.keyPromise = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  }
  private async mac(data: string): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.sign("HMAC", await this.keyPromise, enc.encode(data)));
  }
  async sign(payload: TokenPayload): Promise<string> {
    const body = base64url(enc.encode(JSON.stringify(payload)));
    return `${body}.${base64url(await this.mac(body))}`;
  }
  /** The payload when the signature holds, the type matches and it has not expired. */
  async verify<T extends TokenPayload["typ"]>(token: string | null | undefined, typ: T, now = Date.now()): Promise<Extract<TokenPayload, { typ: T }> | null> {
    if (typeof token !== "string" || token.length > 4096) return null;
    const dot = token.indexOf(".");
    if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
    const body = token.slice(0, dot);
    const sig = fromBase64url(token.slice(dot + 1));
    if (sig === null) return null;
    if (!timingSafeEqual(sig, await this.mac(body))) return null;
    const raw = fromBase64url(body);
    if (raw === null) return null;
    let payload: unknown;
    try {
      payload = JSON.parse(dec.decode(raw));
    } catch {
      return null;
    }
    if (typeof payload !== "object" || payload === null || (payload as { typ?: unknown }).typ !== typ) return null;
    const exp = (payload as { exp?: unknown }).exp;
    if (exp !== undefined && (typeof exp !== "number" || exp <= now)) return null;
    return payload as Extract<TokenPayload, { typ: T }>;
  }
}

/** The shortest secret Outboard signs with. */
export const MIN_SECRET_LENGTH = 32;

/** The secret: an explicit one, else `OUTBOARD_SECRET`, else one generated
 *  once into `<repoRoot>/.outboard/secret` (and `.outboard/` gitignored). */
export async function resolveSecret(opts: { secret?: string; repoRoot?: string | null }): Promise<string> {
  const given = opts.secret || process.env.OUTBOARD_SECRET;
  if (given) {
    // It signs every session and key, and a signed token can be guessed at offline: a short one is refused.
    if (given.length < MIN_SECRET_LENGTH) throw new Error(`OUTBOARD_SECRET is ${given.length} characters and Outboard needs at least ${MIN_SECRET_LENGTH}. Make one with: openssl rand -base64 32`);
    return given;
  }
  if (!opts.repoRoot) throw new Error("Outboard needs a secret: set OUTBOARD_SECRET, pass `secret`, or run inside a git repository.");
  const dir = join(opts.repoRoot, ".outboard");
  const file = join(dir, "secret");
  try {
    const existing = (await readFile(file, "utf8")).trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* not yet */
  }
  await mkdir(dir, { recursive: true });
  await ensureGitignored(opts.repoRoot);
  const secret = randomBytes(32).toString("base64url");
  await writeFile(file, `${secret}\n`, { mode: 0o600 });
  return secret;
}

/** Add `.outboard/` to the repository's .gitignore unless it is already there. */
export async function ensureGitignored(repoRoot: string): Promise<void> {
  const path = join(repoRoot, ".gitignore");
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch {
    /* none yet */
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines.some((l) => l === ".outboard" || l === ".outboard/" || l === "/.outboard" || l === "/.outboard/")) return;
  await appendFile(path, `${text === "" || text.endsWith("\n") ? "" : "\n"}# Outboard's local state (its secret) — never committed\n.outboard/\n`);
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name && !(name in out)) {
      try {
        out[name] = decodeURIComponent(value);
      } catch {
        out[name] = value;
      }
    }
  }
  return out;
}

export function cookie(name: string, value: string, opts: { maxAge: number; httpOnly: boolean; secure: boolean; strict?: boolean }): string {
  return [`${name}=${value}`, "Path=/", `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`, opts.strict ? "SameSite=Strict" : "SameSite=Lax", opts.httpOnly ? "HttpOnly" : "", opts.secure ? "Secure" : ""].filter(Boolean).join("; ");
}

/** A `next` that stays on this site: a path, never a scheme or `//host`. */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || next === "") return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || /[\r\n\t]/.test(next)) return "/";
  return next.slice(0, 2048);
}
