// QA (contracts §7): the checks over a page's HTML, and the route that
// files each finding once as a comment from the first agent.

import { describe, expect, it } from "vitest";
import { attrSelector, parseSpelling, qaPage, tags } from "../src/server/qa.js";
import { qaAsk } from "../src/server/threads.js";
import { signIn, testOutboard } from "./helpers.js";

const PAGE = `<!doctype html><html><head><title>Pricing — a page title that goes on far too long for any search result</title></head>
<body><header><a href="/">Home</a><a href="/outboard">Outboard</a></header>
<main><h1>Pricing</h1><h1>Plans</h1>
<p>Pick the the plan that fits. <a href="/missing">Old plans</a> or <a href="/ok">plans</a>, <a href="#">Compare</a>.</p>
<p><a href="https://elsewhere.example/gone">Partner</a> <a href="https://elsewhere.example/down">Status</a> <a href="mailto:a@b.c">Mail</a></p>
<img src="/hero.png"><img src="/logo.png" alt=""><img src="/broken.png" alt="Chart">
</main></body></html>`;

const fakeFetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input));
  const map: Record<string, number> = { "/": 200, "/ok": 200, "/missing": 404, "/hero.png": 200, "/logo.png": 200, "/broken.png": 404, "/gone": 410 };
  if (url.pathname === "/down") throw new Error("network");
  return new Response("", { status: map[url.pathname] ?? 200 });
}) as typeof fetch;

describe("qaPage", () => {
  it("finds what a visitor would trip over, and nothing under Outboard's path", async () => {
    const { findings, skipped } = await qaPage({ path: "/pricing", html: PAGE, origin: "http://site.test", fetch: fakeFetch, spell: null });
    const keys = findings.map((f) => f.key).sort();
    expect(keys).toEqual(
      [
        "alt:/pricing:/hero.png",
        "description:/pricing:missing",
        "heading:/pricing:many-h1",
        "image:/pricing:/broken.png",
        "lang:/pricing:missing",
        "link:/pricing:/missing",
        "link:/pricing:empty:Compare",
        "link:/pricing:https://elsewhere.example/gone",
        "repeat:/pricing:the",
        "title:/pricing:long",
      ].sort(),
    );
    const broken = findings.find((f) => f.key === "link:/pricing:/missing")!;
    expect(broken.body).toBe("The link “Old plans” is broken: /missing answers 404 (not found).");
    expect(broken.anchor).toMatchObject({ selector: 'a[href="/missing"]', tag: "a", text: "Old plans" });
    expect(broken.tags).toEqual(["qa", "bug"]);
    expect(findings.find((f) => f.check === "repeat")!.anchor).toMatchObject({ selector: "main", quote: { exact: "the the" } });
    expect(skipped[0]).toMatch(/writer model/);
  });

  it("asks the spelling checker and keeps only what it can quote from the page", async () => {
    const { findings } = await qaPage({
      path: "/",
      html: `<html lang="en"><head><title>Home</title><meta name="description" content="Hi"></head><body><main><h1>Welcome</h1><p>We recieve every request.</p></main></body></html>`,
      origin: "http://site.test",
      fetch: fakeFetch,
      spell: async () => [
        { exact: "recieve", suggestion: "receive", reason: "spelling" },
        { exact: "not on the page", suggestion: "x" },
      ],
    });
    expect(findings).toEqual([{ check: "spelling", key: "spelling:/:recieve", body: "“recieve” → “receive”: spelling", anchor: { selector: "main", offset: { x: 0.5, y: 0.5 }, quote: { exact: "recieve" } }, tags: ["qa", "copy"] }]);
  });

  it("files a broken link in the site's chrome once for the site, not once per page", async () => {
    const html = (main: string) => `<html lang="en"><head><title>T</title><meta name="description" content="d"></head><body><main><h1>${main}</h1></main><footer><a href="/missing">Old docs</a></footer></body></html>`;
    const a = await qaPage({ path: "/a", html: html("A"), origin: "http://site.test", fetch: fakeFetch, spell: null });
    const b = await qaPage({ path: "/b", html: html("B"), origin: "http://site.test", fetch: fakeFetch, spell: null });
    expect(a.findings.map((f) => f.key)).toEqual(["link:site:/missing"]);
    expect(b.findings.map((f) => f.key)).toEqual(["link:site:/missing"]);
    expect(a.findings[0]!.body).toMatch(/on every page/);
  });

  it("reads tags and writes selectors safely", () => {
    expect(tags(`<a href='/x' data-y="1" hidden>`, "a")[0]!.attrs).toEqual({ href: "/x", "data-y": "1", hidden: "" });
    expect(attrSelector("a", "href", `/q?a="b"`)).toBe('a[href="/q?a=\\"b\\""]');
    expect(parseSpelling('Here: [{"exact":"teh","suggestion":"the"}, {"bad":1}]')).toEqual([{ exact: "teh", suggestion: "the" }]);
  });
});

describe("POST /outboard/api/qa", () => {
  it("files each finding once, as the agent, in one commit per page", async () => {
    const siteFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/pricing") return new Response(PAGE, { headers: { "content-type": "text/html" } });
      return fakeFetch(input);
    }) as typeof fetch;
    const { outboard, store } = testOutboard({ siteFetch, spell: null, qaExternal: false });
    const cobie = await signIn(outboard, "cobie@example.com");
    const first = await cobie.json("POST", "/outboard/api/qa", { path: "/pricing" });
    expect(first.status).toBe(200);
    expect(first.body.checked).toEqual([{ path: "/pricing", title: "Pricing — a page title that goes on far too long for any search result", findings: 9, filed: 9 }]);
    expect(store.commits.at(-1)).toMatchObject({ message: "QA: 9 findings on /pricing", author: { name: "Claude" } });
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    const t = body.threads[0];
    expect(t.comments[0]).toMatchObject({ author: "claude", kind: "agent" });
    expect(t.qa.key).toMatch(/:\/pricing:/);
    expect(t.agent).toBeNull();
    // A second run files nothing new.
    const again = await cobie.json("POST", "/outboard/api/qa", { path: "/pricing" });
    expect(again.body.filed).toBe(0);
    expect((await cobie.json("POST", "/outboard/api/qa", { release: true })).status).toBe(400);
    // The home page is a page too; Outboard's own pages aren't.
    expect((await cobie.json("POST", "/outboard/api/qa", { path: "/" })).status).toBe(200);
    expect((await cobie.json("POST", "/outboard/api/qa", { path: "/outboard/new" })).status).toBe(400);
  });
});

describe("QA asked for in words", () => {
  it("reads a request that only asks for QA, and leaves anything more to the model", () => {
    expect(qaAsk("QA this page")).toEqual({ page: "this" });
    expect(qaAsk("@claude can you QA this page?")).toEqual({ page: "this" });
    expect(qaAsk("QA all pages in this release")).toEqual({ page: "release" });
    expect(qaAsk("proofread the draft")).toEqual({ page: "release" });
    expect(qaAsk("check this page for broken links")).toEqual({ page: "this" });
    expect(qaAsk("run QA on /pricing")).toEqual({ path: "/pricing" });
    expect(qaAsk("QA the home page")).toEqual({ path: "/" });
    expect(qaAsk("QA the pricing page")).toBeNull();
    expect(qaAsk("QA this page and fix the typos")).toBeNull();
    expect(qaAsk("What does QA check?")).toBeNull();
    expect(qaAsk("The link to /pricing is broken")).toBeNull();
  });

  const siteFetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/pricing") return new Response(PAGE, { headers: { "content-type": "text/html" } });
    return fakeFetch(input);
  }) as typeof fetch;

  it("runs QA mode's own check from a chat message, as the default agent, and replies with what it found", async () => {
    const { outboard, store } = testOutboard({ siteFetch, spell: null, qaExternal: false, localUrl: "http://site.test" });
    const cobie = await signIn(outboard, "cobie@example.com");
    // A chat message that names no agent: the default agent takes it.
    const posted = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "QA this page" });
    expect(posted.status).toBe(201);
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    const chat = body.threads.find((t: any) => t.comments[0].body === "QA this page");
    expect(chat.agent).toMatchObject({ id: "claude", state: "done" });
    expect(chat.resolved).not.toBeNull();
    expect(chat.comments.at(-1)).toMatchObject({ author: "claude", kind: "agent", body: "I checked /pricing and found 9 problems. Each is now a comment tagged QA, pinned where it is.\n\nSpelling and grammar need a writer model (set its key), so they weren’t checked." });
    const findings = body.threads.filter((t: any) => t.qa);
    expect(findings).toHaveLength(9);
    expect(store.commits.some((c) => c.message === "QA: 9 findings on /pricing" && c.author.name === "Claude")).toBe(true);
    // Asked again in the thread: the same check, nothing filed twice.
    await cobie.json("POST", `/outboard/api/threads/main/${chat.number}/comments`, { body: "@claude QA this page" });
    await outboard.idle();
    const again = (await cobie.json("GET", "/outboard/api/threads")).body.threads.find((t: any) => t.number === chat.number);
    expect(again.comments.at(-1).body).toMatch(/^I checked \/pricing and found 9 problems, all already in comments\./);
    expect((await cobie.json("GET", "/outboard/api/threads")).body.threads.filter((t: any) => t.qa)).toHaveLength(9);
  });

  it("says so, and leaves the thread open, when there is no release to check", async () => {
    const { outboard } = testOutboard({ siteFetch, spell: null, qaExternal: false, localUrl: "http://site.test" });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude QA all the pages in this release" });
    await outboard.idle();
    const t = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.comments.at(-1).body).toMatch(/^No release is active/);
    expect(t.resolved).toBeNull();
  });

  it("leaves a plain chat message alone", async () => {
    const { outboard } = testOutboard({ siteFetch, spell: null, qaExternal: false, localUrl: "http://site.test" });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "Looks good to me" });
    await outboard.idle();
    const { threads } = (await cobie.json("GET", "/outboard/api/threads")).body;
    expect(threads).toHaveLength(1);
    expect(threads[0].agent).toBeNull();
  });
});
