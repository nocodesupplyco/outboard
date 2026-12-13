// Single sign-on through Cloudflare Access: who a request is, from the
// token Access signs for everyone it lets through (`Cf-Access-Jwt-Assertion`).
// The token is checked here, on Web Crypto, against the team's own published
// keys: its signature, the application it was made for (`aud`), the team that
// made it (`iss`) and its dates. Nothing else about the request is believed.
// `Cf-Access-Authenticated-User-Email` is a plain header: a Worker's
// workers.dev address and its preview URLs are not behind Access, and anyone
// can send it there.
//
// What comes back is an email or null, never an error: a request without a
// good token is simply nobody, and Outboard's own sign-in carries on.

export interface CloudflareAccessOptions {
  /** The Zero Trust team: `acme`, `acme.cloudflareaccess.com` or its https address. */
  teamDomain: string;
  /** The Access application's Application Audience (AUD) tag. */
  aud: string;
  /** How the team's keys are fetched (default: global fetch). */
  fetch?: typeof fetch;
  now?: () => number;
}

/** How long the team's keys are kept before they are fetched again. */
const KEYS_TTL_MS = 60 * 60_000;
/** An unknown key id fetches the keys again (Access rotates them), this often at most. */
const REFETCH_MS = 60_000;
/** How far this clock and Cloudflare's may disagree. */
const LEEWAY_S = 60;

interface Jwk {
  kid?: unknown;
  kty?: unknown;
  n?: unknown;
  e?: unknown;
}

/** The team's address, `https://<team>.cloudflareaccess.com`, or null when it isn't one. */
export function accessIssuer(teamDomain: string): string | null {
  const host = teamDomain.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(host)) return null;
  return `https://${host.includes(".") ? host : `${host}.cloudflareaccess.com`}`;
}

function decode(part: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return null;
  try {
    return Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function json(part: string): Record<string, unknown> | null {
  const bytes = decode(part);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * An `identity` for `createOutboard` (and `withOutboard`'s options): the
 * email in a request's Access token, once the token checks out, else null.
 */
export function cloudflareAccess(options: CloudflareAccessOptions): (req: Request) => Promise<string | null> {
  const issuer = accessIssuer(options.teamDomain);
  const aud = options.aud.trim();
  const now = options.now ?? Date.now;
  let keys = new Map<string, Promise<CryptoKey | null>>();
  let fetched = 0;
  let fetching: Promise<void> | null = null;

  const load = (): Promise<void> =>
    (fetching ??= (async () => {
      try {
        const res = await (options.fetch ?? fetch)(`${issuer}/cdn-cgi/access/certs`, { headers: { accept: "application/json" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { keys?: unknown };
        const next = new Map<string, Promise<CryptoKey | null>>();
        for (const jwk of Array.isArray(body.keys) ? (body.keys as Jwk[]) : []) {
          if (typeof jwk?.kid !== "string" || jwk.kty !== "RSA" || typeof jwk.n !== "string" || typeof jwk.e !== "string") continue;
          // Only what a public RSA key is, as this algorithm and for verifying: nothing a key says of itself.
          next.set(
            jwk.kid,
            crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]).catch(() => null),
          );
        }
        keys = next;
      } catch (error) {
        console.error("[outboard] Cloudflare Access: the team's keys couldn't be read:", error instanceof Error ? error.message : error);
      } finally {
        fetched = now();
        fetching = null;
      }
    })());

  const keyFor = async (kid: string): Promise<CryptoKey | null> => {
    if (!fetched || now() - fetched > KEYS_TTL_MS) await load();
    // A key this copy hasn't seen: Access may have rotated them.
    else if (!keys.has(kid) && now() - fetched > REFETCH_MS) await load();
    return (await keys.get(kid)) ?? null;
  };

  return async (req) => {
    if (!issuer || !aud) return null;
    const token = req.headers.get("cf-access-jwt-assertion");
    if (!token || token.length > 8192) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [head, body, sig] = parts as [string, string, string];
    const header = json(head);
    // One algorithm, named here: the token doesn't get to choose.
    if (!header || header.alg !== "RS256" || typeof header.kid !== "string") return null;
    const signature = decode(sig);
    if (!signature) return null;
    const key = await keyFor(header.kid);
    if (!key) return null;
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature as BufferSource, new TextEncoder().encode(`${head}.${body}`)).catch(() => false);
    if (!ok) return null;
    const claims = json(body);
    if (!claims) return null;
    if (claims.iss !== issuer) return null;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(aud)) return null;
    const at = Math.floor(now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S <= at) return null;
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf - LEEWAY_S > at)) return null;
    // A person's token carries their email; a service token's carries none.
    return typeof claims.email === "string" && claims.email.includes("@") ? claims.email.trim().toLowerCase() : null;
  };
}
