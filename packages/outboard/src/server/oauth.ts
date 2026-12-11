// Outboard as its own OAuth server (contracts §5), so an app that
// signs in with OAuth — Claude and ChatGPT's custom connectors, any MCP
// client — connects to `/outboard/mcp` from its address alone and works there
// as the person who allowed it. Nothing is stored: a client id carries its
// own registration, codes and tokens are signed like every other Outboard
// token (OUTBOARD_SECRET), and a person's sign-in is Outboard's own
// (a passkey or a copied link). PKCE (S256) on every code.
//
// The access token is a person token, good for an hour; the
// refresh token gets another for 90 days from its last use. Both stop
// when the person leaves users.json or signs out everywhere (`tokensFrom`).

import { type Signer, base64url } from "./auth.js";
import { requestText } from "./body.js";
import type { User } from "./types.js";

export const ACCESS_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 2 * 60 * 1000;
const CONSENT_TTL_MS = 10 * 60 * 1000;

export interface ConsentView {
  /** The app's own name for itself, as it registered. */
  app: string;
  /** Where it sends the person back to: the host they can trust or not. */
  host: string;
  /** The signed consent the Allow button sends. */
  token: string;
  /** The person, and what their role lets the app do. */
  name: string;
  can: string;
}

export interface OAuthDeps {
  signer: Signer;
  /** Outboard's base path, `/outboard`. */
  base: string;
  /** This Outboard's own origin. */
  origin: string;
  users: User[];
  siteName: string;
  revoked(user: User, iat: number): boolean;
  /** Whoever is signed in to Outboard in this browser. */
  sessionUser(): Promise<User | null>;
  /** What the person's role lets an app do as them, in a few words. */
  can(user: User): string;
  /** A request from another origin, refused (a form post's CSRF guard). */
  crossOrigin(req: Request): Response | null;
  /** The sign-in page as the consent step (or a problem on it). */
  page(input: { consent?: ConsentView; problem?: string; next?: string }, status?: number): Response;
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version", "Access-Control-Max-Age": "86400" };
const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" };

function json(body: unknown, status = 200, cors = true): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE, ...(cors ? CORS : {}) } });
}
/** An OAuth error, in RFC 6749's shape. */
const oauthError = (error: string, description: string, status = 400) => json({ error, error_description: description }, status);

/** Where the MCP endpoint's 401 points an app (RFC 9728): inside the base
 *  path, which every adapter routes. */
export const resourceMetadataUrl = (origin: string, base: string) => `${origin}${base}/.well-known/oauth-protected-resource`;

/** The well-known addresses at the site's root (RFC 8414, RFC 9728), which
 *  an adapter routes to Outboard beside its base path: as `sub`, or null. */
export function wellKnownSub(path: string, base: string): string | null {
  if (path === `/.well-known/oauth-authorization-server${base}`) return "/.well-known/oauth-authorization-server";
  if (path === `/.well-known/oauth-protected-resource${base}/mcp` || path === `/.well-known/oauth-protected-resource${base}`) return "/.well-known/oauth-protected-resource";
  return null;
}
/** The root paths an adapter sends to Outboard for OAuth discovery. */
export const wellKnownPaths = (base: string) => [`/.well-known/oauth-authorization-server${base}`, `/.well-known/oauth-protected-resource${base}/mcp`];

async function hash(text: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

/** A redirect address an app may register: https, or http on this machine (a desktop client). */
function redirectOk(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 512) return false;
  try {
    const u = new URL(raw);
    if (u.hash || u.username || u.password) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** A loopback redirect matches whatever port the app listens on (RFC 8252 §7.3). */
function sameRedirect(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  try {
    const a = new URL(registered);
    const b = new URL(asked);
    return a.protocol === "http:" && b.protocol === "http:" && a.hostname === b.hostname && ["localhost", "127.0.0.1", "[::1]"].includes(a.hostname) && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

function back(uri: string, params: Record<string, string | undefined>): Response {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { Location: u.toString(), ...NO_STORE } });
}

async function formOf(req: Request): Promise<Record<string, string>> {
  const raw = await requestText(req, 16_384);
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      const data = JSON.parse(raw) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(data).filter((e): e is [string, string] => typeof e[1] === "string"));
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

export function authorizationServerMetadata(origin: string, base: string) {
  const issuer = `${origin}${base}`;
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
}

export function protectedResourceMetadata(origin: string, base: string, siteName: string) {
  return {
    resource: `${origin}${base}/mcp`,
    authorization_servers: [`${origin}${base}`],
    bearer_methods_supported: ["header"],
    resource_name: `Outboard · ${siteName}`,
  };
}

/** Outboard's OAuth routes, or null for any other path. */
export async function handleOAuth(req: Request, sub: string, deps: OAuthDeps): Promise<Response | null> {
  const method = req.method.toUpperCase();
  const { signer, origin, base } = deps;
  const ours = sub === "/.well-known/oauth-authorization-server" || sub === "/.well-known/oauth-protected-resource" || sub === "/.well-known/oauth-protected-resource/mcp" || sub.startsWith("/oauth/");
  if (!ours) return null;
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (sub === "/.well-known/oauth-authorization-server" && (method === "GET" || method === "HEAD")) return json(authorizationServerMetadata(origin, base));
  if (sub.startsWith("/.well-known/oauth-protected-resource") && (method === "GET" || method === "HEAD")) return json(protectedResourceMetadata(origin, base, deps.siteName));

  // Registration (RFC 7591): the client id is the registration, signed.
  if (sub === "/oauth/register" && method === "POST") {
    let raw: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(await requestText(req, 16_384)) as unknown;
      if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
    } catch {
      return oauthError("invalid_client_metadata", "Send the registration as JSON.");
    }
    const uris = Array.isArray(raw.redirect_uris) ? raw.redirect_uris : [];
    if (uris.length === 0 || uris.length > 10 || !uris.every(redirectOk)) return oauthError("invalid_redirect_uri", "Register one to ten redirect addresses, each https (or http on localhost).");
    const name = (typeof raw.client_name === "string" ? raw.client_name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "").slice(0, 80) || new URL(uris[0] as string).host;
    const now = Date.now();
    const clientId = await signer.sign({ typ: "client", uris: uris as string[], name, iat: now });
    return json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(now / 1000),
        client_name: name,
        redirect_uris: uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        // A public client: PKCE stands in for a secret, whatever it asked for.
        token_endpoint_auth_method: "none",
      },
      201,
    );
  }

  if (sub === "/oauth/authorize" && (method === "GET" || method === "HEAD")) {
    const q = new URL(req.url).searchParams;
    const client = await signer.verify(q.get("client_id"), "client");
    const uri = q.get("redirect_uri") ?? client?.uris[0] ?? "";
    // An unknown app, or an address it didn't register: said here, never sent anywhere.
    if (!client || !client.uris.some((r) => sameRedirect(r, uri))) {
      return deps.page({ problem: "This app’s sign-in request isn’t one Outboard can trust. Go back to the app and connect again." }, 400);
    }
    const state = q.get("state") ?? undefined;
    if (q.get("response_type") !== "code") return back(uri, { error: "unsupported_response_type", state });
    const challenge = q.get("code_challenge") ?? "";
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return back(uri, { error: "invalid_request", error_description: "PKCE with S256 is required.", state });
    const user = await deps.sessionUser();
    if (!user) {
      const url = new URL(req.url);
      return new Response(null, { status: 303, headers: { Location: `${base || "/"}?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`, ...NO_STORE } });
    }
    const consent = await signer.sign({ typ: "consent", email: user.email, client: await hash(q.get("client_id")!), uri, challenge, ...(state !== undefined ? { state } : {}), exp: Date.now() + CONSENT_TTL_MS });
    return deps.page({ consent: { app: client.name, host: new URL(uri).host, token: consent, name: user.name, can: deps.can(user) } });
  }

  if (sub === "/oauth/authorize" && method === "POST") {
    const bad = deps.crossOrigin(req);
    if (bad) return bad;
    const form = await formOf(req);
    const consent = await signer.verify(form.consent, "consent");
    const user = await deps.sessionUser();
    if (!consent || !user || user.email !== consent.email) return deps.page({ problem: "That request to connect an app has expired. Go back to the app and connect again." }, 400);
    if (form.allow !== "1") return back(consent.uri, { error: "access_denied", state: consent.state });
    const code = await signer.sign({ typ: "code", email: user.email, client: consent.client, uri: consent.uri, challenge: consent.challenge, exp: Date.now() + CODE_TTL_MS });
    return back(consent.uri, { code, state: consent.state });
  }

  if (sub === "/oauth/token" && method === "POST") {
    const form = await formOf(req);
    const clientId = form.client_id ?? "";
    if (!(await signer.verify(clientId, "client"))) return oauthError("invalid_client", "Unknown client: register again.", 401);
    const client = await hash(clientId);
    let email: string;
    if (form.grant_type === "authorization_code") {
      const code = await signer.verify(form.code, "code");
      if (!code || code.client !== client || !sameRedirect(code.uri, form.redirect_uri ?? "")) return oauthError("invalid_grant", "That code has expired or isn’t this app’s.");
      if (!form.code_verifier || (await hash(form.code_verifier)) !== code.challenge) return oauthError("invalid_grant", "The PKCE verifier doesn’t match.");
      email = code.email;
    } else if (form.grant_type === "refresh_token") {
      const refresh = await signer.verify(form.refresh_token, "refresh");
      if (!refresh || refresh.client !== client) return oauthError("invalid_grant", "That refresh token has expired or isn’t this app’s.");
      const user = deps.users.find((u) => u.email === refresh.email);
      if (!user || deps.revoked(user, refresh.iat)) return oauthError("invalid_grant", "This connection was signed out. Connect the app again.");
      email = refresh.email;
    } else return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
    const user = deps.users.find((u) => u.email === email);
    if (!user) return oauthError("invalid_grant", "That person is no longer in Outboard.");
    const now = Date.now();
    const access = await signer.sign({ typ: "person", email, iat: now, exp: now + ACCESS_TTL_MS });
    const refresh = await signer.sign({ typ: "refresh", email, client, iat: now, exp: now + REFRESH_TTL_MS });
    return json({ access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh });
  }

  return json({ error: "Not found." }, 404);
}
