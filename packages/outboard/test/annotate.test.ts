import { describe, expect, it } from "vitest";
import { annotateAstro } from "../src/astro/annotate.js";

const page = `---
import Hero from "../components/Hero.astro";
const items = [1, 2];
---
<html lang="en">
  <body>
    <!-- <div>not a tag</div> -->
    <section class="hero" data-x={items.length > 1 ? "a" : "b"}>
      <h1>Title</h1>
      <Hero title="x" />
      {items.map((n) => <li>{n}</li>)}
      <img src="/a.png" alt="" />
    </section>
    <script>const t = "<div>";</script>
  </body>
</html>
`;

describe("annotateAstro", () => {
  const out = annotateAstro(page, "src/pages/index.astro");

  it("marks plain elements with file:line:column", () => {
    expect(out).toContain('<section data-outboard-src="src/pages/index.astro:8:5" class="hero"');
    expect(out).toContain('<h1 data-outboard-src="src/pages/index.astro:9:7">Title</h1>');
    expect(out).toContain('<li data-outboard-src="src/pages/index.astro:11:25">');
    expect(out).toContain('<img data-outboard-src="src/pages/index.astro:12:7" src="/a.png" alt="" />');
  });

  it("leaves frontmatter, components, comments, script bodies and document tags alone", () => {
    expect(out.startsWith(page.slice(0, page.indexOf("<html")))).toBe(true);
    expect(out).toContain('<Hero title="x" />');
    expect(out).toContain("<!-- <div>not a tag</div> -->");
    expect(out).toContain('<script>const t = "<div>";</script>');
    expect(out).toContain('<html lang="en">');
    expect(out).toContain("<body>");
  });

  it("only inserts attributes", () => {
    expect(out.replace(/ data-outboard-src="[^"]*"/g, "")).toBe(page);
  });

  it("is idempotent", () => {
    expect(annotateAstro(out, "src/pages/index.astro")).toBe(out);
  });
});
