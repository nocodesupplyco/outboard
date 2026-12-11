// Files on comments: attached with a new comment or a reply, kept
// beside the thread under names that say whose they are, served to view or
// download without running as the site, and handed to agents over MCP.

import { describe, expect, it } from "vitest";
import { attachmentNames, fileLabel, FILE_NAME, isPicture, safeName } from "../src/server/attachments.js";
import type { Thread } from "../src/server/types.js";
import { ORIGIN, PNG_1PX, signIn, testOutboard } from "./helpers.js";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const PDF = b64("%PDF-1.4\n%fake\n");

describe("attachment names", () => {
  it("keep the picked name's stem and extension, safe for a path", () => {
    expect(safeName("Q3 Pricing (final).PDF")).toEqual({ stem: "Q3-Pricing-final", ext: "pdf" });
    expect(safeName("Café menu.png")).toEqual({ stem: "Cafe-menu", ext: "png" });
    expect(safeName("../../etc/passwd")).toBeNull();
    expect(safeName("run.exe")).toBeNull();
    expect(safeName(".png")).toEqual({ stem: "file", ext: "png" });
    expect(attachmentNames(4, "c2", ["a.png", "a.png", "b.csv"])).toEqual(["4.c2.a.png", "4.c2.a-2.png", "4.c2.b.csv"]);
  });

  it("read back as what a person attached; screenshots and an agent's pictures still match", () => {
    expect(fileLabel("4.c2.Q3-Pricing.pdf")).toBe("Q3-Pricing.pdf");
    expect(fileLabel("4.c3.webp")).toBe("Screenshot.webp");
    for (const n of ["1.png", "1.c3.webp", "12.c1.logo.svg", "3.c2.data.csv"]) expect(FILE_NAME.test(n)).toBe(true);
    for (const n of ["1.json", "0.png", "1.c1.x.exe", "1.c1.../x.png", "users.json"]) expect(FILE_NAME.test(n)).toBe(false);
    expect(isPicture("1.c1.a.jpg")).toBe(true);
    expect(isPicture("1.c1.a.svg")).toBe(false);
  });
});

describe("comments with files", () => {
  it("keep files with a new comment and a reply, in the same commit, and words are optional", async () => {
    const { outboard, store } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const res = await me.json<Thread>("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "Use this", files: [{ name: "hero shot.png", data: PNG_1PX }, { name: "brief.pdf", data: PDF }] });
    expect(res.status).toBe(201);
    expect(res.body.comments[0]).toMatchObject({ id: "c1", body: "Use this", attachments: ["1.c1.hero-shot.png", "1.c1.brief.pdf"] });
    expect(store.commits.at(-1)!.paths).toEqual(["outboard/threads/main/1.json", "outboard/threads/main/1.c1.hero-shot.png", "outboard/threads/main/1.c1.brief.pdf"]);

    const reply = await me.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "", files: [{ name: "prices.csv", data: b64("plan,price\nPro,29\n") }] });
    expect(reply.status).toBe(200);
    expect(reply.body.comments[1]).toMatchObject({ id: "c2", body: "", attachments: ["1.c2.prices.csv"] });
    expect((await me.json("POST", "/outboard/api/threads/main/1/comments", { body: "" })).status).toBe(400);

    // Deleting the reply takes its file with it.
    await me.json("DELETE", "/outboard/api/threads/main/1/comments/c2");
    expect(await store.read("main", "outboard/threads/main/1.c2.prices.csv")).toBeNull();
  });

  it("keep what a reply points at on a page, its screenshot a file, with or without words", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    await me.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "Chat" });
    const ref = { page: { path: "/pricing", title: "Pricing" }, anchor: { selector: "main > h1", offset: { x: 0.5, y: 0.5 }, tag: "h1", text: "Plans", area: { x: 0, y: 0, w: 0.5, h: 1 } } };
    const reply = await me.json<Thread>("POST", "/outboard/api/threads/main/1/comments", { body: "", ref, files: [{ name: "Screenshot.png", data: PNG_1PX }] });
    expect(reply.status).toBe(200);
    expect(reply.body.comments[1]).toMatchObject({ id: "c2", body: "", ref, attachments: ["1.c2.Screenshot.png"] });
    // A ref is cleaned as an anchor is: no selector, no ref.
    expect((await me.json("POST", "/outboard/api/threads/main/1/comments", { body: "x", ref: { page: { path: "/" }, anchor: { offset: {} } } })).status).toBe(400);
    // A pin and its picture make a comment without words, as Comment mode's would with files.
    const pinned = await me.json<Thread>("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: ref.anchor, meta: {}, body: "", screenshot: `data:image/png;base64,${PNG_1PX}` });
    expect(pinned.status).toBe(201);
    expect(pinned.body.anchor).toMatchObject({ selector: "main > h1" });
  });

  it("serve pictures and PDFs to view, text as plain text, the rest as a download — never as the site", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    await me.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "Files", files: [{ name: "a.png", data: PNG_1PX }, { name: "b.pdf", data: PDF }, { name: "c.csv", data: b64("<script>alert(1)</script>") }, { name: "d.docx", data: b64("PK fake") }, { name: "e.svg", data: b64("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>") }] });
    const png = await me.call("GET", "/outboard/api/files/main/1.c1.a.png");
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("content-disposition")).toBe('inline; filename="a.png"');
    expect(png.headers.get("content-security-policy")).toContain("sandbox");
    const pdf = await me.call("GET", "/outboard/api/files/main/1.c1.b.pdf");
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toBe('inline; filename="b.pdf"');
    const csv = await me.call("GET", "/outboard/api/files/main/1.c1.c.csv");
    expect(csv.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(csv.headers.get("x-content-type-options")).toBe("nosniff");
    const docx = await me.call("GET", "/outboard/api/files/main/1.c1.d.docx");
    expect(docx.headers.get("content-disposition")).toBe('attachment; filename="d.docx"');
    const svg = await me.call("GET", "/outboard/api/files/main/1.c1.e.svg");
    expect(svg.headers.get("content-disposition")).toBe('attachment; filename="e.svg"');
    expect(svg.headers.get("content-security-policy")).toContain("sandbox");
    expect((await me.call("GET", "/outboard/api/files/main/1.c1.a.png?download")).headers.get("content-disposition")).toBe('attachment; filename="a.png"');
    // Signed out, nothing.
    expect((await outboard.handle(new Request(`${ORIGIN}/outboard/api/files/main/1.c1.a.png`)))!.status).toBe(401);
  });

  it("refuse a type Outboard doesn't keep, a picture that isn't one, too many files and an oversized one", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const post = (files: unknown) => me.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "x", files });
    expect((await post([{ name: "run.exe", data: b64("MZ") }])).status).toBe(415);
    expect((await post([{ name: "photo.png", data: b64("<html>") }])).body.error).toMatch(/isn’t the image its name says/);
    expect((await post(Array.from({ length: 7 }, (_, i) => ({ name: `${i}.txt`, data: b64("x") })))).body.error).toMatch(/at most 6/);
    expect((await post([{ name: "big.pdf", data: Buffer.alloc(10 * 1024 * 1024 + 10).toString("base64") }])).status).toBe(413);
    expect((await post("nope")).status).toBe(400);
  });
});
