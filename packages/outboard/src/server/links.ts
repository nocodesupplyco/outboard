// Links an agent can read: a web page as its words, a Google Doc,
// Sheet or Slides share link through Google's own export address (the doc
// as Markdown, the sheet as CSV, the slides as text — no Google sign-in, so
// only a file shared as "Anyone with the link"), a Drive file, and a PDF, a
// picture, text or an Office file behind any address. Nothing is added: one
// fetch, read with a byte cap and a timeout, and the HTML or XML read by hand.

import { officeText, unescapeXml } from "./office.js";

export const MAX_LINK_BYTES = 10 * 1024 * 1024;
export const MAX_LINK_TEXT = 60_000;
const TIMEOUT_MS = 12_000;
const MAX_HOPS = 5;

export type LinkRead =
  | { ok: true; url: string; title?: string; kind: "text"; text: string }
  | { ok: true; url: string; title?: string; kind: "pdf"; bytes: Uint8Array }
  | { ok: true; url: string; title?: string; kind: "image"; type: string; bytes: Uint8Array }
  | { ok: false; url: string; error: string };

/** The addresses written in some words, in order, each once (trailing punctuation dropped). */
export function findLinks(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>()"'`]+(?:\([^\s<>()"'`]*\)[^\s<>()"'`]*)*/gi)) {
    let url = m[0];
    // Close-brackets end the link only when it didn't open them: `(see https://x.com/a)` vs `/wiki/A_(b)`.
    for (let prev = ""; prev !== url; ) {
      prev = url;
      url = url.replace(/[.,;:!?\]}*_'"]+$/, "");
      if (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) url = url.slice(0, -1);
    }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

/** A Google Docs, Sheets, Slides or Drive link, as the address that exports it; null for any other link. */
export function googleExport(raw: string): { url: string; what: "doc" | "sheet" | "slides" | "file" } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const id = /\/d\/(?:e\/)?([A-Za-z0-9_-]{10,})/.exec(u.pathname)?.[1] ?? u.searchParams.get("id");
  if (!id) return null;
  if (u.hostname === "docs.google.com") {
    if (u.pathname.startsWith("/document/")) return { url: `https://docs.google.com/document/d/${id}/export?format=md`, what: "doc" };
    if (u.pathname.startsWith("/spreadsheets/")) {
      const gid = /(?:^|[#&?])gid=(\d+)/.exec(`${u.search}${u.hash}`)?.[1];
      return { url: `https://docs.google.com/spreadsheets/d/${id}/export?format=csv${gid ? `&gid=${gid}` : ""}`, what: "sheet" };
    }
    if (u.pathname.startsWith("/presentation/")) return { url: `https://docs.google.com/presentation/d/${id}/export/txt`, what: "slides" };
  }
  if (u.hostname === "drive.google.com" && (u.pathname.startsWith("/file/") || u.pathname === "/open" || u.pathname === "/uc")) {
    return { url: `https://drive.google.com/uc?export=download&id=${id}`, what: "file" };
  }
  return null;
}

/** Whether an address may be fetched: http(s) on its usual port, a named
 *  host, nothing on this machine or its network. (A Worker also fetches only
 *  public addresses, `global_fetch_strictly_public`.) */
export function fetchable(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[")) return false;
  if (/^[\d.]+$/.test(host) || /^0x/i.test(host)) return false;
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$/.test(host)) return false;
  return true;
}

async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const length = Number(res.headers.get("content-length") ?? "0");
  if (length > max) return null;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** A page's title and readable words: scripts, styles and markup gone, blocks a line each. */
export function htmlText(html: string): { title?: string; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const main = /<(main|article)\b[\s\S]*?<\/\1>/i.exec(html)?.[0] ?? /<body\b[\s\S]*<\/body>/i.exec(html)?.[0] ?? html;
  const text = main
    .replace(/<(script|style|noscript|template|svg|head|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => `\n\n${"#".repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<a\b[^>]*\bhref="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) => `${inner} (${href})`)
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|header|footer|main|aside|nav|ul|ol|table|tr|blockquote|pre|figure|figcaption|dl|dt|dd|form)\b[^>]*>/gi, "\n")
    .replace(/<\/?(td|th)\b[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, "");
  const clean = unescapeXml(text)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { ...(title ? { title: unescapeXml(title).replace(/\s+/g, " ").trim() } : {}), text: clean };
}

const cap = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text);

const SIGN_IN = /^https:\/\/(accounts\.google\.com|login\.microsoftonline\.com|www\.dropbox\.com\/login|.*\/(login|signin|sign-in)\b)/i;

/** Read one link for a model: its words, or a PDF or a picture as bytes; why not, when it can't. */
export async function readLink(raw: string, fetcher: typeof fetch = fetch): Promise<LinkRead> {
  const google = googleExport(raw);
  const read = await fetchRead(raw, google?.url ?? raw, google, fetcher);
  // A Doc exports as Markdown; where that's refused, as plain text.
  if (google?.what === "doc" && !read.ok && read.error.startsWith("That link answered")) return fetchRead(raw, google.url.replace("format=md", "format=txt"), google, fetcher);
  return read;
}

async function fetchRead(raw: string, start: string, google: ReturnType<typeof googleExport>, fetcher: typeof fetch): Promise<LinkRead> {
  let url = start;
  if (!fetchable(url)) return { ok: false, url: raw, error: "That address can't be read: only public http(s) links are." };
  const private_ = google
    ? `This ${google.what === "sheet" ? "Google Sheet" : google.what === "slides" ? "Google Slides deck" : google.what === "doc" ? "Google Doc" : "Drive file"} isn't shared publicly. Ask them to set its sharing to "Anyone with the link can view", or to attach it as a file (File › Download).`
    : "That page asks to sign in, so it can't be read. Ask for a public link, or for the file attached.";
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let res: Response | null = null;
  try {
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      res = await fetcher(url, { redirect: "manual", signal, headers: { accept: "text/html,text/plain,text/markdown,text/csv,application/pdf,image/*,*/*;q=0.5", "user-agent": "Outboard/1 (+link reader)" } });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!next) break;
      url = new URL(next, url).href;
      if (SIGN_IN.test(url)) return { ok: false, url: raw, error: private_ };
      if (!fetchable(url)) return { ok: false, url: raw, error: "That link redirects somewhere that can't be read." };
      res = null;
    }
  } catch (e) {
    return { ok: false, url: raw, error: e instanceof Error && e.name === "TimeoutError" ? "That link took too long to answer." : "That link couldn't be reached." };
  }
  if (!res) return { ok: false, url: raw, error: "That link redirects too many times." };
  if (res.status === 401 || res.status === 403 || (google && res.status === 404)) return { ok: false, url: raw, error: private_ };
  if (!res.ok) return { ok: false, url: raw, error: `That link answered ${res.status}.` };
  const bytes = await readCapped(res, MAX_LINK_BYTES).catch(() => null);
  if (!bytes) return { ok: false, url: raw, error: `That file is larger than ${MAX_LINK_BYTES / 1024 / 1024} MB.` };
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const disposition = res.headers.get("content-disposition") ?? "";
  const filename = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1];
  const title = filename ? decodeURIComponent(filename) : undefined;
  const ext = /\.([a-z0-9]+)$/i.exec(filename ?? new URL(url).pathname)?.[1]?.toLowerCase() ?? "";
  const meta = { ok: true as const, url: raw, ...(title ? { title } : {}) };
  if (type === "application/pdf" || (ext === "pdf" && bytes[0] === 0x25)) return { ...meta, kind: "pdf", bytes };
  if (/^image\/(png|jpeg|gif|webp)$/.test(type)) return { ...meta, kind: "image", type, bytes };
  if (["docx", "xlsx", "pptx"].includes(ext) || type.includes("officedocument")) {
    const office = await officeText(bytes, ext || (type.includes("spreadsheet") ? "xlsx" : type.includes("presentation") ? "pptx" : "docx"), MAX_LINK_TEXT);
    return office === null ? { ok: false, url: raw, error: "That Office file couldn't be read." } : { ...meta, kind: "text", text: office };
  }
  const body = new TextDecoder().decode(bytes);
  if (type === "text/html" || type === "application/xhtml+xml" || (!type && /^\s*<(!doctype|html)/i.test(body))) {
    // Google answers a private file with its sign-in page, not a status.
    if (google) return { ok: false, url: raw, error: private_ };
    const page = htmlText(body);
    return { ...meta, ...(page.title && !title ? { title: page.title } : {}), kind: "text", text: cap(page.text, MAX_LINK_TEXT) };
  }
  if (type.startsWith("text/") || /json|xml|csv|markdown|javascript/.test(type)) return { ...meta, kind: "text", text: cap(body, MAX_LINK_TEXT) };
  return { ok: false, url: raw, error: `That link is a ${type || "file"} the agent can't read.` };
}
