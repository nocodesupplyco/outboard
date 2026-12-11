// @nocodesupplyco/outboard/node — Outboard standalone on node:http. It answers Outboard's
// routes and either serves a folder of static files or proxies another
// server, adding the loader's script tag to every HTML page that lacks it.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { createOutboard, type Outboard, type OutboardOptions } from "../server/index.js";
import { MAX_REQUEST_BYTES, readCapped } from "../server/body.js";
import { annotateSource } from "../server/markup.js";
import { gitToplevel } from "../server/store.js";
import { siteModsBuilder } from "../server/site-mods.js";

export interface ServeOptions extends OutboardOptions {
  /** Default 4400; 0 picks a free port. */
  port?: number;
  /** Default 127.0.0.1 — pass 0.0.0.0 to reach it from a phone on the network. */
  host?: string;
  /** A folder of static files to serve. */
  dir?: string;
  /** Or a server to proxy (e.g. http://localhost:3000). */
  proxy?: string;
}

export interface Served {
  server: Server;
  outboard: Outboard;
  /** The address it listens on, e.g. http://127.0.0.1:4400. */
  url: string;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

/** Add `<script src="<base>/loader.js" defer>` before `</body>` unless the page already loads it. */
export function injectLoader(html: string, basePath = "/outboard"): string {
  const src = `${basePath}/loader.js`;
  if (html.includes(src)) return html;
  const tag = `<script src="${src}" defer></script>`;
  const at = html.toLowerCase().lastIndexOf("</body>");
  return at === -1 ? `${html}\n${tag}\n` : `${html.slice(0, at)}${tag}\n${html.slice(at)}`;
}

async function toRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? "localhost";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!;
    if (name.startsWith(":")) continue;
    headers.append(name, req.rawHeaders[i + 1]!);
  }
  const method = (req.method ?? "GET").toUpperCase();
  const body = method !== "GET" && method !== "HEAD" ? await readCapped(req, MAX_REQUEST_BYTES, req.headers["content-length"]) : undefined;
  return new Request(url, { method, headers, ...(body ? { body: body as BodyInit } : {}) });
}

async function send(res: ServerResponse, response: Response, method: string): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name === "set-cookie") return;
    headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) headers["set-cookie"] = cookies;
  res.writeHead(response.status, headers);
  if (method === "HEAD" || response.body === null) {
    res.end();
    return;
  }
  // Sent as it comes: a publish reports each step while it works.
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(value);
  }
  res.end();
}

/** A signed-in browser: its pages get source annotation. */
const signedIn = (request: Request) => /(?:^|;\s*)outboard_on=1(?:;|$)/.test(request.headers.get("cookie") ?? "");

async function serveStatic(root: string, request: Request, basePath: string, sourceOf: ((file: string) => string | null) | null, hidden: string | null): Promise<Response> {
  const url = new URL(request.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (pathname.includes("\0")) return new Response("Bad request", { status: 400 });
  // A backslash separates folders on Windows, where it would hide a dotfile from the check below; no page's path has one.
  if (pathname.includes("\\")) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  const segments = pathname.split("/").filter(Boolean);
  // Never serve dotfiles, node_modules, or anything outside the folder.
  if (segments.some((s) => s.startsWith(".") || s === "node_modules")) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  const target = normalize(join(root, ...segments));
  if (target !== root && !target.startsWith(root + sep)) return new Response("Not found", { status: 404 });
  // Outboard's own files (threads, users.json) are never the site's, whatever the base path.
  if (hidden && (target === hidden || target.startsWith(hidden + sep))) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  const candidates = pathname.endsWith("/") ? [join(target, "index.html")] : [target, join(target, "index.html"), extname(target) === "" ? `${target}.html` : null].filter((p): p is string => p !== null);
  for (const file of candidates) {
    try {
      const s = await stat(file);
      if (!s.isFile()) continue;
      const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
      let body: Uint8Array = new Uint8Array(await readFile(file));
      if (type.startsWith("text/html")) {
        // A signed-in browser gets every element's file and line, so a pin,
        // an agent and Edit mode know where its words live.
        const rel = sourceOf && signedIn(request) ? sourceOf(file) : null;
        const html = new TextDecoder().decode(body);
        body = new TextEncoder().encode(injectLoader(rel ? annotateSource(html, rel) : html, basePath));
        if (rel) return new Response(body as BodyInit, { status: 200, headers: { "Content-Type": type, "Cache-Control": "no-store", Vary: "Cookie" } });
      }
      return new Response(body as BodyInit, { status: 200, headers: { "Content-Type": type, "Cache-Control": "no-cache" } });
    } catch {
      /* next candidate */
    }
  }
  try {
    const page = await readFile(join(root, "404.html"), "utf8");
    return new Response(injectLoader(page, basePath), { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch {
    return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}

const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "host", "content-length", "accept-encoding"]);

async function proxyTo(target: string, request: Request, basePath: string): Promise<Response> {
  const incoming = new URL(request.url);
  const upstream = new URL(incoming.pathname + incoming.search, target);
  const headers = new Headers();
  request.headers.forEach((value, name) => {
    if (!HOP.has(name)) headers.set(name, value);
  });
  headers.set("accept-encoding", "identity");
  headers.set("x-forwarded-host", incoming.host);
  headers.set("x-forwarded-proto", incoming.protocol.replace(":", ""));
  const method = request.method.toUpperCase();
  let res: Response;
  try {
    res = await fetch(upstream, { method, headers, redirect: "manual", ...(method !== "GET" && method !== "HEAD" ? { body: await request.arrayBuffer() } : {}) });
  } catch (error) {
    return new Response(`Outboard could not reach ${target}: ${error instanceof Error ? error.message : String(error)}`, { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const out = new Headers();
  res.headers.forEach((value, name) => {
    if (name === "content-encoding" || name === "content-length" || name === "transfer-encoding" || name === "connection" || name === "set-cookie") return;
    out.set(name, value);
  });
  for (const c of res.headers.getSetCookie()) out.append("set-cookie", c);
  const location = out.get("location");
  if (location?.startsWith(new URL(target).origin)) out.set("location", location.slice(new URL(target).origin.length) || "/");
  if ((res.headers.get("content-type") ?? "").includes("text/html") && method !== "HEAD") {
    return new Response(injectLoader(await res.text(), basePath), { status: res.status, headers: out });
  }
  return new Response(res.body, { status: res.status, headers: out });
}

export async function serve(options: ServeOptions = {}): Promise<Served> {
  const { port = 4400, host = "127.0.0.1", dir, proxy, ...outboardOptions } = options;
  if (dir && proxy) throw new Error("Pass either `dir` or `proxy`, not both.");
  const root = dir ? resolve(dir) : null;
  // A folder inside the repository: its pages are files Outboard can name, and edit.
  const repoRoot = root ? (outboardOptions.repoRoot ? resolve(outboardOptions.repoRoot) : await gitToplevel(root)) : null;
  const inRepo = (abs: string): string | null => {
    if (!repoRoot) return null;
    const rel = relative(repoRoot, abs).split(sep).join("/");
    return rel.startsWith("..") || isAbsolute(rel) ? null : rel;
  };
  const pagesDir = outboardOptions.pagesDir ?? (root ? (inRepo(root) ?? undefined) : undefined);
  // Captures of a path go to this server, which is the site; filled in once it listens.
  const local: { url?: string } = {};
  // Listening on loopback, only this machine reaches it: a developer's.
  const dev = outboardOptions.dev ?? ["127.0.0.1", "::1", "localhost"].includes(host);
  // The site's own code for the overlay: outboard/mods/ beside the files, rebuilt after a change.
  const uiRepo = repoRoot ?? (await gitToplevel(process.cwd()));
  const envRoot = process.env.OUTBOARD_ROOT;
  const modsDir = outboardOptions.root && isAbsolute(outboardOptions.root) ? join(outboardOptions.root, "mods") : uiRepo ? join(resolve(uiRepo, outboardOptions.root ?? envRoot ?? "outboard"), "mods") : null;
  const siteMods = outboardOptions.siteMods ?? (modsDir ? siteModsBuilder(modsDir) : undefined);
  const outboard = createOutboard({ ...outboardOptions, dev, ...(pagesDir !== undefined ? { pagesDir } : {}), ...(siteMods ? { siteMods } : {}), get localUrl() {
    return outboardOptions.localUrl ?? local.url;
  } });
  // Where Outboard keeps its files, never served as the site's.
  let hidden: Promise<string | null> | null = null;
  const outboardDir = () => (hidden ??= repoRoot ? outboard.service().then((svc) => resolve(repoRoot, svc.root), () => ((hidden = null), resolve(repoRoot, "outboard"))) : Promise.resolve(null));
  const server = createServer((req, res) => {
    void (async () => {
      try {
        const request = await toRequest(req);
        const clientAddress = req.socket.remoteAddress;
        let response = await outboard.handle(request, clientAddress ? { clientAddress } : {});
        // A release's preview is locked to the team.
        if (response === null) response = await outboard.gate(request);
        if (response === null) {
          if (root) response = await serveStatic(root, request, outboard.basePath, repoRoot ? inRepo : null, await outboardDir());
          else if (proxy) response = await proxyTo(proxy, request, outboard.basePath);
          else response = new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
        await send(res, response, request.method);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 500;
        if (status === 500) console.error("[outboard]", error);
        if (!res.headersSent) res.writeHead(status, { "Content-Type": status === 413 ? "application/json; charset=utf-8" : "text/plain; charset=utf-8" });
        res.end(status === 413 ? JSON.stringify({ error: "That is too large to send." }) : "Server error");
      }
    })();
  });
  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolvePromise());
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  // Scheduled tasks: this server is their clock, once a minute.
  const clock = setInterval(() => void outboard.tick().catch((error: unknown) => console.error("[outboard] scheduled tasks:", error)), 60_000);
  clock.unref();
  const shownHost = host === "0.0.0.0" || host === "::" ? "localhost" : host.includes(":") ? `[${host}]` : host;
  local.url = `http://${shownHost}:${actualPort}`;
  return {
    server,
    outboard,
    url: `http://${shownHost}:${actualPort}`,
    close: () =>
      new Promise<void>((r) => {
        clearInterval(clock);
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}

export { createOutboard };
export type { OutboardOptions };
