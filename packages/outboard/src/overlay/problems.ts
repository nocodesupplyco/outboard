// Page problems, the overlay's side: when someone comments, read what
// the loader kept of this page load — uncaught errors, files that failed to
// load, console.error calls — with the requests the browser's resource timing
// saw fail and the images that never drew, and send them, cleaned of secrets,
// in the new thread's `meta.problems`. Only the agent reads them. Nothing
// runs until a comment asks, and then only once.

import { cleanProblems, MAX_PROBLEMS, type PageProblem } from "../server/problems.js";

type Win = Window & { __outboardProblems?: unknown[] };

const RAW = 2000;
const STACK_LINES = 6;

function short(s: string, max = RAW): string {
  return s.length > max ? s.slice(0, max) : s;
}

/** Whether a URL is Outboard's own (its API, its scripts): not the page's problem. */
function ours(url: string, origin: string, base: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url, origin);
    const b = new URL(base, origin);
    const root = b.pathname.replace(/\/$/, "");
    return u.origin === b.origin && (u.pathname === root || u.pathname.startsWith(`${root}/`));
  } catch {
    return false;
  }
}

function stackOf(err: unknown): string | undefined {
  const s = (err as { stack?: unknown } | null)?.stack;
  return typeof s === "string" && s.trim() ? s.split("\n").slice(0, STACK_LINES).join("\n") : undefined;
}

/** One console argument as text: a node by its tag, an error by its message, anything else shallowly. */
function argText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === null || v === undefined || typeof v !== "object") return String(v);
  if (typeof (v as Node).nodeType === "number") return `<${((v as Element).tagName || (v as Node).nodeName).toLowerCase()}>`;
  if (typeof (v as Error).message === "string" && typeof (v as Error).name === "string") return `${(v as Error).name}: ${(v as Error).message}`;
  try {
    return short(JSON.stringify(v) ?? String(v), 300);
  } catch {
    return Object.prototype.toString.call(v);
  }
}

/** console.error's arguments as the console prints them: `%s`, `%d`, `%o` filled in. */
export function consoleLine(args: unknown[]): string {
  const rest = [...args];
  let head = rest.length && typeof rest[0] === "string" ? (rest.shift() as string) : "";
  head = head.replace(/%[sdifoOc]/g, (m) => {
    if (!rest.length) return m;
    const v = rest.shift();
    return m === "%c" ? "" : argText(v);
  });
  return short([head, ...rest.map(argText)].filter((s) => s !== "").join(" "));
}

/** One thing the loader kept, as a problem, or null for Outboard's own. */
function fromRaw(e: unknown, origin: string, base: string): PageProblem | null {
  if (Array.isArray(e)) {
    const text = consoleLine(e);
    if (!text || text.startsWith("[outboard]")) return null;
    const err = e.find((a) => a && typeof a === "object" && typeof (a as Error).stack === "string");
    const stack = stackOf(err);
    return { kind: "console", text, ...(stack ? { stack } : {}) };
  }
  if (!e || typeof e !== "object") return null;
  const ev = e as Partial<ErrorEvent & PromiseRejectionEvent> & { target?: EventTarget | null };
  if ("reason" in ev) {
    const r = ev.reason as unknown;
    const stack = stackOf(r);
    if (stack && ours(stack.match(/https?:\/\/[^\s)]+/)?.[0] ?? "", origin, base)) return null;
    return { kind: "error", text: short(`Unhandled rejection: ${argText(r)}`), ...(stack ? { stack } : {}) };
  }
  if (typeof ev.message === "string" && "filename" in ev) {
    if (ours(ev.filename ?? "", origin, base)) return null;
    const stack = stackOf(ev.error) ?? (ev.filename ? `${ev.filename}:${ev.lineno ?? 0}:${ev.colno ?? 0}` : undefined);
    return { kind: "error", text: short(ev.message || argText(ev.error)), ...(stack ? { stack } : {}) };
  }
  // A file that failed to load: the error event fired on its element.
  const el = ev.target as (Element & { currentSrc?: string; src?: string; href?: string }) | null | undefined;
  if (!el || typeof el.tagName !== "string") return null;
  const tag = el.tagName.toLowerCase();
  const url = el.currentSrc || el.src || el.href || "";
  if (!url || ours(url, origin, base)) return null;
  if (tag === "img") return { kind: "image", text: url };
  return { kind: "request", text: url, status: 0, type: tag === "source" ? "media" : tag };
}

/** Requests the browser saw answer 400 or worse, where it says (`responseStatus`). */
function failedRequests(win: Win, origin: string, base: string): PageProblem[] {
  const out: PageProblem[] = [];
  try {
    const perf = win.performance;
    const entries = [...perf.getEntriesByType("navigation"), ...perf.getEntriesByType("resource")] as (PerformanceResourceTiming & { responseStatus?: number })[];
    for (const t of entries) {
      const status = t.responseStatus;
      if (typeof status !== "number" || status < 400 || ours(t.name, origin, base)) continue;
      out.push({ kind: "request", text: t.name, status, type: t.entryType === "navigation" ? "document" : t.initiatorType || "other" });
    }
  } catch {
    /* no resource timing: the loader's events stand */
  }
  return out;
}

/** Images that finished and drew nothing. An SVG can have no natural size, so it's left to its error event. */
function brokenImages(doc: Document, origin: string, base: string): PageProblem[] {
  const out: PageProblem[] = [];
  for (const img of Array.from(doc.images)) {
    const url = img.currentSrc || img.src;
    if (!url || !img.complete || img.naturalWidth > 0 || /\.svg(?:[?#]|$)/i.test(url) || ours(url, origin, base)) continue;
    out.push({ kind: "image", text: url });
  }
  return out;
}

/** What went wrong on this page load, cleaned, or undefined when nothing did. */
export function pageProblems(win: Window, base: string): PageProblem[] | undefined {
  const w = win as Win;
  let origin = "http://localhost";
  try {
    origin = w.location.origin;
  } catch {
    return undefined;
  }
  const all: PageProblem[] = [];
  for (const e of w.__outboardProblems ?? []) {
    try {
      const p = fromRaw(e, origin, base);
      if (p) all.push(p);
    } catch {
      /* a strange value: skipped */
    }
  }
  all.push(...failedRequests(w, origin, base));
  try {
    all.push(...brokenImages(w.document, origin, base));
  } catch {
    /* a frame we can't read */
  }
  // The same message twice is one, counted. A file is one problem however
  // many saw it fail (its element, resource timing): an image if either says
  // so, with the status if one knows it.
  const byKey = new Map<string, PageProblem>();
  for (const p of all) {
    const file = p.kind === "request" || p.kind === "image";
    const key = file ? `file ${p.text}` : `${p.kind} ${p.text}`;
    const had = byKey.get(key);
    if (!had) {
      if (byKey.size < MAX_PROBLEMS) byKey.set(key, { ...p });
    } else if (!file) had.count = (had.count ?? 1) + 1;
    else {
      if (p.kind === "image") {
        had.kind = "image";
        delete had.type;
      }
      if ((p.status ?? 0) > (had.status ?? 0)) had.status = p.status;
    }
  }
  for (const p of byKey.values()) if (p.kind === "image" && !p.status) delete p.status;
  return cleanProblems([...byKey.values()]);
}
