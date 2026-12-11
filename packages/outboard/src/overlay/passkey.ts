// Saving a passkey from Settings › Profile: the browser makes it,
// Outboard checks its answer and keeps the public key in users.json. The
// sign-in page has the same ceremony inline (server/signin.ts).

import { getApi } from "./actions.js";

const b64 = (buf: ArrayBuffer): string => {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (t: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const canSavePasskey = (): boolean => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials?.create;

/** The device a passkey is saved on, as its name. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Linux/.test(ua)) return "Linux";
  return "Passkey";
}

/** Whether the person dismissed the browser's sheet: not an error to show. */
export const cancelled = (e: unknown): boolean => e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError");

/** Make a passkey here and save it; resolves to the saved list. */
export async function savePasskeyHere(): Promise<{ id: string; name: string; added: string }[]> {
  const api = getApi();
  const { publicKey: o } = await api.passkeyOptions();
  const cred = (await navigator.credentials.create({
    publicKey: {
      ...o,
      challenge: unb64(o.challenge),
      user: { ...o.user, id: unb64(o.user.id) },
      excludeCredentials: o.excludeCredentials.map((x) => ({ type: "public-key" as const, id: unb64(x.id) })),
    } as unknown as PublicKeyCredentialCreationOptions,
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("The passkey wasn’t saved.");
  const r = cred.response as AuthenticatorAttestationResponse;
  const key = r.getPublicKey?.();
  if (!key || !r.getAuthenticatorData) throw new Error("This browser can’t save passkeys. Update it, or use another.");
  const { passkeys } = await api.savePasskey({
    name: deviceName(),
    credential: { id: b64(cred.rawId), clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.getAuthenticatorData()), publicKey: b64(key), alg: r.getPublicKeyAlgorithm() },
  });
  return passkeys;
}
