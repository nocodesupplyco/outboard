// Edit mode on a site without a corpus: a page's words change in the
// page's own file, on the active release, as the person.

import { describe, expect, it } from "vitest";
import { seededStore, signIn, testOutboard } from "./helpers.js";

const HOME = `<html><body>
  <h1>Bread worth getting up early for.</h1>
  <li>Sourdough</li>
  <li>Sourdough</li>
  <p>Visit <a href="/visit">our shop</a>.</p>
</body></html>`;

function site() {
  const store = seededStore();
  store.put("main", "www/index.html", HOME);
  store.put("main", "www/about.html", "<p>We bake.</p>");
  const { outboard } = testOutboard({ store, pagesDir: "www" });
  return { outboard, store };
}
const read = async (store: ReturnType<typeof seededStore>, branch: string, path: string) => new TextDecoder().decode((await store.read(branch, path))!);

describe("PATCH /outboard/api/text", () => {
  it("changes an element's words in the page's file, found from the path or the source position", async () => {
    const { outboard, store } = site();
    const ana = await signIn(outboard, "ana@example.com");
    const saved = await ana.json("PATCH", "/outboard/api/text", { page: "/about", before: "We bake.", after: "We bake every night." });
    expect(saved.body).toEqual({ ok: true, file: "www/about.html", line: 1 });
    expect(await read(store, "main", "www/about.html")).toBe("<p>We bake every night.</p>");
    // Words that appear twice need the place the page was served with.
    const twice = await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "Sourdough", after: "Rye" });
    expect(twice.status).toBe(409);
    expect(twice.body.error).toMatch(/more than once/);
    const placed = await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "Sourdough", after: "Rye", src: "www/index.html:4:3" });
    expect(placed.body).toMatchObject({ ok: true, line: 4 });
    expect(await read(store, "main", "www/index.html")).toContain("<li>Sourdough</li>\n  <li>Rye</li>");
  });

  it("says why it can't: words with markup inside, empty words, a role that only comments", async () => {
    const { outboard } = site();
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "Visit our shop.", after: "x" })).status).toBe(404);
    expect((await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "Rye", after: "" })).status).toBe(400);
    expect((await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "x", after: "y", src: "../etc/passwd.html:1:1" })).status).toBe(404);
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("PATCH", "/outboard/api/text", { page: "/about", before: "We bake.", after: "Hi" })).status).toBe(403);
  });

  it("lands on the active release", async () => {
    const { outboard, store } = site();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    await cobie.json("PATCH", "/outboard/api/text", { page: "/about.html", before: "We bake.", after: "We bake in spring." });
    expect(await read(store, "outboard/spring", "www/about.html")).toBe("<p>We bake in spring.</p>");
    expect(await read(store, "main", "www/about.html")).toBe("<p>We bake.</p>");
  });
});

describe("words hard-coded in a component", () => {
  it("changes them in the component's file, by the position the page was rendered with", async () => {
    const { outboard, store } = site();
    store.put("main", "app/page.tsx", `export default function Page() {\n  return <main><h1>Plans for every team</h1><p>{n} plans</p></main>;\n}\n`);
    const ana = await signIn(outboard, "ana@example.com");
    const saved = await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "Plans for every team", after: "Plans for {every} team", src: "app/page.tsx:2:16" });
    expect(saved.body).toEqual({ ok: true, file: "app/page.tsx", line: 2 });
    expect(await read(store, "main", "app/page.tsx")).toContain("<h1>Plans for &#123;every&#125; team</h1><p>{n} plans</p>");
    // An expression is the code's, not words to change.
    expect((await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "3 plans", after: "x", src: "app/page.tsx:2:44" })).status).toBe(404);
  });
});

describe("a built page, which carries no source position", () => {
  const RAIL = `---\nimport Card from "@/components/Card.astro";\nconst intro = "Hello";\n---\n<main>\n  <h1>\n    Every<br />project,<br />post &amp; talk,<br />to scale.\n  </h1>\n  <p>{intro}</p>\n  <Card />\n</main>\n`;
  const built = () => {
    const s = site();
    s.store.put("main", "src/pages/redesign/rail.astro", RAIL);
    s.store.put("main", "src/pages/index.astro", `<h1>Home</h1>\n<a>Read more</a>\n`);
    s.store.put("main", "src/components/Card.astro", `<article><h2>Selected work</h2><a>Read more</a></article>\n`);
    s.store.put("main", "src/components/Foot.astro", `<footer><p>Read more</p><span>Selected work</span></footer>\n`);
    s.store.put("main", "reference/export/rail.html", `<h1>Every project, post &amp; talk, to scale.</h1><h2>Selected work</h2>`);
    return s;
  };

  it("finds the words in the page's route file, line breaks and all", async () => {
    const { outboard, store } = built();
    const ana = await signIn(outboard, "ana@example.com");
    const saved = await ana.json("PATCH", "/outboard/api/text", { page: "/redesign/rail", before: "Every project, post & talk, to scale.", after: "Every\nproject,\npost & talk,\nto scale….", tag: "h1" });
    expect(saved.body).toEqual({ ok: true, file: "src/pages/redesign/rail.astro", line: 6 });
    expect(await read(store, "main", "src/pages/redesign/rail.astro")).toContain("    Every<br />project,<br />post &amp; talk,<br />to scale….\n  </h1>");
    expect(await read(store, "main", "reference/export/rail.html")).toContain("to scale.</h1>");
    const home = await ana.json("PATCH", "/outboard/api/text", { page: "/", before: "Home", after: "Welcome", tag: "h1" });
    expect(home.body).toMatchObject({ ok: true, file: "src/pages/index.astro" });
  });

  it("finds words in a component, when one element in the site's templates shows them", async () => {
    const { outboard, store } = built();
    const ana = await signIn(outboard, "ana@example.com");
    // Two elements show these words; the tag the page showed them in settles it.
    const saved = await ana.json("PATCH", "/outboard/api/text", { page: "/redesign/rail", before: "Selected work", after: "Recent work", tag: "h2" });
    expect(saved.body).toEqual({ ok: true, file: "src/components/Card.astro", line: 1 });
    expect(await read(store, "main", "src/components/Foot.astro")).toContain("<span>Selected work</span>");
    // Still two with that tag: nothing is guessed.
    const twice = await ana.json("PATCH", "/outboard/api/text", { page: "/redesign/rail", before: "Read more", after: "More", tag: "a" });
    expect(twice.status).toBe(409);
    // Words an expression writes are in no file.
    expect((await ana.json("PATCH", "/outboard/api/text", { page: "/redesign/rail", before: "Hello", after: "Hi", tag: "p" })).status).toBe(404);
  });
});

describe("a static site's release view", () => {
  it("reads a page's changed words as content, and the page as code only when its markup changed", async () => {
    const { outboard, store } = site();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    await cobie.json("PATCH", "/outboard/api/text", { page: "/", before: "Bread worth getting up early for.", after: "Bread worth waking for." });
    const words = (await cobie.json("GET", "/outboard/api/releases/spring/changes")).body;
    expect(words.content).toEqual([
      expect.objectContaining({ file: "www/index.html", title: "Home", kind: "page", path: "/", status: "modified", items: [{ label: "Heading", change: "changed", before: "Bread worth getting up early for.", after: "Bread worth waking for." }], by: ["Cobie Moss"] }),
    ]);
    expect(words.code).toEqual([]);
    // A new section is markup too.
    const html = await read(store, "outboard/spring", "www/about.html");
    await store.commit("outboard/spring", [{ path: "www/about.html", content: new TextEncoder().encode(`${html}<section class="team"><h2>Our bakers</h2></section>`) }], "Team section (#1)", { name: "Claude", email: "claude@outboard.local" });
    const both = (await cobie.json("GET", "/outboard/api/releases/spring/changes")).body;
    expect(both.content.find((c: { file: string }) => c.file === "www/about.html").items).toEqual([{ label: "Heading", change: "added", after: "Our bakers" }]);
    expect(both.code).toEqual([expect.objectContaining({ file: "www/about.html", label: "About", group: "page", threads: [1] })]);
  });
});

describe("two saves at once, and a page that isn't UTF-8", () => {
  it("keeps both edits to one file made in the same moment", async () => {
    const { outboard, store } = site();
    store.put("main", "www/two.html", "<h1>Bread worth getting up early for.</h1>\n<p>Open daily.</p>");
    const ana = await signIn(outboard, "ana@example.com");
    const [a, b] = await Promise.all([
      ana.json("PATCH", "/outboard/api/text", { page: "/two", before: "Bread worth getting up early for.", after: "Bread worth the walk." }),
      ana.json("PATCH", "/outboard/api/text", { page: "/two", before: "Open daily.", after: "Come by." }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const text = await read(store, "main", "www/two.html");
    expect(text).toContain("Bread worth the walk.");
    expect(text).toContain("Come by.");
  });
  it("refuses a file in another encoding rather than damage it", async () => {
    const { outboard, store } = site();
    store.put("main", "www/latin.html", new Uint8Array([...new TextEncoder().encode("<p>Open daily</p><p>caf"), 0xe9, ...new TextEncoder().encode("</p>")]) as never);
    const ana = await signIn(outboard, "ana@example.com");
    const before = await store.read("main", "www/latin.html");
    const saved = await ana.json("PATCH", "/outboard/api/text", { page: "/latin", before: "Open daily", after: "Open late" });
    expect(saved.status).toBe(415);
    expect(await store.read("main", "www/latin.html")).toEqual(before);
  });
});
