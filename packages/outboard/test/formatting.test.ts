// The content check: what Outboard notices about how a site's
// Markdown entries are written, as findings, as review items in the inbox,
// and as words for doctor and an agent.

import { describe, expect, it } from "vitest";
import { checkEntry, checkFormatting, decideReview, FORMATTING_TYPE, formattingReview, formattingWords, leftoverMarkup, parseReview, picturesWithoutAlt, reconcileFormatting, unbalancedTag } from "../src/server/index.js";
import { memoryStore } from "../src/server/store.js";
import type { AgentConfig, Thread } from "../src/server/types.js";
import { CONFIG, USERS, signIn, testOutboard } from "./helpers.js";

const WEBFLOW = `<h2>The record was already full</h2>
<p>Words with a <a href="/x">link</a>.</p>
<figure class="w-richtext-figure-type-image w-richtext-align-fullwidth" data-rt-type="image"><div><img src="/a.jpg" alt=""></div></figure>
<p>More words.</p>
`;
const CLEAN = `## A heading

Words with a [link](/x) and \`<div>\` in code.

![A boat at the dock](/boat.jpg)

| a | b |
| - | - |
| 1 | 2 |

\`\`\`html
<div class="w-embed"><img src="x.png">
\`\`\`
`;
const AGENT = { id: "claude", name: "Claude" };
const AGENTS: AgentConfig[] = [{ ...AGENT, context: "", skills: [] }];
const entry = (file: string, body: string, group = "Projects") => ({ id: file.replace(/\.mdx?$/, ""), title: file.replace(/\.mdx?$/, ""), group, file: `src/content/${file}`, body });

describe("what the content check finds", () => {
  it("finds nothing in plain Markdown, code and tables included", () => {
    expect(checkEntry(entry("clean.md", CLEAN))).toEqual({});
    expect(checkFormatting([entry("clean.md", CLEAN), entry("empty.md", "")])).toEqual([]);
  });

  it("counts pictures with no description, in HTML and in Markdown, and leaves decoration alone", () => {
    expect(picturesWithoutAlt('<img src="a.png"> <img src="b.png" alt=""> <img alt="A boat" src="c.png"> <img src="d.png" alt="" role="presentation">')).toBe(2);
    expect(picturesWithoutAlt("![](a.png) ![A boat](b.png) `![](c.png)`")).toBe(1);
  });

  it("names the tool whose markup was left behind", () => {
    expect(leftoverMarkup(WEBFLOW)).toMatchObject({ count: 1, from: ["Webflow"] });
    expect(leftoverMarkup('<!-- wp:paragraph -->\n<p class="wp-block-paragraph">Hi</p>\n<!-- /wp:paragraph -->')).toMatchObject({ count: 3, from: ["WordPress"] });
    expect(leftoverMarkup('<p class="swell narrow-row">A site’s own classes</p>').count).toBe(0);
  });

  it("says which tag doesn't pair up, and lets HTML close what it closes itself", () => {
    expect(unbalancedTag("<div><p>One<p>Two</div>")).toBeNull();
    expect(unbalancedTag("<ul><li>One<li>Two</ul>\n\nArray<string> and <https://example.com>")).toBeNull();
    expect(unbalancedTag("<div><p>One</p>")).toBe("<div>");
    expect(unbalancedTag("<p>One</p></div>")).toBe("</div>");
    expect(unbalancedTag("<p>An <em>open one</p>")).toBe("<em>");
  });

  it("reads a body with the editor's reader: HTML bodies, and blocks it keeps as written", () => {
    const got = checkEntry(entry("a.md", WEBFLOW));
    expect(got["html-body"]).toEqual({ count: 1, example: { before: "<h2>The record was already full</h2>", after: "## The record was already full" } });
    expect(got.alt).toEqual({ count: 1 });
    expect(got.leftover?.from).toEqual(["Webflow"]);
    // A quote holding a list is a card in the editor; a table and a picture are too, by design.
    expect(checkEntry(entry("b.md", "> A quote\n> - with a list\n\n<div class=\"callout\"><p>One</p><p>Two</p><ul><li>x</li></ul></div>\n"))["as-written"]?.count).toBeGreaterThanOrEqual(1);
    // MDX's elements are components: only pictures and leftovers are judged there.
    expect(checkEntry(entry("c.mdx", "<Chart>\n\n<h2>Hi</h2>\n<p>Words</p>\n"))).toEqual({});
  });

  it("lists findings broken first and optional last, entries by file", () => {
    const found = checkFormatting([entry("b.md", WEBFLOW), entry("a.md", WEBFLOW), entry("w.md", "<p>Open <em>one</p>\n\nPlain words follow here.\n\nAnd more.\n", "Words")]);
    expect(found.map((f) => f.kind)).toEqual(["unbalanced", "alt", "leftover", "html-body"]);
    expect(found[1]).toMatchObject({ count: 2, entries: [{ file: "src/content/a.md" }, { file: "src/content/b.md" }] });
    expect(found[2]!.from).toBe("Webflow");
  });
});

describe("a finding in the inbox", () => {
  const findings = checkFormatting([entry("a.md", WEBFLOW), entry("b.md", WEBFLOW)]);
  const html = findings.find((f) => f.kind === "html-body")!;

  it("is a review item any agent could have posted: one fixed ask first, the guideline, and a way out", () => {
    const { review, summary } = formattingReview(html, AGENT);
    expect(parseReview(review)).toEqual(review);
    expect(review).toMatchObject({ type: FORMATTING_TYPE, title: "2 entries keep their words as HTML", key: "content-check:html-body" });
    expect(summary).toContain("Projects stores each body as HTML");
    expect(review.actions.map((a) => (a.kind === "dismiss" ? a.label : a.kind === "page" ? "page" : a.label))).toEqual(["Fix with Claude", "Read the guideline", "Keep as HTML"]);
    // Before and after whole, not a word diff.
    expect(review.blocks.find((b) => b.kind === "diff")).toEqual({ kind: "diff", label: "What changes in a file", show: "sides", before: "<h2>The record was already full</h2>", after: "## The record was already full" });
    const ask = review.actions[0]!;
    expect(ask.kind === "agent" && ask.ask).toContain("src/content/a.md\nsrc/content/b.md");
    expect(formattingReview(findings.find((f) => f.kind === "leftover")!, AGENT).review.title).toBe("2 entries carry markup left over from Webflow");
    expect(formattingReview(findings.find((f) => f.kind === "alt")!, AGENT).review.title).toBe("2 pictures have no description");
  });

  const at = "2026-12-20T12:00:00.000Z";
  const run = (threads: Thread[], found = findings) => reconcileFormatting(threads, found, { scope: "main", next: threads.length + 1, agent: AGENT, at });
  const apply = (threads: Thread[], writes: Thread[]) => [...threads.filter((t) => !writes.some((w) => w.number === t.number)), ...writes].sort((a, b) => a.number - b.number);

  it("files one item a kind, writes nothing when nothing changed, and updates an open item in place", () => {
    const first = run([]);
    expect(first.map((t) => t.review!.key)).toEqual(["content-check:alt", "content-check:leftover", "content-check:html-body"]);
    expect(first.every((t) => t.comments[0]!.author === "claude" && t.comments[0]!.kind === "agent")).toBe(true);
    expect(run(first)).toEqual([]);
    const more = run(first, checkFormatting([entry("a.md", WEBFLOW), entry("b.md", WEBFLOW), entry("c.md", WEBFLOW)]));
    expect(more.map((t) => [t.number, t.review!.title])).toEqual([
      [1, "3 pictures have no description"],
      [2, "3 entries carry markup left over from Webflow"],
      [3, "3 entries keep their words as HTML"],
    ]);
  });

  it("leaves a dismissed item dismissed, resolves one whose finding is gone, and files what's left after a fix", () => {
    const first = run([]);
    const decide = (t: Thread, label: string) => decideReview(t, { label, by: "cobie", at, known: ["cobie", "claude"], agents: AGENTS });
    const kept = apply(first, [decide(first[2]!, "Keep as HTML")]);
    expect(run(kept, checkFormatting([entry("a.md", WEBFLOW), entry("b.md", WEBFLOW), entry("c.md", WEBFLOW)])).map((t) => t.number)).toEqual([1, 2]);
    // The pictures got their words: the open item resolves itself, and comes back as a new one if they go again.
    const fixed = findings.filter((f) => f.kind !== "alt");
    const gone = run(kept, fixed);
    expect(gone).toHaveLength(1);
    expect(gone[0]).toMatchObject({ number: 1, resolved: { by: "claude" } });
    const again = run(apply(kept, gone));
    expect(again.map((t) => [t.number, t.review!.key])).toEqual([[4, "content-check:alt"]]);
    // Asked to fix: left alone while the agent works, and what is still there afterwards is a new item.
    const asked = apply(kept, [decide(kept[1]!, "Fix with Claude")]);
    expect(asked[1]!.agent?.state).toBe("queued");
    expect(run(asked)).toEqual([]);
    const done = apply(asked, [{ ...asked[1]!, agent: { ...asked[1]!.agent!, state: "done" } }]);
    expect(run(done).map((t) => [t.number, t.review!.key])).toEqual([[4, "content-check:leftover"]]);
  });

  it("reads as lines for doctor and an agent", () => {
    expect(formattingWords([])).toBe("Content formatting: nothing to report.");
    const said = formattingWords(findings);
    expect(said).toContain("2 pictures have no description");
    expect(said).toContain("  src/content/a.md (1 picture)");
    expect(said).toContain("2 entries keep their words as HTML (optional)");
    expect(said).toContain("content-formatting.md#leftover-markup");
  });
});

describe("the check on a running site", () => {
  const COLLECTIONS = { projects: { path: "src/content/projects", route: "/work/:slug" } };
  function setup() {
    const store = memoryStore({
      files: {
        "outboard/users.json": JSON.stringify(USERS),
        "outboard/outboard.json": JSON.stringify({ ...CONFIG, collections: COLLECTIONS }),
        "src/content/projects/one.md": `---\ntitle: One\n---\n${WEBFLOW}`,
        "src/content/projects/two.md": "---\ntitle: Two\n---\nPlain words.\n",
      },
    });
    return testOutboard({ store, siteFetch: (async () => new Response("", { status: 404 })) as typeof fetch });
  }

  it("puts its findings in General updates' inbox once someone is working, as the site's agent", async () => {
    const { outboard } = setup();
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("GET", "/outboard/api/session");
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads?scope=main");
    const items = (body.threads as Thread[]).filter((t) => t.review?.type === FORMATTING_TYPE);
    expect(items.map((t) => t.review!.title)).toEqual(["1 picture has no description", "1 entry carries markup left over from Webflow", "1 entry keeps its words as HTML"]);
    expect(items[0]!.review!.actions.some((a) => a.kind === "page" && a.path === "/work/one")).toBe(true);
    const inbox = await cobie.json("GET", "/outboard/api/notifications");
    expect(inbox.body.items.map((n: { kind: string; thread: string }) => [n.kind, n.thread])).toEqual([["review", "main/1"], ["review", "main/2"], ["review", "main/3"]]);
  });
});
