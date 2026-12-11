// Broad attachments and links an agent reads: an Office file's
// words from its zip, video and audio that play (a byte range answered),
// web pages and Google share links read through their export address, and
// what an agent is told when a link can't be read.

import { describe, expect, it } from "vitest";
import { FILE_NAME, fileType, previewKind } from "../src/server/attachments.js";
import { findLinks, googleExport, fetchable, htmlText, readLink } from "../src/server/links.js";
import { officeText } from "../src/server/office.js";
import { DOCX, zip } from "./office-fixtures.js";
import { signIn, testOutboard } from "./helpers.js";

const XLSX = zip({
  "xl/workbook.xml": `<workbook><sheets><sheet name="Plans &amp; prices" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Two" sheetId="3" r:id="rId3"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="/xl/worksheets/sheet3.xml"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst><si><t>Plan</t></si><si><t>Price</t></si><si><r><t>Has "quotes", </t></r><r><t>commas</t></r></si></sst>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Pro</t></is></c><c r="B2"><v>29</v></c><c r="D2" t="s"><v>2</v></c></row><row r="3"><c r="A3" t="b"><v>1</v></c></row><row r="4"/></sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row><c t="inlineStr"><is><t>hidden</t></is></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet3.xml": `<worksheet><sheetData><row><c r="A1" t="str"><v>=SUM</v></c></row></sheetData></worksheet>`,
});

const PPTX = zip(
  {
    "ppt/presentation.xml": `<p:presentation><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId3" Target="slides/slide2.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld><a:p><a:r><a:t>Thanks</a:t></a:r></a:p></p:sld>`,
    "ppt/slides/slide2.xml": `<p:sld><a:p><a:r><a:t>Q3 launch</a:t></a:r></a:p><a:p><a:r><a:t>Ship Outboard</a:t></a:r><a:br/><a:r><a:t>then Answer</a:t></a:r></a:p></p:sld>`,
  },
  true,
);

describe("an Office file's words", () => {
  it("reads a Word document as paragraphs, headings, list items and a table", async () => {
    expect(await officeText(DOCX, "docx")).toBe("# Pricing brief\nRaise Pro to $29 & keep Free.\n- First point\ttabbed\n| Plan | Price |\n| Pro | 29 |\n\nAfter the table");
  });

  it("reads a spreadsheet as CSV per visible sheet, shared strings looked up and quoted", async () => {
    expect(await officeText(XLSX, "xlsx")).toBe('## Sheet: Plans & prices (3 rows, as CSV)\nPlan,Price,,\nPro,29,,"Has ""quotes"", commas"\nTRUE,,,\n\n## Sheet: Two (1 rows, as CSV)\n=SUM');
  });

  it("reads slides in the presentation's order, stored or deflated", async () => {
    expect(await officeText(PPTX, "pptx")).toBe("## Slide 1\nQ3 launch\nShip Outboard\nthen Answer\n\n## Slide 2\nThanks");
  });

  it("is null for what isn't one, and capped for what's long", async () => {
    expect(await officeText(new TextEncoder().encode("PK fake"), "docx")).toBeNull();
    expect(await officeText(XLSX, "docx")).toBeNull();
    expect(await officeText(DOCX, "docx", 10)).toBe("# Pricing \n… (103 more characters)");
  });
});

describe("kinds of file", () => {
  it("plays video and audio, reads Office files as words", () => {
    expect(fileType("a.docx")?.kind).toBe("office");
    expect(fileType("a.webm")).toEqual({ type: "video/webm", kind: "video" });
    expect(fileType("a.mp3")).toEqual({ type: "audio/mpeg", kind: "audio" });
    for (const n of ["3.c1.voice-note.m4a", "3.c1.walkthrough.mov", "3.c1.take.wav", "3.c1.x.ogg"]) expect(FILE_NAME.test(n)).toBe(true);
  });

  it("preview as what they are, or as a name and a download", () => {
    const kinds = ["hero.png", "clip.mp4", "note.mp3", "brief.pdf", "notes.md", "plans.csv", "brief.docx", "plans.xlsx", "logo.svg"].map(previewKind);
    expect(kinds).toEqual(["image", "video", "audio", "pdf", "text", "text", "file", "file", "file"]);
  });

  it("serves a video in byte ranges, as Safari asks before it plays", async () => {
    const { outboard } = testOutboard();
    const me = await signIn(outboard, "cobie@example.com");
    const video = Buffer.from("0123456789abcdef");
    await me.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "Clip", files: [{ name: "clip.mp4", data: video.toString("base64") }] });
    const whole = await me.call("GET", "/outboard/api/files/main/1.c1.clip.mp4");
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-disposition")).toBe('inline; filename="clip.mp4"');
    const part = await me.call("GET", "/outboard/api/files/main/1.c1.clip.mp4", undefined, { range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/16");
    expect(await part.text()).toBe("2345");
    const tail = await me.call("GET", "/outboard/api/files/main/1.c1.clip.mp4", undefined, { range: "bytes=-3" });
    expect(await tail.text()).toBe("def");
    expect((await me.call("GET", "/outboard/api/files/main/1.c1.clip.mp4", undefined, { range: "bytes=99-" })).status).toBe(416);
  });
});

describe("links", () => {
  it("are found in words, each once, without trailing punctuation", () => {
    expect(findLinks("See https://docs.google.com/document/d/abcdefghijk123/edit?usp=sharing, and (https://example.com/a_(b)). Also https://example.com/a_(b)")).toEqual(["https://docs.google.com/document/d/abcdefghijk123/edit?usp=sharing", "https://example.com/a_(b)"]);
  });

  it("read a Google file through its export address", () => {
    expect(googleExport("https://docs.google.com/document/d/1AbCdEfGhIjK_-xyz/edit?usp=sharing")).toEqual({ url: "https://docs.google.com/document/d/1AbCdEfGhIjK_-xyz/export?format=md", what: "doc" });
    expect(googleExport("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK/edit#gid=42")).toEqual({ url: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK/export?format=csv&gid=42", what: "sheet" });
    expect(googleExport("https://docs.google.com/presentation/d/1AbCdEfGhIjK/edit")?.url).toBe("https://docs.google.com/presentation/d/1AbCdEfGhIjK/export/txt");
    expect(googleExport("https://drive.google.com/file/d/1AbCdEfGhIjK/view")?.url).toBe("https://drive.google.com/uc?export=download&id=1AbCdEfGhIjK");
    expect(googleExport("https://example.com/document/d/1AbCdEfGhIjK")).toBeNull();
  });

  it("reach only public http(s) hosts by name", () => {
    expect(fetchable("https://example.com/a")).toBe(true);
    for (const u of ["file:///etc/passwd", "http://localhost:3000", "http://127.0.0.1/", "http://169.254.169.254/latest", "http://[::1]/", "http://intranet/", "https://printer.local/", "https://a.internal/", "https://example.com:8443/", "https://u:p@example.com/"]) expect(fetchable(u)).toBe(false);
  });

  it("read a page as its words and title", () => {
    expect(htmlText(`<html><head><title>Plans &amp; pricing</title><style>x{}</style></head><body><nav>Menu</nav><main><h1>Pricing</h1><p>Pro is <b>$29</b>.</p><script>x()</script><ul><li>One</li><li>Two</li></ul></main></body></html>`)).toEqual({ title: "Plans & pricing", text: "# Pricing\nPro is $29.\n\n- One\n- Two" });
  });

  it("say why a private Google file or a far redirect can't be read", async () => {
    const fake = (route: (url: string) => Response) => (async (input: RequestInfo | URL) => route(String(input))) as typeof fetch;
    const sheet = await readLink("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK/edit", fake(() => new Response("plan,price\nPro,29\n", { headers: { "content-type": "text/csv" } })));
    expect(sheet).toEqual({ ok: true, url: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK/edit", kind: "text", text: "plan,price\nPro,29\n" });

    const signIn = fake(() => new Response(null, { status: 302, headers: { location: "https://accounts.google.com/ServiceLogin?continue=x" } }));
    const priv = await readLink("https://docs.google.com/document/d/1AbCdEfGhIjK/edit", signIn);
    expect(priv).toMatchObject({ ok: false, error: expect.stringContaining("Anyone with the link") });

    // A Doc that won't export as Markdown exports as text.
    const asked: string[] = [];
    const doc = await readLink("https://docs.google.com/document/d/1AbCdEfGhIjK/edit", fake((u) => (asked.push(u), u.includes("format=md") ? new Response("no", { status: 400 }) : new Response("The brief", { headers: { "content-type": "text/plain" } }))));
    expect(doc).toMatchObject({ ok: true, text: "The brief" });
    expect(asked.at(-1)).toContain("format=txt");

    const away = await readLink("https://example.com/go", fake(() => new Response(null, { status: 301, headers: { location: "http://127.0.0.1/admin" } })));
    expect(away).toMatchObject({ ok: false, error: "That link redirects somewhere that can't be read." });

    const docx = await readLink("https://example.com/brief.docx", fake(() => new Response(DOCX as BodyInit, { headers: { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } })));
    expect(docx).toMatchObject({ ok: true, kind: "text", text: expect.stringContaining("# Pricing brief") });
  });
});
