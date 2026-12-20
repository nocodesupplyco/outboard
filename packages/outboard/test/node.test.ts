// The node adapter on a random port: static files with the loader injected,
// a proxy, Outboard's routes over real HTTP, and the official MCP SDK client
// as the conformance check for the hand-rolled endpoint.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { injectLoader, serve, type Served } from "../src/node/index.js";
import { findChromium } from "../src/server/capture.js";
import { PNG_1PX, seededStore } from "./helpers.js";

let site: string;
let served: Served;

beforeAll(async () => {
  site = mkdtempSync(join(tmpdir(), "outboard-site-"));
  writeFileSync(join(site, "index.html"), "<!doctype html><html><head><title>Home</title></head><body><h1 class=\"hero\">Fresh bread daily</h1></body></html>");
  writeFileSync(join(site, "about.html"), "<html><body><p>About</p><script src=\"/outboard/loader.js\" defer></script></body></html>");
  writeFileSync(join(site, "style.css"), "h1{color:red}");
  writeFileSync(join(site, ".env"), "SECRET=1");
  mkdirSync(join(site, "menu"));
  writeFileSync(join(site, "menu/index.html"), "<p>Menu");
  served = await serve({ port: 0, dir: site, store: seededStore(), secret: "node-test-secret-0123456789abcdefghij", mailer: null, tagger: null });
});

afterAll(async () => {
  await served.close();
  rmSync(site, { recursive: true, force: true });
});

describe("static files", () => {
  it("injects the loader into HTML that lacks it, once", async () => {
    const home = await (await fetch(`${served.url}/`)).text();
    expect(home).toContain('<script src="/outboard/loader.js" defer></script>\n</body>');
    const about = await (await fetch(`${served.url}/about`)).text();
    expect(about.match(/loader\.js/g)).toHaveLength(1);
    const menu = await (await fetch(`${served.url}/menu/`)).text();
    expect(menu).toContain("/outboard/loader.js");
    const css = await fetch(`${served.url}/style.css`);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(await css.text()).toBe("h1{color:red}");
  });

  it("never serves dotfiles or escapes the folder", async () => {
    expect((await fetch(`${served.url}/.env`)).status).toBe(404);
    expect((await fetch(`${served.url}/%2e%2e/%2e%2e/etc/passwd`)).status).toBe(404);
    expect((await fetch(`${served.url}/nope.html`)).status).toBe(404);
  });

  it("never serves a path with a backslash, which Windows reads as a folder", async () => {
    // Where a backslash is an ordinary character, a file can have one in its name: it is still not served.
    if (sep === "/") writeFileSync(join(site, "a\\b.html"), "<p>hidden");
    expect((await fetch(`${served.url}/a%5Cb.html`)).status).toBe(404);
    expect((await fetch(`${served.url}/x%5C..%5C.env`)).status).toBe(404);
    expect((await fetch(`${served.url}/menu%5Cindex.html`)).status).toBe(404);
  });

  it("puts the tag at the end when there is no </body>", () => {
    expect(injectLoader("<p>hi")).toBe('<p>hi\n<script src="/outboard/loader.js" defer></script>\n');
    expect(injectLoader("<BODY></BODY>", "/c")).toBe('<BODY><script src="/c/loader.js" defer></script>\n</BODY>');
  });
});

describe("a folder inside the repository", () => {
  it("names each element's file and line for a signed-in browser only, and edits a page's words in its file", async () => {
    const repo = mkdtempSync(join(tmpdir(), "outboard-static-repo-"));
    mkdirSync(join(repo, "site"));
    const page = '<!doctype html><html><head><title>Home</title></head><body>\n<h1 class="hero">Fresh bread daily</h1>\n<p>Open at 7.</p>\n</body></html>';
    writeFileSync(join(repo, "site/index.html"), page);
    const store = seededStore();
    store.put("main", "site/index.html", page);
    const s = await serve({ port: 0, dir: join(repo, "site"), repoRoot: repo, store, secret: "node-test-secret-0123456789abcdefghij", mailer: null, tagger: null });
    try {
      const plain = await fetch(`${s.url}/`);
      expect(await plain.text()).not.toContain("data-outboard-src");
      const signed = await fetch(`${s.url}/`, { headers: { cookie: "outboard_on=1" } });
      expect(signed.headers.get("cache-control")).toBe("no-store");
      expect(signed.headers.get("vary")).toBe("Cookie");
      expect(await signed.text()).toContain('<h1 data-outboard-src="site/index.html:2:1" class="hero">');

      // Edit mode finds the page's file from its path and changes its words.
      const start = await (await fetch(`${s.url}/outboard/api/auth/start`, { method: "POST", headers: { "content-type": "application/json", origin: s.url }, body: JSON.stringify({ email: "ana@example.com", next: "/" }) })).json();
      const cb = await fetch(start.devLink, { redirect: "manual" });
      const cookie = cb.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      const patch = (body: unknown) => fetch(`${s.url}/outboard/api/text`, { method: "PATCH", headers: { "content-type": "application/json", origin: s.url, cookie }, body: JSON.stringify(body) });
      const res = await patch({ page: "/", before: "Open at 7.", after: "Open at 7, every day." });
      expect(await res.json()).toEqual({ ok: true, file: "site/index.html", line: 3 });
      expect(new TextDecoder().decode((await store.read("main", "site/index.html"))!)).toContain("<p>Open at 7, every day.</p>");
      expect(store.commits.at(-1)).toMatchObject({ message: "Edit site/index.html · line 3", author: { name: "Ana Ruiz" } });
    } finally {
      await s.close();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("Outboard over HTTP", () => {
  it("signs in with cookies and posts a thread", async () => {
    const start = await fetch(`${served.url}/outboard/api/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "cobie@example.com", next: "/" }) });
    const { devLink } = (await start.json()) as { devLink: string };
    expect(devLink.startsWith(served.url)).toBe(true);
    const cb = await fetch(devLink, { redirect: "manual" });
    expect(cb.status).toBe(303);
    const cookie = cb.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    expect(cookie).toContain("outboard_on=1");
    const post = await fetch(`${served.url}/outboard/api/threads`, { method: "POST", headers: { "content-type": "application/json", cookie, origin: served.url }, body: JSON.stringify({ page: { path: "/" }, anchor: { selector: "h1.hero", offset: { x: 0.5, y: 0.5 } }, meta: {}, body: "@claude make it say “Baked at 5am”" }) });
    expect(post.status).toBe(201);
    const list = (await (await fetch(`${served.url}/outboard/api/threads`, { headers: { cookie } })).json()) as { threads: unknown[] };
    expect(list.threads).toHaveLength(1);
  });
});

describe("MCP SDK conformance", () => {
  it("initializes, lists tools and calls queue / get_request / reply through the official client", async () => {
    const token = await served.outboard.agentToken("claude", "*");
    const transport = new StreamableHTTPClientTransport(new URL(`${served.url}/outboard/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    const client = new Client({ name: "conformance", version: "1.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toMatchObject({ name: "outboard" });
      expect(client.getServerCapabilities()).toMatchObject({ tools: {}, prompts: {} });

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["queue", "get_request", "start", "reply", "release_pages", "check_formatting", "run_qa", "post_review", "capture"]);

      const queue = await client.callTool({ name: "queue", arguments: {} });
      const waiting = JSON.parse((queue.content as { type: string; text: string }[])[0]!.text);
      expect(waiting.length).toBeGreaterThan(0);
      const id = waiting[0].thread as string;

      const request = await client.callTool({ name: "get_request", arguments: { thread: id } });
      const body = JSON.parse((request.content as { type: string; text: string }[])[0]!.text);
      expect(body.thread).toBe(id);
      expect(body.anchor.selector).toBe("h1.hero");

      const reply = await client.callTool({ name: "reply", arguments: { thread: id, body: "Done: the heading reads “Baked at 5am”.", state: "done", screenshot: { data: PNG_1PX } } });
      expect(reply.isError).toBeFalsy();

      const prompts = await client.listPrompts();
      expect(prompts.prompts[0]!.name).toBe("work_queue");
      const prompt = await client.getPrompt({ name: "work_queue" });
      expect(prompt.messages[0]!.role).toBe("user");
      await client.ping();
    } finally {
      await client.close();
    }
  });

  it("connects as a person, with the command Settings gives, and acts as them", async () => {
    const start = await fetch(`${served.url}/outboard/api/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "cobie@example.com", next: "/" }) });
    const cb = await fetch(((await start.json()) as { devLink: string }).devLink, { redirect: "manual" });
    const cookie = cb.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const connect = (await (await fetch(`${served.url}/outboard/api/connect`, { method: "POST", headers: { "content-type": "application/json", cookie, origin: served.url }, body: "{}" })).json()) as { url: string; token: string };
    const transport = new StreamableHTTPClientTransport(new URL(connect.url), { requestInit: { headers: { Authorization: `Bearer ${connect.token}` } } });
    const client = new Client({ name: "conformance", version: "1.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: false } });
      expect(client.getInstructions()).toContain("You act for Cobie Moss (@cobie)");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("resolve");
      const list = await client.callTool({ name: "list_threads", arguments: { page: "/" } });
      const { threads } = JSON.parse((list.content as { type: string; text: string }[])[0]!.text) as { threads: { id: string }[] };
      const resolved = await client.callTool({ name: "resolve", arguments: { threads: [threads[0]!.id] } });
      expect((resolved.content as { type: string; text: string }[])[0]!.text).toBe(`${threads[0]!.id}: resolved.`);
    } finally {
      await client.close();
    }
  });
});

describe("proxy", () => {
  let upstream: Server;
  let upstreamUrl: string;
  let proxied: Served;
  beforeAll(async () => {
    upstream = createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { location: `${upstreamUrl}/landing` });
        res.end();
        return;
      }
      if (req.url === "/data.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "upstream=1; Path=/" });
      res.end(`<html><body><p>${req.method} ${req.url} from upstream (host ${req.headers["x-forwarded-host"]})</p></body></html>`);
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    const addr = upstream.address() as { port: number };
    upstreamUrl = `http://127.0.0.1:${addr.port}`;
    proxied = await serve({ port: 0, proxy: upstreamUrl, store: seededStore(), secret: "node-test-secret-0123456789abcdefghij", mailer: null, tagger: null });
  });
  afterAll(async () => {
    await proxied.close();
    await new Promise<void>((r) => upstream.close(() => r()));
  });

  it("forwards pages with the loader injected, and leaves Outboard's routes to Outboard", async () => {
    const page = await fetch(`${proxied.url}/menu?x=1`);
    const html = await page.text();
    expect(html).toContain("GET /menu?x=1 from upstream");
    expect(html).toContain('<script src="/outboard/loader.js" defer></script>');
    expect(page.headers.getSetCookie()).toEqual(["upstream=1; Path=/"]);
    expect(await (await fetch(`${proxied.url}/data.json`)).json()).toEqual({ ok: true });
    const redirect = await fetch(`${proxied.url}/redirect`, { redirect: "manual" });
    expect(redirect.headers.get("location")).toBe("/landing");
    expect((await fetch(`${proxied.url}/outboard/loader.js`)).headers.get("content-type")).toContain("javascript");
  });
});

describe.skipIf(!findChromium())("capture with Playwright", () => {
  it("screenshots a page and an element of the served site", async () => {
    const { playwrightCapturer } = await import("../src/server/capture.js");
    const png = await playwrightCapturer().capture({ url: `${served.url}/`, selector: "h1", width: 800, height: 600 });
    expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(png.length).toBeGreaterThan(200);
  }, 60_000);
});

describe("Outboard's own files", () => {
  it("are never served as the site's, whatever the base path", async () => {
    const repo = mkdtempSync(join(tmpdir(), "outboard-repo-"));
    mkdirSync(join(repo, "outboard"), { recursive: true });
    writeFileSync(join(repo, "outboard/users.json"), "{}");
    writeFileSync(join(repo, "index.html"), "<p>Home");
    const other = await serve({ port: 0, dir: repo, repoRoot: repo, basePath: "/team", store: seededStore(), secret: "node-test-secret-0123456789abcdefghij", mailer: null, tagger: null });
    try {
      expect((await fetch(`${other.url}/`)).status).toBe(200);
      expect((await fetch(`${other.url}/outboard/users.json`)).status).toBe(404);
      expect((await fetch(`${other.url}/outboard/`)).status).toBe(404);
    } finally {
      await other.close();
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("answers a body past the cap with 413 in JSON", async () => {
    const res = await fetch(`${served.url}/outboard/api/auth/start`, { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(33 * 1024 * 1024) });
    expect(res.status).toBe(413);
    expect((await res.json()).error).toMatch(/too large/i);
  });
});
