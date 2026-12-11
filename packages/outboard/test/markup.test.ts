// HTML as text: source annotation for static pages and Astro
// templates, and the words of one element found and changed in its file.

import { describe, expect, it } from "vitest";
import { annotateSource, findText, pageBlocks, pageWordChanges, parseSource, replaceText, textElements } from "../src/server/markup.js";

const PAGE = `<!doctype html>
<html>
<head><title>Hearth &amp; Crumb</title><style>p{}</style></head>
<body>
  <H1 class="hero">Bread worth getting up early for.</H1>
  <p>Visit <a href="/visit">our shop</a> today.</p>
  <p>
    Naturally leavened loaves, baked
    through the night.
  </p>
  <button>Order&nbsp;a cake</button>
  <li>Sourdough</li><li>Sourdough</li>
  <script>const s = "<p>not a page element</p>";</script>
  <!-- <p>a comment</p> -->
</body>
</html>`;

describe("annotateSource", () => {
  it("names each element's file, line and column, and nothing else changes", () => {
    const out = annotateSource(PAGE, "site/index.html");
    expect(out).toContain('<H1 data-outboard-src="site/index.html:5:3" class="hero">');
    expect(out).toContain('<a data-outboard-src="site/index.html:6:12" href="/visit">');
    expect(out).toContain('<button data-outboard-src="site/index.html:11:3">');
    // Head, scripts, comments and their bodies are left as they were.
    expect(out).toContain("<head><title>Hearth &amp; Crumb</title><style>p{}</style></head>");
    expect(out).toContain('<script>const s = "<p>not a page element</p>";</script>');
    expect(out).toContain("<!-- <p>a comment</p> -->");
    expect(out.replace(/ data-outboard-src="[^"]*"/g, "")).toBe(PAGE);
    expect(annotateSource(out, "site/index.html")).toBe(out);
  });

  it("reads Astro templates as before: frontmatter skipped, components left alone, braces inside tags", () => {
    const astro = `---\nconst a = "<p>x</p>";\n---\n<Layout><p class={a ? "b>" : "c"}>Hi</p></Layout>`;
    expect(annotateSource(astro, "src/x.astro", { astro: true })).toBe(`---\nconst a = "<p>x</p>";\n---\n<Layout><p data-outboard-src="src/x.astro:4:9" class={a ? "b>" : "c"}>Hi</p></Layout>`);
  });
});

describe("textElements and findText", () => {
  it("lists elements of words alone, decoded and collapsed, with where they sit", () => {
    const words = textElements(PAGE).map((e) => [e.tag, e.line, e.column, e.text]);
    expect(words).toEqual([
      ["h1", 5, 3, "Bread worth getting up early for."],
      ["a", 6, 12, "our shop"],
      ["p", 7, 3, "Naturally leavened loaves, baked through the night."],
      ["button", 11, 3, "Order a cake"],
      ["li", 12, 3, "Sourdough"],
      ["li", 12, 21, "Sourdough"],
    ]);
  });

  it("finds by place when it still shows the words, else by words that appear once", () => {
    expect(findText(PAGE, "Order a cake")).toMatchObject({ found: { tag: "button", line: 11 } });
    expect(findText(PAGE, "Sourdough", { line: 12, column: 21 })).toMatchObject({ found: { column: 21 } });
    expect(findText(PAGE, "Sourdough")).toEqual({ error: "ambiguous" });
    // A place that moved (a line added above) still finds unique words.
    expect(findText(PAGE, "Order a cake", { line: 40, column: 1 })).toMatchObject({ found: { line: 11 } });
    expect(findText(PAGE, "Visit our shop today.")).toEqual({ error: "missing" });
  });
});

describe("preformatted text", () => {
  const page = `<body>\n<pre>npm install\n  npm run dev</pre>\n<pre><code>const a = 1;\n  const b = 2;</code></pre>\n<p>npm install npm run dev</p>\n<code>inline</code>\n</body>`;

  it("is never an element whose words are edited, nor is anything inside it", () => {
    expect(textElements(page).map((e) => [e.tag, e.text])).toEqual([["p", "npm install npm run dev"], ["code", "inline"]]);
    // The same words in a pre and a paragraph: only the paragraph is found, and the pre keeps its lines.
    const found = findText(page, "npm install npm run dev");
    expect("found" in found && found.found.tag).toBe("p");
    expect(replaceText(page, "found" in found ? found.found : (undefined as never), "pnpm dev")).toContain("<pre>npm install\n  npm run dev</pre>");
    expect(findText(page, "const a = 1; const b = 2;")).toEqual({ error: "missing" });
    // A pre still gets its source position, so a comment or an agent can name it.
    expect(annotateSource(page, "index.html")).toContain('<pre data-outboard-src="index.html:2:1">');
  });
});

describe("replaceText", () => {
  it("changes only the words, keeping the indentation, and escapes them", () => {
    const found = findText(PAGE, "Naturally leavened loaves, baked through the night.");
    if (!("found" in found)) throw new Error("not found");
    const out = replaceText(PAGE, found.found, "Slow loaves <baked> by 7am & warm.");
    expect(out).toContain("  <p>\n    Slow loaves &lt;baked&gt; by 7am &amp; warm.\n  </p>");
    expect(out.split("\n").length).toBe(PAGE.split("\n").length - 1);
    expect(findText(out, "Slow loaves <baked> by 7am & warm.")).toMatchObject({ found: { tag: "p" } });
  });

  it("parses data-outboard-src from the right", () => {
    expect(parseSource("site/a:b.html:12:5")).toEqual({ file: "site/a:b.html", line: 12, column: 5 });
    expect(parseSource("nope")).toBeNull();
  });
});

describe("pageBlocks and pageWordChanges", () => {
  it("reads a page's words block by block, in reading order", () => {
    const html = `<html><head><title>Hearth &amp; Crumb</title><meta name="description" content="A bakery on Alder Street."></head>
<body><nav><a href="/">Home</a><a href="/about">Our story</a></nav>
<div class="eyebrow"><span>ALDER STREET</span> · SINCE 2014</div>
<h1>Bread worth <em>getting up</em> for.</h1>
<p>Visit <a href="/visit">our shop</a> today.<br>Open at 7.</p>
<ul><li>Sourdough</li><li><a href="/rye">Rye</a></li></ul>
<button>Order a cake</button><script>document.write("<p>no</p>")</script></body></html>`;
    expect(pageBlocks(html)).toEqual([
      { label: "Page title", text: "Hearth & Crumb" },
      { label: "Page description", text: "A bakery on Alder Street." },
      { label: "Link", text: "Home" },
      { label: "Link", text: "Our story" },
      { label: "Text", text: "ALDER STREET · SINCE 2014" },
      { label: "Heading", text: "Bread worth getting up for." },
      { label: "Paragraph", text: "Visit our shop today. Open at 7." },
      { label: "List item", text: "Sourdough" },
      { label: "List item", text: "Rye" },
      { label: "Button", text: "Order a cake" },
    ]);
  });

  it("says what changed in words, and whether the markup changed too", () => {
    const before = `<title>Home</title><h1>Bread worth getting up for.</h1><p>Open at 7.</p><li>Sourdough</li>`;
    const words = `<title>Home · Hearth</title><h1>Bread worth waking for.</h1><p>Open at 7.</p><li>Sourdough</li><li>Rye</li>`;
    expect(pageWordChanges(before, words)).toEqual({
      items: [
        { label: "Page title", change: "changed", before: "Home", after: "Home · Hearth" },
        { label: "Heading", change: "changed", before: "Bread worth getting up for.", after: "Bread worth waking for." },
        { label: "List item", change: "added", after: "Rye" },
      ],
      markup: true,
    });
    // Only words: no markup change.
    expect(pageWordChanges(before, before.replace("Open at 7.", "Open at 6.")).markup).toBe(false);
    expect(pageWordChanges(before, before.replace("Open at 7.", "Open at 6.")).items).toEqual([{ label: "Paragraph", change: "changed", before: "Open at 7.", after: "Open at 6." }]);
    // A class changed: markup, no words.
    expect(pageWordChanges(before, before.replace("<p>", '<p class="x">'))).toEqual({ items: [], markup: true });
    // A new page: its words, added.
    expect(pageWordChanges(null, "<h1>Careers</h1>").items).toEqual([{ label: "Heading", change: "added", after: "Careers" }]);
  });
});

describe("words in a component's JSX", () => {
  const TSX = `export default function Page({ n }: { n: number }) {
  const few = n < 3;
  const list = new Array<string>();
  return (
    <main className={few ? "a" : "b"}>
      <h1>Plans for every team</h1>
      <p>{n} plans</p>
      <p>Cancel anytime &mdash; no fees.</p>
    </main>
  );
}
`;
  it("finds words a JSX element holds, never an expression, and escapes braces in the new words", () => {
    const opts = { astro: true };
    expect(textElements(TSX, opts).map((e) => [e.tag, e.line, e.column, e.text])).toEqual([
      ["h1", 6, 7, "Plans for every team"],
      ["p", 8, 7, "Cancel anytime — no fees."],
    ]);
    const found = findText(TSX, "Plans for every team", { line: 6, column: 7 }, opts);
    if (!("found" in found)) throw new Error("not found");
    expect(replaceText(TSX, found.found, "Plans {for} <every> team", opts)).toContain("<h1>Plans &#123;for&#125; &lt;every&gt; team</h1>");
  });
});

describe("soft returns", () => {
  it("writes a newline as a <br>, as the element already writes one, and reads it back", () => {
    const html = `<h1>One workspace, no copies</h1>`;
    const found = findText(html, "One workspace, no copies");
    if (!("found" in found)) throw new Error("not found");
    const out = replaceText(html, found.found, "One workspace,\nno copies");
    expect(out).toBe(`<h1>One workspace,<br>no copies</h1>`);
    const again = findText(out, "One workspace, no copies");
    if (!("found" in again)) throw new Error("not found again");
    expect(again.found.lines).toBe("One workspace,\nno copies");
    expect(replaceText(`<p>a<br/>b</p>`, textElements(`<p>a<br/>b</p>`)[0]!, "a\nb\nc")).toBe(`<p>a<br/>b<br/>c</p>`);
    expect(replaceText(html, found.found, "x\ny", { astro: true })).toBe(`<h1>x<br />y</h1>`);
  });
});
