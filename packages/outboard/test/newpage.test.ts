// The new-page flow (contracts §6): the blank canvas in
// the site's shell, page requests queued for the agent, and the agent's view.

import { describe, expect, it } from "vitest";
import { blankPage, cleanPagePath } from "../src/server/site.js";
import type { Outboard } from "../src/server/index.js";
import { ORIGIN, signIn, testOutboard } from "./helpers.js";

const HOME = `<!doctype html><html><head><title>Hearth</title><link rel="stylesheet" href="styles.css"></head><body><header><nav>Home</nav></header><main><h1>Bread</h1><p>Lots</p></main><footer>© 2026</footer><script src="main.js"></script></body></html>`;

function siteFetch(pages: Record<string, string>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    const html = pages[path];
    return html === undefined ? new Response("missing", { status: 404, headers: { "content-type": "text/html" } }) : new Response(html, { status: 200, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
}

async function rpc(outboard: Outboard, token: string, name: string, args: Record<string, unknown>) {
  const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })))!;
  const body = await res.json();
  return JSON.parse(body.result.content.find((c: { type: string }) => c.type === "text").text);
}

describe("blank canvas", () => {
  it("cleans a requested path", () => {
    expect(cleanPagePath("/Careers/")).toBe("/careers");
    expect(cleanPagePath("/blog/spring-menu")).toBe("/blog/spring-menu");
    expect(cleanPagePath("/")).toBeNull();
    expect(cleanPagePath("/outboard/x")).toBeNull();
    expect(cleanPagePath("/a b")).toBeNull();
  });

  it("keeps the shell, empties the main, marks the page and keeps relative links working", () => {
    const html = blankPage(HOME, "/careers");
    expect(html).toContain("<header><nav>Home</nav></header>");
    expect(html).toContain("<footer>© 2026</footer>");
    expect(html).not.toContain("<h1>Bread</h1>");
    expect(html).toContain('<main data-outboard-new-page="/careers" class="outboard-new-page"></main>');
    expect(html).toContain('<meta name="outboard-new-page" content="/careers">');
    expect(html).toContain('<base href="/">');
    expect(html).toContain("<title>New page · /careers</title>");
    expect(html).toContain('<script src="/outboard/loader.js" defer></script>');
  });

  it("builds a main between the header and footer when the shell has none", () => {
    const html = blankPage(`<html><head></head><body><header>H</header><div>content</div><footer>F</footer></body></html>`, "/x");
    expect(html).toMatch(/<header>H<\/header><main data-outboard-new-page="\/x"[^>]*><\/main><footer>F<\/footer>/);
    expect(html).not.toContain("<div>content</div>");
  });
});

describe("GET /outboard/new", () => {
  it("sends a visitor who isn't signed in to sign in first", async () => {
    const { outboard } = testOutboard({ siteFetch: siteFetch({ "/": HOME }) });
    const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/new?path=/careers`)))!;
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/outboard?next=");
  });

  it("serves the blank canvas, and goes to the page once it exists", async () => {
    const pages: Record<string, string> = { "/": HOME };
    const { outboard } = testOutboard({ siteFetch: siteFetch(pages) });
    const cobie = await signIn(outboard, "cobie@example.com");
    const blank = await cobie.call("GET", "/outboard/new?path=/careers");
    expect(blank.status).toBe(200);
    expect(await blank.text()).toContain('name="outboard-new-page" content="/careers"');
    expect((await cobie.call("GET", "/outboard/new?path=/not%20a%20path")).status).toBe(400);
    pages["/careers"] = "<html><body><main>Jobs</main></body></html>";
    const built = await cobie.call("GET", "/outboard/new?path=/careers");
    expect(built.status).toBe(303);
    expect(built.headers.get("location")).toBe("/careers");
  });
});

describe("page requests", () => {
  it("queue the first agent without a mention, and the agent sees a page request", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const created = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/careers", title: "Careers" }, anchor: null, meta: { url: `${ORIGIN}/outboard/new?path=%2Fcareers` }, body: "A careers page: two open roles, our values.", request: { kind: "page" } });
    expect(created.status).toBe(201);
    expect(created.body.request).toEqual({ kind: "page" });
    expect(created.body.agent).toMatchObject({ id: "claude", state: "queued", requestedBy: "cobie" });
    const token = await outboard.agentToken("claude", "main");
    const queue = await rpc(outboard, token, "queue", {});
    expect(queue[0]).toMatchObject({ thread: "main/1", page: "/careers", url: `${ORIGIN}/careers`, request: "page" });
    const req = await rpc(outboard, token, "get_request", { thread: "main/1" });
    expect(req.request).toBe("page");
    expect(req.guidance).toContain("Create a new page at /careers");
  });

  it("refuse a pinned page request or a path that can't be a page", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const pinned = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/careers" }, anchor: { selector: "h1", offset: { x: 0, y: 0 } }, meta: {}, body: "x", request: { kind: "page" } });
    expect(pinned.status).toBe(400);
    const bad = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/Bad Path" }, anchor: null, meta: {}, body: "x", request: { kind: "page" } });
    expect(bad.status).toBe(400);
  });
});
