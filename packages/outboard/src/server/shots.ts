// The canvas's pictures of pages, shared: a desktop takes each page's
// picture as it draws the canvas and leaves it here, and a browser that
// takes none (a phone) or hasn't yet shows it. Never committed: a host's
// own cache holds them (a Worker's, `cloudflareOptions()`), else this
// process's memory. Kept by release and page, so a release's pictures are
// simply never asked for again once it is published, and the cache lets
// them go. A miss only means a page shows as its name on its colour.

// No imports: the overlay reads this file's types.

/** A host's cache, as `ObjectKeep` is (server/github.ts). */
export interface ShotKeep {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface SharedShot {
  /** A data URL, WebP or PNG. */
  url: string;
  /** The page's full length at a desktop's width. */
  height: number;
  tone?: { bg: string; fg: string };
  at: number;
}

/** A picture is a third of a desktop wide: generous for a long page. */
export const MAX_SHOT_BYTES = 1024 * 1024;
const MAX_PATH = 512;

const COLOUR = /^[#a-zA-Z0-9(),.%\s/-]{1,64}$/;

/** What a browser sent, as a picture worth keeping; `null` when it isn't one. */
export function cleanShot(body: Record<string, unknown>, now: number): SharedShot | null {
  const { url, height, tone } = body;
  if (typeof url !== "string" || typeof height !== "number" || !Number.isFinite(height) || height < 1 || height > 200_000) return null;
  const m = /^data:image\/(webp|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!m || m[2]!.length > Math.ceil(MAX_SHOT_BYTES / 3) * 4) return null;
  let head: Uint8Array;
  try {
    head = Uint8Array.from(atob(m[2]!.slice(0, 16)), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  // Its bytes say the same as its label.
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
  const type = head[0] === 0x89 && ascii(1, 4) === "PNG" ? "png" : ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" ? "webp" : null;
  if (type !== m[1]) return null;
  const t = tone as { bg?: unknown; fg?: unknown } | undefined;
  const kept = t && typeof t.bg === "string" && typeof t.fg === "string" && COLOUR.test(t.bg) && COLOUR.test(t.fg) ? { bg: t.bg, fg: t.fg } : undefined;
  return { url, height: Math.round(height), ...(kept ? { tone: kept } : {}), at: now };
}

/** A page's path as the canvas names it: no query, no hash, no trailing slash. */
export function shotPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || raw.length > MAX_PATH) return null;
  const path = raw.split(/[?#]/)[0]!;
  return path.length > 1 ? path.replace(/\/+$/, "") || "/" : path;
}

export async function shotKey(scope: string, path: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${scope}\0${path}`)));
  return `shot-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function readShot(text: string | null): SharedShot | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as SharedShot;
    return typeof v.url === "string" && typeof v.height === "number" && typeof v.at === "number" ? v : null;
  } catch {
    return null;
  }
}

/** Where nothing else is given: this process, the newest few. */
export function memoryShots(keep = 60): ShotKeep {
  const held = new Map<string, string>();
  return {
    get: async (key) => held.get(key) ?? null,
    put: async (key, value) => {
      held.delete(key);
      held.set(key, value);
      if (held.size > keep) held.delete(held.keys().next().value!);
    },
  };
}
