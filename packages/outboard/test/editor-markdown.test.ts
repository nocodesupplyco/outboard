// The editor's Markdown: every page of the fixtures read and written
// back unchanged, and edited blocks written as Outboard Data writes them.

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pageToDocument } from "@nocodesupplyco/outboard-data/document";
import { parseMarkdownEntry } from "@nocodesupplyco/outboard-data";
import { parseInline, parseMarkdown, roundTrip, serializeInline, serializeMarkdown } from "../src/overlay/editor/markdown.js";
import { imageOf } from "../src/overlay/editor/dom.js";
import { type Block, setType, toggleMark, caret } from "../src/overlay/editor/model.js";

const FIX = fileURLToPath(new URL("../../../fixtures", import.meta.url));

function pageBodies(): [string, string][] {
  const out: [string, string][] = [];
  const dir = join(FIX, "corpus/pages");
  for (const name of readdirSync(dir)) {
    const file = join(dir, name, "content.json");
    if (!existsSync(file)) continue;
    const doc = JSON.parse(readFileSync(file, "utf8"));
    out.push([name, pageToDocument(doc).body]);
  }
  return out;
}

function markdownEntries(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md")) out.push([p.slice(FIX.length), parseMarkdownEntry(readFileSync(p, "utf8")).body]);
    }
  };
  walk(FIX);
  return out;
}

describe("round trip", () => {
  it.each(pageBodies())("page %s comes back byte for byte", (_n, body) => {
    expect(roundTrip(body)).toBe(body);
  });
  it.each(markdownEntries())("markdown %s comes back byte for byte", (_n, body) => {
    expect(roundTrip(body)).toBe(body);
  });
  it("covers what a page holds", () => {
    expect(pageBodies().length).toBeGreaterThan(5);
  });
});

describe("edited blocks written fresh", () => {
  it.each(pageBodies())("page %s: every block rewritten reads back the same", (_n, body) => {
    const { blocks } = parseMarkdown(body);
    const fresh = blocks.map(({ origin: _o, ...b }) => b as Block);
    const written = serializeMarkdown(fresh);
    const again = parseMarkdown(written).blocks.map(({ origin: _o, key: _k, ...b }) => b);
    expect(again).toEqual(fresh.map(({ key: _k, ...b }) => b));
  });

  it("changes only the edited block, gaps kept", () => {
    const md = "## One\n\nA *first* paragraph.\n\n\n- a\n- b\n\nLast.\n";
    const p = parseMarkdown(md);
    const blocks = toggleMark(p.blocks, { anchor: { b: 4, o: 0 }, focus: { b: 4, o: 4 } }, "strong");
    expect(serializeMarkdown(blocks, p.source)).toBe("## One\n\nA *first* paragraph.\n\n\n- a\n- b\n\n**Last**.\n");
  });

  it("reads a button line as a button, and writes it back in Outboard's CTA convention", () => {
    const md = "Intro.\n\n→ [Explore *pricing*](page.pricing) {secondary}\n\n→ [Start free](/signup)\n";
    const p = parseMarkdown(md);
    expect(p.blocks.map((b) => [b.type, b.text, b.target, b.intent])).toEqual([
      ["p", undefined, undefined, undefined],
      ["button", "Explore pricing", "page.pricing", "secondary"],
      ["button", "Start free", "/signup", "primary-convert"],
    ]);
    const blocks = p.blocks.slice();
    blocks[1] = { ...blocks[1]!, origin: undefined, text: "See [all] plans", intent: "learn" } as Block;
    blocks[2] = { ...blocks[2]!, origin: undefined, intent: "contact", target: "" } as Block;
    expect(serializeMarkdown(blocks, p.source)).toBe("Intro.\n\n→ [See \\[all\\] plans](page.pricing) {learn}\n\n→ [Start free](#) {contact}\n");
  });

  it("writes a turned list with Outboard's markers", () => {
    const p = parseMarkdown("one\n\ntwo\n");
    const blocks = setType(p.blocks, { anchor: caret({ b: 0, o: 0 }).anchor, focus: { b: 1, o: 0 } }, { type: "li", list: "number" });
    expect(serializeMarkdown(blocks, p.source)).toBe("1. one\n2. two\n");
  });

  it("nests by the parent marker's width", () => {
    const p = parseMarkdown("1. a\n   - b\n     - c\n2. d\n");
    expect(p.blocks.map((b) => b.level)).toEqual([0, 1, 2, 0]);
    const fresh = p.blocks.map(({ origin: _o, ...b }) => b as Block);
    expect(serializeMarkdown(fresh)).toBe("1. a\n   - b\n     - c\n2. d\n");
  });

  it("keeps tables, images, an embed it can't read and HTML raw", () => {
    const md = "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n![Alt](asset.x)\n\n```embed Video\nnot json\n```\n\n<div>hi</div>\n";
    const p = parseMarkdown(md);
    expect(p.blocks.map((b) => [b.type, b.label])).toEqual([["raw", "Table"], ["raw", "Image"], ["raw", "Embed"], ["raw", "HTML"]]);
    expect(serializeMarkdown(p.blocks.map(({ origin: _o, ...b }) => b as Block))).toBe(md);
  });

  it("reads an embed as the site's component and its props, and writes it as Outboard Data does", () => {
    const md = '```embed pricing-card\n{\n  "plan": "pro",\n  "seats": 5\n}\n```\n\n```embed spacer\n```\n';
    const p = parseMarkdown(md);
    expect(p.blocks.map((b) => [b.type, b.component, b.props])).toEqual([["embed", "pricing-card", { plan: "pro", seats: 5 }], ["embed", "spacer", {}]]);
    // Untouched, as written; edited, in Outboard Data's serializer's shape.
    expect(serializeMarkdown(p.blocks, p.source)).toBe(md);
    const edited = p.blocks.map(({ origin: _o, ...b }) => (b.component === "pricing-card" ? { ...b, props: { plan: "team" } } : b) as Block);
    expect(serializeMarkdown(edited)).toBe('```embed pricing-card\n{\n  "plan": "team"\n}\n```\n\n```embed spacer\n```\n');
  });
});

describe("inline", () => {
  it("reads marks, links and escapes", () => {
    expect(parseInline("a **b *c*** [d](page.x) \\*e\\* `f`")).toEqual([
      { text: "a " },
      { text: "b ", marks: ["strong"] },
      { text: "c", marks: ["em", "strong"] },
      { text: " " },
      { text: "d", href: "page.x" },
      { text: " *e* " },
      { text: "f", marks: ["code"] },
    ]);
  });
  it("reads Outboard's adjacent strong runs", () => {
    expect(parseInline("**a*****b***")).toEqual([{ text: "a", marks: ["strong"] }, { text: "b", marks: ["em", "strong"] }]);
  });
  it("leaves unclosed delimiters and intraword underscores alone", () => {
    expect(parseInline("2 * 3 and snake_case_name and **open")).toEqual([{ text: "2 * 3 and snake_case_name and **open" }]);
  });
  it("writes marks hugging words", () => {
    expect(serializeInline([{ text: "go " }, { text: " now ", marks: ["strong"] }, { text: "x*y", href: "https://a.b" }])).toBe("go  **now** [x\\*y](https://a.b)");
  });
});

describe("what is written reads back as what was typed", () => {
  const fresh = (b: Omit<Block, "key">): Block => ({ key: "k", ...b });
  /** A block written fresh, then read back. */
  const again = (b: Omit<Block, "key">) => parseMarkdown(serializeMarkdown([fresh(b)])).blocks.map(({ key: _k, origin: _o, ...r }) => r);
  const text = (t: string) => ({ type: "p" as const, runs: [{ text: t }] });

  it.each([
    ["a year", "2024. A year"],
    ["a dash line after text", "Foo\n---"],
    ["equals after text", "Foo\n==="],
    ["a lone rule", "---"],
    ["a tilde fence", "~~~ wave"],
    ["a backtick fence", "``` x"],
    ["a pipe", "| not a table"],
    ["a tag", "<b>not HTML</b>"],
    ["a directive", ":::note"],
    ["a list marker on a later line", "first\n- not an item"],
    ["a heading marker", "# not a heading"],
    ["a deeper heading marker", "### not a heading"],
  ])("keeps %s a paragraph", (_, t) => {
    expect(again(text(t))).toEqual([text(t)]);
  });

  it("writes a year's delimiter escaped, not the digit", () => {
    expect(serializeMarkdown([fresh(text("2024. A year"))])).toBe("2024\\. A year\n");
  });

  it("keeps a quote line that looks like a list, and a list item's later lines", () => {
    expect(again({ type: "quote", runs: [{ text: "Stay hungry\n- Steve" }] })).toEqual([{ type: "quote", runs: [{ text: "Stay hungry\n- Steve" }] }]);
    expect(again({ type: "li", list: "bullet", level: 0, runs: [{ text: "one\n- two" }] })).toEqual([{ type: "li", list: "bullet", level: 0, runs: [{ text: "one\n- two" }] }]);
  });

  it("keeps a heading's closing #", () => {
    expect(again({ type: "h", level: 2, runs: [{ text: "Rank #" }] })).toEqual([{ type: "h", level: 2, runs: [{ text: "Rank #" }] }]);
  });

  it("writes nothing for an empty quote", () => {
    expect(serializeMarkdown([fresh(text("a")), fresh({ type: "quote", runs: [] })])).toBe("a\n");
  });

  it("reads a backslash hard break as a line break", () => {
    expect(parseMarkdown("Line one\\\nLine two\n").blocks[0]!.runs).toEqual([{ text: "Line one\nLine two" }]);
  });
});

describe("lists holding more than lines", () => {
  const edited = (md: string, i: number) => {
    const p = parseMarkdown(md);
    return serializeMarkdown(p.blocks.map((b, j) => (j === i ? (({ origin: _o, ...r }) => r as Block)(b) : b)), p.source);
  };
  it("keeps a list with code or a paragraph under an item as written, whole", () => {
    for (const md of ["1. Install:\n\n   ```sh\n   npm i\n   ```\n\n2. Run it\n\nAfter.\n", "- Item\n\n  More about the item.\n\n- Next\n\nAfter.\n", "- a\n  ```\n  x\n  ```\n- b\n\nAfter.\n"]) {
      const p = parseMarkdown(md);
      expect(p.blocks.map((b) => b.type)).toEqual(["raw", "p"]);
      expect(p.blocks[0]!.label).toBe("List");
      expect(edited(md, 1)).toBe(md);
    }
  });
  it("reads a change of marker as two lists, so an edit elsewhere leaves them alone", () => {
    const md = "- a\n1. b\n\nEnd\n";
    expect(parseMarkdown(md).blocks.map((b) => b.list ?? b.type)).toEqual(["bullet", "number", "p"]);
    expect(edited(md, 2)).toBe(md);
  });
});

describe("a body written in HTML", () => {
  const body = [
    `<p>I've been sitting with <a href="https://example.com/a?b=1&amp;c=2" target="_blank">this tweet</a> for a <em>few</em> days.</p>`,
    "",
    "<h2>The record &amp; the rest</h2>",
    "",
    "<p>One<br>two&nbsp;three</p>",
    "<ul>",
    "  <li>First</li>",
    "  <li>Second <strong>bold</strong><ol><li>Inner</li></ol></li>",
    "</ul>",
    "",
    `<figure class="w-richtext-figure-type-image"><div><img src="a.png" loading="lazy"></div></figure>`,
    "",
    "<blockquote><p>Quoted</p></blockquote>",
    "",
  ].join("\n");

  it("reads plain elements as blocks and keeps the rest raw", () => {
    const { blocks, source } = parseMarkdown(body);
    expect(blocks.map((b) => b.type)).toEqual(["p", "h", "p", "li", "li", "li", "raw", "quote"]);
    expect(blocks[0]!.runs).toEqual([
      { text: "I've been sitting with " },
      { text: "this tweet", href: "https://example.com/a?b=1&c=2" },
      { text: " for a " },
      { text: "few", marks: ["em"] },
      { text: " days." },
    ]);
    expect(blocks[1]).toMatchObject({ level: 2, runs: [{ text: "The record & the rest" }] });
    expect(blocks[2]!.runs).toEqual([{ text: "One\ntwo\u00a0three" }]);
    expect(blocks.slice(3, 6).map((b) => [b.list, b.level])).toEqual([["bullet", 0], ["bullet", 0], ["number", 1]]);
    expect(blocks[6]!.label).toBe("Image");
    expect(source.html).toBe(true);
  });

  it("comes back unchanged when nothing was edited", () => {
    expect(roundTrip(body)).toBe(body);
  });

  it("writes an edited block as HTML and leaves the others as they were", () => {
    const { blocks, source } = parseMarkdown(body);
    const edited: Block[] = blocks.map((b, i) => (i === 0 ? { ...b, runs: [...b.runs, { text: " <More> & more" }], origin: undefined } : b));
    edited.splice(2, 0, { key: "new", type: "p", runs: [{ text: "Added" }] }, { key: "li", type: "li", list: "bullet", level: 0, runs: [{ text: "Item" }] });
    const out = serializeMarkdown(edited, source);
    expect(out).toBe(
      body
        .replace("days.</p>", "days. &lt;More&gt; &amp; more</p>")
        .replace("<p>One<br>", "<p>Added</p>\n\n<ul>\n<li>Item</li>\n</ul>\n\n<p>One<br>"),
    );
    expect(roundTrip(out)).toBe(out);
    expect(parseMarkdown(out).blocks.map((b) => b.type)).toEqual(["p", "h", "p", "li", "p", "li", "li", "li", "raw", "quote"]);
  });

  it("stays Markdown when the body is Markdown with a little HTML", () => {
    const md = "# Title\n\nWords here.\n\nMore words.\n\n<p>One aside</p>\n";
    const { blocks, source } = parseMarkdown(md);
    expect(source.html).toBeUndefined();
    const out = serializeMarkdown([...blocks, { key: "n", type: "p", runs: [{ text: "New" }] }], source);
    expect(out).toBe("# Title\n\nWords here.\n\nMore words.\n\n<p>One aside</p>\n\nNew\n");
  });

  it("keeps HTML it can't hold as written", () => {
    for (const html of [`<p class="lead">Hi</p>`, `<p>Hi <span class="x">there</span></p>`, `<div>Hi</div>`, `<p>Unclosed`, `<p>&bogus; entity</p>`, `<p>Hi <a href="/x" onclick="y()">x</a></p>`]) {
      const { blocks } = parseMarkdown(`${html}\n`);
      expect(blocks.map((b) => b.type), html).toEqual(["raw"]);
    }
  });
  it("takes each element as its own block, a picture as a picture", () => {
    const fig = `<figure class="w-richtext-figure-type-image" style="max-width:3000px"><div><img alt="__wf_reserved_inherit" src="/images/a&amp;b.webp" loading="lazy"></div></figure>`;
    const embed = `<div data-rt-embed-type='true'><p>\n<a href="https://x.test/" class="btn">View project <span class="btn-arrow">↗</span></a>\n</p>\n\n<div class="note"><p>* A note.</p>\n\n</div></div>`;
    const md = `<p>One</p>${fig}\n\n${embed}${fig}\n\n<img src="b.png" alt="A cat">\n\n<figure><img src="c.png"><figcaption>A <em>dog</em></figcaption></figure>\n\n<iframe src="https://v.test/1"></iframe>\n\n<!-- note -->\n<p>Two</p>\n`;
    const { blocks, source } = parseMarkdown(md);
    expect(blocks.map((b) => [b.type, b.label])).toEqual([
      ["p", undefined],
      ["raw", "Image"],
      ["raw", "HTML"],
      ["raw", "Image"],
      ["raw", "Image"],
      ["raw", "Image"],
      ["raw", "Embed"],
      ["raw", "HTML"],
      ["p", undefined],
    ]);
    expect(blocks[1]!.text).toBe(fig);
    expect(blocks[2]!.text).toBe(embed);
    expect(imageOf(blocks[1]!.text!)).toEqual({ src: "/images/a&b.webp", alt: "" });
    expect(imageOf(blocks[4]!.text!)).toEqual({ src: "b.png", alt: "A cat" });
    expect(imageOf(blocks[5]!.text!)).toEqual({ src: "c.png", alt: "A dog" });
    expect(roundTrip(md)).toBe(md);
    // Taking the embed out and typing in the last paragraph leaves every picture as written.
    const edited = blocks.filter((_, i) => i !== 2).map((b) => (b.runs[0]?.text === "Two" ? { ...b, runs: [{ text: "Two!" }], origin: undefined } : b));
    const out = serializeMarkdown(edited, source);
    expect(out).toBe(`<p>One</p>${fig}\n\n${fig}\n\n<img src="b.png" alt="A cat">\n\n<figure><img src="c.png"><figcaption>A <em>dog</em></figcaption></figure>\n\n<iframe src="https://v.test/1"></iframe>\n\n<!-- note -->\n\n<p>Two!</p>\n`);
    expect(roundTrip(out)).toBe(out);
  });

  it("leaves Markdown between HTML wrappers to be edited, and unbalanced HTML as it was", () => {
    const md = `<div class="callout">\n\nSome **bold** words.\n\n</div>\n`;
    expect(parseMarkdown(md).blocks.map((b) => b.type)).toEqual(["raw", "p", "raw"]);
    expect(roundTrip(md)).toBe(md);
    for (const odd of ["<div>\n\n<p>never closed</p>\n", "<p>a</p> words <p>b</p>\n", "<ul><li>One<li>Two</ul>\n", "<script>if (a < b) x('</p>')</script>\n", "<custom-el a=1>hi</custom-el>\n"]) expect(roundTrip(odd), odd).toBe(odd);
  });

});
