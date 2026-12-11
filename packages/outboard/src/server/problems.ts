// Page problems: what went wrong on the page a comment was made on —
// its uncaught errors, console.error calls, failed requests and broken
// images — saved in the thread's `meta.problems` for the agent that works
// it. Nothing in the UI shows them. Both sides clean them: the overlay
// before it sends, the server again before it saves, so a secret in a URL
// or a message never reaches the repository.

export type PageProblemKind = "error" | "console" | "request" | "image";

export interface PageProblem {
  kind: PageProblemKind;
  /** The message, or for a request or an image, its URL. */
  text: string;
  /** Where an error was thrown: the first lines of its stack, or `file:line:column`. */
  stack?: string;
  /** A request's HTTP status; 0 when it never loaded. */
  status?: number;
  /** What made a request (`script`, `img`, `fetch`, `link`…). */
  type?: string;
  /** How many times the same problem happened, when more than once. */
  count?: number;
}

export const MAX_PROBLEMS = 20;
const MAX_TEXT = 500;
const MAX_STACK = 800;
const KINDS = new Set<PageProblemKind>(["error", "console", "request", "image"]);

/** Names of query parameters and fields whose values are secrets. */
const SECRET_NAME = /(?:^|[_-])(?:token|access[_-]?token|id[_-]?token|refresh[_-]?token|auth|authorization|key|api[_-]?key|apikey|secret|client[_-]?secret|password|passwd|pwd|sig|signature|session|sessionid|sid|code|jwt|credential|credentials|otp|nonce|ticket|x-amz-[a-z-]+)$/i;
const REDACTED = "[redacted]";

/** A URL with its secrets taken out: no user or password, no fragment, and
 *  the value of any query parameter that names a secret or looks like one. */
export function redactUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return redactText(raw);
  }
  if (u.protocol === "data:" || u.protocol === "blob:") return `${u.protocol}…`;
  u.username = "";
  u.password = "";
  u.hash = "";
  // In place, in order: a secret's value goes, its name stays.
  const secret = new Set([...u.searchParams].filter(([k, v]) => SECRET_NAME.test(k) || looksSecret(v)).map(([k]) => k));
  if (secret.size) u.search = new URLSearchParams([...u.searchParams].map(([k, v]) => [k, secret.has(k) ? REDACTED : v])).toString();
  // Keep the brackets readable: `[redacted]`, not `%5Bredacted%5D`.
  return u.toString().replaceAll("%5Bredacted%5D", REDACTED);
}

/** A value that is a key, not a word: long runs of letters, digits and token punctuation with no spaces. */
function looksSecret(v: string): boolean {
  if (v.length < 24 || /\s/.test(v)) return false;
  if (!/^[A-Za-z0-9_\-.~+/=%]+$/.test(v)) return false;
  // A path or a slug is words joined by punctuation; a key mixes digits and letters throughout.
  return /[0-9]/.test(v) && /[A-Za-z]/.test(v);
}

/** Free text with secrets taken out: tokens, keys, `name=value` and
 *  `"name": "value"` pairs that name a secret, and email addresses. */
export function redactText(raw: string): string {
  return (
    raw
      // A URL anywhere in the text, cleaned as one.
      .replace(/\bhttps?:\/\/[^\s"'<>`)]+/g, (m) => redactUrl(m))
      // JSON Web Tokens.
      .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g, REDACTED)
      // An Authorization header's value.
      .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9_\-.~+/=]{8,}/gi, `$1 ${REDACTED}`)
      // Keys with a vendor's prefix (sk-…, ghp_…, xoxb-…, AKIA…).
      .replace(/\b(?:sk|pk|rk)[-_](?:live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{16,}/g, REDACTED)
      .replace(/\b(?:gh[pousr]|github_pat|xox[abpors]|glpat)[-_][A-Za-z0-9_-]{16,}/g, REDACTED)
      .replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
      // name=value and name: value, and "name": "value" (a short `code` is an error's, not OAuth's).
      .replace(/(["']?)([A-Za-z][\w-]*)\1(\s*[:=]\s*)(["']?)([^\s"'&,;}]+)\4/g, (m, q: string, name: string, sep: string, vq: string, value: string) =>
        SECRET_NAME.test(name) && value !== REDACTED && (!/^code$/i.test(name) || value.length >= 16) ? `${q}${name}${q}${sep}${vq}${REDACTED}${vq}` : m,
      )
      // Email addresses: a person's, not a fault.
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "[email]")
      // What's left that still looks like a key: a long run mixing letters and digits.
      .replace(/[A-Za-z0-9_\-+/=]{40,}/g, (m) => (looksSecret(m) ? REDACTED : m))
  );
}

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** `meta.problems` as the server saves it: known kinds, short strings, at most
 *  {@link MAX_PROBLEMS}, every string cleaned of secrets again. */
export function cleanProblems(raw: unknown): PageProblem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PageProblem[] = [];
  for (const item of raw) {
    if (out.length >= MAX_PROBLEMS) break;
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.kind !== "string" || !KINDS.has(r.kind as PageProblemKind)) continue;
    if (typeof r.text !== "string" || !r.text.trim()) continue;
    const kind = r.kind as PageProblemKind;
    const p: PageProblem = { kind, text: cut(kind === "request" || kind === "image" ? redactUrl(r.text.trim()) : redactText(r.text.trim()), MAX_TEXT) };
    if (typeof r.stack === "string" && r.stack.trim()) p.stack = cut(redactText(r.stack.trim()), MAX_STACK);
    if (typeof r.status === "number" && Number.isInteger(r.status) && r.status >= 0 && r.status < 1000) p.status = r.status;
    if (typeof r.type === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(r.type)) p.type = r.type;
    if (typeof r.count === "number" && Number.isInteger(r.count) && r.count > 1) p.count = Math.min(r.count, 9999);
    out.push(p);
  }
  return out.length ? out : undefined;
}
