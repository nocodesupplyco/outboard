// A page's settings: the four every page has, read from its head and
// saved where they live (its HTML file, its route file, its settings
// file, else handed to an agent), the controls its settings file adds, and
// a content-backed page's entry opening with them first.

import { describe, expect, it } from "vitest";
import { askText, parsePageFile, readHead, replaceLiteral, settingsFile, writeHead } from "../src/server/page-settings.js";
import { keptPath, ownPath } from "../src/server/own.js";
import { memoryStore } from "../src/server/store.js";
import type { EntryField } from "../src/server/types.js";
import { CONFIG, PNG_1PX, USERS, signIn, testOutboard } from "./helpers.js";

const HOME = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Corey Moen &amp; friends</title>
    <meta name="description" content="A designer's site." />
    <meta property="og:title" content="Corey Moen &amp; friends" />
    <meta property="og:description" content="Something else." />
  </head>
  <body><main><h1>Hello</h1><a href="/work">Work</a></main></body>
</html>
`;

const ASTRO = `---
import Layout from "../layouts/Layout.astro";
import settings from "../../outboard/pages/work.json";
---
<Layout title="Work · Corey Moen" description={intro}>
  <h1>Work</h1>
</Layout>
`;

const BUILT_WORK = `<!doctype html><html><head><title>Work · Corey Moen</title><meta name="description" content="Selected work."></head><body><main><h1>Work</h1></main></body></html>`;

const decode = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");
const field = (fields: EntryField[], path: string) => fields.find((f) => f.path === path)!;
const set = (fields: EntryField[], path: string, value: string) => fields.map((f) => (f.path === path ? { ...f, value } : f));

describe("a page's head", () => {
  it("reads the four, entities decoded", () => {
    expect(readHead(HOME)).toEqual({ label: "", title: "Corey Moen & friends", description: "A designer's site.", image: "" });
  });

  it("writes them back in the file's own style: tags that repeated the old value follow, new ones are added, empty ones go", () => {
    const out = writeHead(HOME, { title: "Corey <Moen>", description: "", label: "Home", image: "/og/home.png" })!;
    expect(out).toContain("<title>Corey &lt;Moen&gt;</title>");
    expect(out).toContain('<meta property="og:title" content="Corey &lt;Moen&gt;" />');
    expect(out).not.toContain('name="description"');
    // It said something of its own, so it stays.
    expect(out).toContain('<meta property="og:description" content="Something else." />');
    expect(out).toContain('    <meta property="og:image" content="/og/home.png" />\n    <meta name="outboard:label" content="Home" />\n  </head>');
    expect(readHead(out)).toEqual({ label: "Home", title: "Corey <Moen>", description: "", image: "/og/home.png" });
    expect(writeHead("<p>no head</p>", { title: "x" })).toBeNull();
  });

  it("changes one literal in a template, and says when it can't", () => {
    expect(replaceLiteral(ASTRO, "Work · Corey Moen", "Projects")).toContain('<Layout title="Projects" description={intro}>');
    expect(replaceLiteral(ASTRO, "Work", "Projects")).toContain("<h1>Projects</h1>");
    expect(replaceLiteral(ASTRO, "Selected work.", "x")).toBe("missing");
    expect(replaceLiteral(`${ASTRO}<p title="Work · Corey Moen"></p>`, "Work · Corey Moen", "x")).toBe("ambiguous");
    expect(replaceLiteral(ASTRO, "Work · Corey Moen", 'Say "hi"')).toBe("unsafe");
    expect(replaceLiteral(ASTRO, "Work · Corey Moen", "a {b}")).toBe("unsafe");
  });
});

describe("a page's settings file", () => {
  it("is named after the page, inside Outboard's folder, and is the site's to ship", () => {
    expect(settingsFile("outboard", "/")).toBe("outboard/pages/index.json");
    expect(settingsFile("outboard", "/work/")).toBe("outboard/pages/work.json");
    expect(settingsFile("outboard", "/blog/hello.html")).toBe("outboard/pages/blog/hello.json");
    expect(settingsFile("outboard", "/a b")).toBeNull();
    expect(ownPath("outboard", "outboard/pages/work.json")).toBe(true);
    expect(keptPath("outboard", "outboard/pages/work.json")).toBe(false);
    expect(keptPath("outboard", "outboard/users.json")).toBe(true);
    expect(keptPath("outboard", "outboard/pages/notes.md")).toBe(true);
  });

  it("declares fields as a collection does, and says what's wrong with a bad one", () => {
    const ok = parsePageFile(JSON.stringify({ fields: { showNews: { type: "boolean", label: "Show latest news" }, hero: { type: "string", options: ["Rail", "Stacked"] } }, values: { showNews: true } }));
    expect(typeof ok).toBe("object");
    expect(parsePageFile("{")).toMatch(/JSON/i);
    expect(parsePageFile(JSON.stringify({ fields: { n: "nope" } }))).toMatch(/^fields\.n needs a type/);
  });
});

function plainSite(files: Record<string, string> = {}) {
  const store = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify(CONFIG), "index.html": HOME, ...files } });
  const { outboard } = testOutboard({ store, pagesDir: "", siteFetch: (async (input: RequestInfo | URL) => (new URL(String(input)).pathname === "/" ? new Response(HOME, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 }))) as typeof fetch });
  return { outboard, store };
}

function builtSite(files: Record<string, string> = {}, collections?: unknown) {
  const store = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, ...(collections ? { collections } : {}) }), "src/pages/work.astro": ASTRO, "public/favicon.svg": "<svg/>", ...files } });
  const pages: Record<string, string> = { "/": `<html><head><title>Home</title></head><body><a href="/work">Work</a><a href="/work/alpha">Alpha</a></body></html>`, "/work": BUILT_WORK, "/work/alpha": `<html><head><title>Alpha · Corey Moen</title><meta name="description" content="About alpha."></head><body></body></html>` };
  const { outboard } = testOutboard({ store, siteFetch: (async (input: RequestInfo | URL) => {
    const html = pages[new URL(String(input)).pathname.replace(/(.)\/$/, "$1")];
    return html ? new Response(html, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch });
  return { outboard, store };
}

describe("page settings on a plain HTML site", () => {
  it("opens any page with the four from its file, and saves them into its head as one commit", async () => {
    const { outboard, store } = plainSite();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=page:/");
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({ id: "page:/", itemKind: "entry", title: "Corey Moen & friends", file: "index.html", path: "/" });
    expect(open.body.doc.fields.map((f: EntryField) => [f.path, f.kind ?? "text", f.value])).toEqual([
      ["label", "text", ""],
      ["title", "text", "Corey Moen & friends"],
      ["description", "text", "A designer's site."],
      ["image", "image", ""],
    ]);
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=page:/", { version: open.body.version, doc: { kind: "json", fields: set(set(open.body.doc.fields, "label", "Home"), "description", "New words.") } });
    expect(saved.status).toBe(200);
    expect(saved.body.ask).toBeUndefined();
    expect(saved.body.title).toBe("Home");
    const html = decode(await store.read("main", "index.html"));
    expect(html).toContain('<meta name="outboard:label" content="Home" />');
    expect(html).toContain('<meta name="description" content="New words." />');
    // Stale: the version it opened is gone.
    const again = await cobie.json("PUT", "/outboard/api/entries?id=page:/", { version: open.body.version, doc: { kind: "json", fields: set(open.body.doc.fields, "title", "x") } });
    expect(again.status).toBe(409);
    const empty = await cobie.json("PUT", "/outboard/api/entries?id=page:/", { version: saved.body.version, doc: { kind: "json", fields: set(saved.body.doc.fields, "title", " ") } });
    expect(empty.status).toBe(400);
  });

  it("uploads a share picture into the site's files and hands back its address", async () => {
    const { outboard, store } = plainSite();
    const cobie = await signIn(outboard, "cobie@example.com");
    const up = await cobie.json("POST", "/outboard/api/page-image", { page: "/", type: "image/png", data: PNG_1PX });
    expect(up.status).toBe(201);
    expect(up.body.url).toMatch(/^\/images\/index-share-[0-9a-f]{8}\.png$/);
    expect(await store.read("main", up.body.url.slice(1))).not.toBeNull();
    const lie = await cobie.json("POST", "/outboard/api/page-image", { page: "/", type: "image/jpeg", data: PNG_1PX });
    expect(lie.status).toBe(415);
  });

  it("a commenter reads them and can't save", async () => {
    const { outboard } = plainSite();
    const bo = await signIn(outboard, "bo@example.com");
    const open = await bo.json("GET", "/outboard/api/entries?id=page:/");
    expect(open.body.readOnly).toMatch(/can comment/);
    const put = await bo.json("PUT", "/outboard/api/entries?id=page:/", { version: open.body.version, doc: { kind: "json", fields: open.body.doc.fields } });
    expect(put.status).toBe(403);
    expect((await bo.json("POST", "/outboard/api/page-image", { page: "/", type: "image/png", data: PNG_1PX })).status).toBe(403);
    expect((await bo.json("GET", "/outboard/api/entries?id=page:/nope")).status).toBe(404);
  });
});

describe("page settings on a built site", () => {
  it("saves a title its route file says, keeps a name in the settings file, and asks an agent for the rest", async () => {
    const { outboard, store } = builtSite();
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=page:/work");
    expect(open.body.doc.fields.map((f: EntryField) => f.value)).toEqual(["", "Work · Corey Moen", "Selected work.", ""]);
    let fields = set(open.body.doc.fields, "title", "Projects · Corey Moen");
    fields = set(fields, "label", "Work");
    fields = set(fields, "description", "Things I made.");
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=page:/work", { version: open.body.version, doc: { kind: "json", fields } });
    expect(saved.status).toBe(200);
    expect(decode(await store.read("main", "src/pages/work.astro"))).toContain('<Layout title="Projects · Corey Moen" description={intro}>');
    expect(JSON.parse(decode(await store.read("main", "outboard/pages/work.json")))).toEqual({ values: { label: "Work" } });
    expect(saved.body.ask).toBe(askText("/work", [{ key: "description", label: "Description", value: "Things I made." }], "outboard"));
    expect(saved.body.ask).toContain("set its description to “Things I made.”");
    // Until the site's build shows them, the editor shows what was saved.
    expect(saved.body.doc.fields.map((f: EntryField) => f.value)).toEqual(["Work", "Projects · Corey Moen", "Things I made.", ""]);
    // The lists call the page by the name its file gives it.
    const index = await cobie.json("GET", "/outboard/api/index");
    expect(index.body.pages.find((p: { id: string }) => p.id === "/work").title).toBe("Work");
  });

  it("shows the controls its settings file declares, and saves their values there, the rest of the file kept", async () => {
    const file = { $schema: "x", fields: { showNews: { type: "boolean", label: "Show latest news" }, hero: { type: "string", options: ["Rail", "Stacked"] } }, values: { showNews: true, hero: "Rail", description: "From the file." } };
    const { outboard, store } = builtSite({ "outboard/pages/work.json": JSON.stringify(file) });
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=page:/work");
    expect(open.body.file).toBe("outboard/pages/work.json");
    expect(field(open.body.doc.fields, "description").value).toBe("From the file.");
    expect(field(open.body.doc.fields, "showNews")).toMatchObject({ kind: "boolean", value: "true", label: "Show latest news", group: "Added for this page" });
    expect(field(open.body.doc.fields, "hero")).toMatchObject({ kind: "choice", options: ["Rail", "Stacked"] });
    const fields = set(set(set(open.body.doc.fields, "showNews", "false"), "hero", "Stacked"), "description", "Now in the file.");
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=page:/work", { version: open.body.version, doc: { kind: "json", fields } });
    expect(saved.status).toBe(200);
    expect(saved.body.ask).toBeUndefined();
    expect(JSON.parse(decode(await store.read("main", "outboard/pages/work.json")))).toEqual({ ...file, values: { showNews: false, hero: "Stacked", description: "Now in the file." } });
    const bad = await cobie.json("PUT", "/outboard/api/entries?id=page:/work", { version: saved.body.version, doc: { kind: "json", fields: set(saved.body.doc.fields, "hero", "Sideways") } });
    expect(bad.status).toBe(422);
  });

  it("a file that can't be read opens read-only, saying why", async () => {
    const { outboard } = builtSite({ "outboard/pages/work.json": "{ nope" });
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=page:/work");
    expect(open.body.readOnly).toMatch(/can’t be read/);
  });

  it("opens a page's content with its settings first, and saves both in one commit", async () => {
    const { outboard, store } = builtSite({ "src/content/projects/alpha.md": "---\ntitle: Alpha\ndescription: About alpha.\n---\nBody.\n", "outboard/pages/work/alpha.json": JSON.stringify({ fields: { wide: "boolean" }, values: { wide: false } }) }, { projects: { path: "src/content/projects", route: "/work/:slug" } });
    const cobie = await signIn(outboard, "cobie@example.com");
    const open = await cobie.json("GET", "/outboard/api/entries?id=projects/alpha");
    expect(open.status).toBe(200);
    // Its own title and description aren't asked twice; a share picture and its name are the page's.
    expect(open.body.doc.fields.map((f: EntryField) => [f.path, f.group ?? ""])).toEqual([
      ["@page/label", "Page settings"],
      ["@page/image", "Page settings"],
      ["@page/wide", "Added for this page"],
      ["title", "Content"],
      ["description", ""],
    ]);
    const before = store.commits.length;
    const fields = set(set(set(open.body.doc.fields, "@page/wide", "true"), "@page/label", "Alpha case study"), "title", "Alpha, renamed");
    const saved = await cobie.json("PUT", "/outboard/api/entries?id=projects/alpha", { version: open.body.version, doc: { ...open.body.doc, fields } });
    expect(saved.status).toBe(200);
    expect(store.commits.length).toBe(before + 1);
    expect(decode(await store.read("main", "src/content/projects/alpha.md"))).toContain("title: Alpha, renamed");
    expect(JSON.parse(decode(await store.read("main", "outboard/pages/work/alpha.json"))).values).toEqual({ wide: true, label: "Alpha case study" });
    expect(field(saved.body.doc.fields, "@page/wide").value).toBe("true");
    // The settings alone: the entry's file isn't written again.
    const only = await cobie.json("PUT", "/outboard/api/entries?id=projects/alpha", { version: saved.body.version, doc: { ...saved.body.doc, fields: set(saved.body.doc.fields, "@page/wide", "false") } });
    expect(only.status).toBe(200);
    expect(store.commits[store.commits.length - 1]!.paths).toEqual(["outboard/pages/work/alpha.json"]);
  });
});
