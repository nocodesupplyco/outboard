// Passkeys: WebAuthn on Web Crypto, nothing else. A passkey's public
// key lives beside its person in users.json — a public key, safe in git —
// and signing in with it is a signature over a challenge Outboard signed into
// a short-lived HttpOnly cookie, so nothing is kept between the two requests.
//
// Only what a passkey needs is checked: the browser said what ceremony it
// ran, for this challenge, at this origin; the authenticator signed for this
// site's host with the person present; the signature holds under the key
// saved for that credential. Attestation is "none" (who made the
// authenticator is not Outboard's business), and the browser hands the public
// key over as SPKI (`getPublicKey()`), so there is no CBOR to parse.

import type { Passkey } from "./types.js";

export type { Passkey };

export const PASSKEY_ALGS = [-7, -8, -257] as const;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const CHALLENGE_COOKIE = "outboard_challenge";
export const MAX_PASSKEYS = 10;

const enc = new TextEncoder();

// Self-contained (atob/btoa, no Buffer and no node imports): the overlay
// bundles config.ts, which reads users.json's passkeys through this file.
export function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64(text: unknown, max = 4096): Uint8Array | null {
  if (typeof text !== "string" || text.length === 0 || text.length > max || !/^[A-Za-z0-9_-]+={0,2}$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export function newChallenge(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The WebAuthn user handle for an email: stable, and not the email itself. */
export async function userHandle(email: string): Promise<string> {
  return base64url((await sha256(enc.encode(`outboard:${email.toLowerCase()}`))).slice(0, 16));
}

/** `navigator.credentials.create`'s options, binary fields as base64url. */
export function creationOptions(input: { challenge: string; rpId: string; siteName: string; userId: string; email: string; name: string; exclude: readonly Passkey[] }) {
  return {
    challenge: input.challenge,
    rp: { id: input.rpId, name: input.siteName },
    user: { id: input.userId, name: input.email, displayName: input.name },
    pubKeyCredParams: PASSKEY_ALGS.map((alg) => ({ type: "public-key", alg })),
    timeout: CHALLENGE_TTL_MS,
    attestation: "none",
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "preferred" },
    excludeCredentials: input.exclude.map((p) => ({ type: "public-key", id: p.id })),
  };
}

/** `navigator.credentials.get`'s options: any passkey for this host (discoverable). */
export function requestOptions(input: { challenge: string; rpId: string }) {
  return { challenge: input.challenge, rpId: input.rpId, timeout: CHALLENGE_TTL_MS, userVerification: "preferred", allowCredentials: [] };
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

/** What the browser says it did, checked: the ceremony, the challenge, one of our origins. */
function checkClientData(bytes: Uint8Array, type: "webauthn.create" | "webauthn.get", challenge: string, origins: readonly string[]): { origin: string } | string {
  let data: ClientData;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes)) as ClientData;
  } catch {
    return "The passkey's answer couldn't be read.";
  }
  if (data.type !== type) return "The passkey answered a different question.";
  if (typeof data.challenge !== "string" || !equal(enc.encode(data.challenge.replace(/=+$/, "")), enc.encode(challenge))) return "That passkey request expired. Try again.";
  if (!origins.includes(data.origin) || data.crossOrigin === true) return "That passkey is for another site.";
  return { origin: data.origin };
}

/** The authenticator's data, checked: signed for this origin's host, with the person present. */
async function checkAuthData(auth: Uint8Array, origin: string): Promise<{ flags: number } | string> {
  if (auth.length < 37) return "The passkey's answer is too short.";
  const rpIdHash = await sha256(enc.encode(new URL(origin).hostname));
  if (!equal(auth.slice(0, 32), rpIdHash)) return "That passkey is for another site.";
  const flags = auth[32]!;
  if (!(flags & 0x01)) return "The passkey didn't confirm you were there.";
  return { flags };
}

function importParams(alg: number): { key: AlgorithmIdentifier | EcKeyImportParams | RsaHashedImportParams; verify: AlgorithmIdentifier | EcdsaParams } | null {
  if (alg === -7) return { key: { name: "ECDSA", namedCurve: "P-256" }, verify: { name: "ECDSA", hash: "SHA-256" } };
  if (alg === -257) return { key: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verify: { name: "RSASSA-PKCS1-v1_5" } };
  if (alg === -8) return { key: { name: "Ed25519" }, verify: { name: "Ed25519" } };
  return null;
}

async function importKey(spki: Uint8Array, alg: number): Promise<CryptoKey | null> {
  const p = importParams(alg);
  if (!p) return null;
  try {
    return await crypto.subtle.importKey("spki", spki as Uint8Array<ArrayBuffer>, p.key, false, ["verify"]);
  } catch {
    return null;
  }
}

/** An ECDSA signature as WebAuthn sends it (ASN.1 DER) → Web Crypto's r‖s. */
export function derToRaw(der: Uint8Array, size = 32): Uint8Array | null {
  let i = 0;
  const len = (): number | null => {
    const first = der[i++];
    if (first === undefined) return null;
    if (first < 0x80) return first;
    if (first === 0x81) return der[i++] ?? null;
    return null;
  };
  if (der[i++] !== 0x30 || len() === null) return null;
  const out = new Uint8Array(size * 2);
  for (const at of [0, size]) {
    if (der[i++] !== 0x02) return null;
    const n = len();
    if (n === null || i + n > der.length) return null;
    let int = der.slice(i, i + n);
    i += n;
    while (int.length > size && int[0] === 0) int = int.slice(1);
    if (int.length > size) return null;
    out.set(int, at + size - int.length);
  }
  return i === der.length ? out : null;
}

export interface RegistrationInput {
  id: unknown;
  clientDataJSON: unknown;
  authenticatorData: unknown;
  publicKey: unknown;
  alg: unknown;
}

/** A new passkey's answer to `create`, checked: the passkey to save, or why not. */
export async function verifyRegistration(cred: RegistrationInput, challenge: string, origins: readonly string[]): Promise<{ id: string; key: string; alg: number } | string> {
  const id = fromB64(cred.id, 1400);
  const clientData = fromB64(cred.clientDataJSON);
  const auth = fromB64(cred.authenticatorData);
  const spki = fromB64(cred.publicKey);
  const alg = typeof cred.alg === "number" ? cred.alg : NaN;
  if (!id || !clientData || !auth || !spki) return "The passkey's answer is incomplete. This browser may be too old for passkeys.";
  const cd = checkClientData(clientData, "webauthn.create", challenge, origins);
  if (typeof cd === "string") return cd;
  const ad = await checkAuthData(auth, cd.origin);
  if (typeof ad === "string") return ad;
  // The credential the authenticator made is the one the browser named.
  if (ad.flags & 0x40 && auth.length >= 55) {
    const n = (auth[53]! << 8) | auth[54]!;
    if (!equal(auth.slice(55, 55 + n), id)) return "The passkey's answer doesn't add up.";
  }
  if (!(PASSKEY_ALGS as readonly number[]).includes(alg)) return "That passkey uses a kind of key Outboard doesn't take.";
  if (!(await importKey(spki, alg))) return "That passkey's key couldn't be read here.";
  return { id: base64url(id), key: base64url(spki), alg };
}

export interface AssertionInput {
  id: unknown;
  clientDataJSON: unknown;
  authenticatorData: unknown;
  signature: unknown;
}

/** The credential id an assertion names, or null. */
export function assertionId(cred: AssertionInput): string | null {
  const id = fromB64(cred.id, 1400);
  return id ? base64url(id) : null;
}

/** A passkey's answer to `get`, checked against the key saved for it. */
export async function verifyAssertion(cred: AssertionInput, passkey: Passkey, challenge: string, origins: readonly string[]): Promise<true | string> {
  const clientData = fromB64(cred.clientDataJSON);
  const auth = fromB64(cred.authenticatorData);
  let sig = fromB64(cred.signature);
  if (!clientData || !auth || !sig) return "The passkey's answer is incomplete.";
  const cd = checkClientData(clientData, "webauthn.get", challenge, origins);
  if (typeof cd === "string") return cd;
  const ad = await checkAuthData(auth, cd.origin);
  if (typeof ad === "string") return ad;
  const key = await importKey(fromB64(passkey.key)!, passkey.alg);
  const p = importParams(passkey.alg);
  if (!key || !p) return "That passkey's key couldn't be read here.";
  if (passkey.alg === -7) {
    const raw = derToRaw(sig);
    if (!raw) return "The passkey's signature couldn't be read.";
    sig = raw;
  }
  const signed = new Uint8Array(auth.length + 32);
  signed.set(auth);
  signed.set(await sha256(clientData), auth.length);
  const ok = await crypto.subtle.verify(p.verify, key, sig as Uint8Array<ArrayBuffer>, signed as Uint8Array<ArrayBuffer>);
  return ok ? true : "That passkey's signature doesn't hold.";
}

/** users.json's `passkeys` for one person, kept only where well formed. */
export function normalizePasskeys(raw: unknown): Passkey[] {
  if (!Array.isArray(raw)) return [];
  const out: Passkey[] = [];
  const seen = new Set<string>();
  for (const p of raw) {
    if (typeof p !== "object" || p === null) continue;
    const { id, key, alg, name, added } = p as Record<string, unknown>;
    if (typeof id !== "string" || !fromB64(id, 1400) || seen.has(id)) continue;
    if (typeof key !== "string" || !fromB64(key)) continue;
    if (typeof alg !== "number" || !(PASSKEY_ALGS as readonly number[]).includes(alg)) continue;
    seen.add(id);
    out.push({ id, key, alg, name: typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : "Passkey", added: typeof added === "string" && !Number.isNaN(Date.parse(added)) ? added : new Date(0).toISOString() });
  }
  return out.slice(0, MAX_PASSKEYS);
}
