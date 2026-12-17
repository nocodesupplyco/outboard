// The block editor in a real browser: typing, shortcuts, Return and
// Backspace across blocks, marks, the menu and paste, inside a shadow root
// as the overlay runs it. Skipped where no Chromium is installed.

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findChromium } from "../src/server/capture.js";

const chromiumPath = findChromium();

type Page = {
  setContent(html: string): Promise<void>;
  evaluate<T>(fn: string | ((arg: any) => T), arg?: unknown): Promise<T>;
  keyboard: { type(t: string): Promise<void>; press(k: string): Promise<void>; down(k: string): Promise<void>; up(k: string): Promise<void>; insertText(t: string): Promise<void> };
  click(sel: string): Promise<void>;
  locator(sel: string): { click(): Promise<void>; count(): Promise<number> };
  waitForTimeout(ms: number): Promise<void>;
  mouse: { click(x: number, y: number, o?: { clickCount?: number }): Promise<void> };
  context(): { newCDPSession(p: Page): Promise<{ send(m: string, p?: unknown): Promise<unknown> }> };
};

describe.skipIf(!chromiumPath)("block editor in Chromium", () => {
  let browser: { newPage(): Promise<Page>; close(): Promise<void> };
  let page: Page;
  let bundle = "";

  beforeAll(async () => {
    const out = await build({
      entryPoints: [fileURLToPath(new URL("./editor-harness.tsx", import.meta.url))],
      bundle: true,
      write: false,
      format: "iife",
      jsx: "automatic",
      loader: { ".css": "text" },
      define: { "process.env.NODE_ENV": '"development"' },
    });
    bundle = out.outputFiles[0]!.text;
    const { chromium } = await import("playwright-core");
    browser = (await chromium.launch({ headless: true, executablePath: chromiumPath })) as never;
  });
  afterAll(async () => browser?.close());

  const open = async (md: string, assets?: Record<string, string>, people?: { handle: string; name: string; agent?: boolean }[]) => {
    page = await browser.newPage();
    await page.setContent(`<!doctype html><body><div id="host"></div><script>${bundle.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.evaluate(([v, a, p]) => (window as any).mount(v, a, p), [md, assets, people] as const);
    await page.waitForTimeout(50);
  };
  /** Put the caret in block `b` at offset `o` through the page's own range API. */
  const caretAt = async (b: number, o: number) => {
    await page.evaluate(
      ([b, o]: [number, number]) => {
        const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
        doc.focus();
        const el = doc.children[b]!;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let left = o;
        let node: Node | null = walker.nextNode();
        while (node && left > (node.nodeValue ?? "").length) {
          left -= (node.nodeValue ?? "").length;
          node = walker.nextNode();
        }
        const sel = window.getSelection()!;
        if (node) sel.setBaseAndExtent(node, left, node, left);
        else sel.setBaseAndExtent(el, 0, el, 0);
      },
      [b, o],
    );
    await page.waitForTimeout(20);
  };
  const md = async () => page.evaluate(() => (window as any).flush() as string);
  const html = async () => page.evaluate(() => document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc")!.innerHTML);

  beforeEach(async () => {
    await page?.evaluate("0").catch(() => undefined);
  });

  it("types into a paragraph and keeps the rest of the source as it was", async () => {
    await open("## Title\n\nHello world.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    await caretAt(1, 5);
    await page.keyboard.type(", dear");
    expect(await md()).toBe("## Title\n\nHello, dear world.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
  });

  it("turns typed Markdown into blocks and marks, with no syntax left", async () => {
    await open("");
    await caretAt(0, 0);
    await page.keyboard.type("## Plans");
    await page.keyboard.press("Enter");
    await page.keyboard.type("- one **bold** and *it* and `x`");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("1. first");
    await page.keyboard.press("Enter");
    await page.keyboard.type("> said");
    expect(await md()).toBe("## Plans\n\n- one **bold** and *it* and `x`\n- two\n\n1. first\n2. \\> said\n");
    const shown = await html();
    expect(shown).not.toContain("**");
    expect(shown).toContain("<h2");
  });

  it("splits and joins blocks with Return and Backspace", async () => {
    await open("First line here.\n");
    await caretAt(0, 5);
    await page.keyboard.press("Enter");
    expect(await md()).toBe("First\n\nline here.\n");
    await page.keyboard.press("Backspace");
    expect(await md()).toBe("First line here.\n");
  });

  it("steps out of a list on Return in an empty item, and Tab nests", async () => {
    await open("- a\n");
    await caretAt(0, 1);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.type("b");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("after");
    expect(await md()).toBe("- a\n  - b\n\nafter\n");
  });

  it("bolds a selection with ⌘B and undoes it", async () => {
    await open("make this bold\n");
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      doc.focus();
      const t = doc.children[0]!.firstChild!;
      window.getSelection()!.setBaseAndExtent(t, 5, t, 9);
    });
    await page.keyboard.press("Control+b");
    expect(await md()).toBe("make **this** bold\n");
    await page.keyboard.press("Control+z");
    expect(await md()).toBe("make this bold\n");
  });

  it("deletes a selection across blocks", async () => {
    await open("one two\n\n## three four\n");
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      doc.focus();
      const a = doc.children[0]!.firstChild!;
      const b = doc.children[1]!.firstChild!;
      window.getSelection()!.setBaseAndExtent(a, 3, b, 5);
    });
    await page.keyboard.press("Backspace");
    expect(await md()).toBe("one four\n");
  });

  it("opens the block menu on / and turns the line into the pick", async () => {
    await open("");
    await caretAt(0, 0);
    await page.keyboard.type("/quo");
    await page.waitForTimeout(50);
    expect(await page.evaluate(() => document.getElementById("host")!.shadowRoot!.querySelectorAll(".kbe-menu__item").length)).toBe(1);
    await page.keyboard.press("Enter");
    await page.keyboard.type("Words");
    expect(await md()).toBe("> Words\n");
  });

  it("pastes a Google Doc keeping headings, marks, links and lists", async () => {
    await open("");
    await caretAt(0, 0);
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      const data = new DataTransfer();
      data.setData(
        "text/html",
        `<meta charset="utf-8"><b style="font-weight:normal" id="docs-internal-guid-1"><h1><span>Launch</span></h1><p><span style="font-weight:700">Bold</span><span> and </span><span style="font-style:italic">italic</span><span> and </span><a href="https://www.google.com/url?q=https://example.com&amp;sa=D"><span>a link</span></a></p><ul><li><p><span>one</span></p></li><li><p><span>two</span></p></li></ul><img src="x.png"></b>`,
      );
      data.setData("text/plain", "Launch\nBold and italic and a link\none\ntwo");
      doc.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    expect(await md()).toBe("## Launch\n\n**Bold** and *italic* and [a link](https://example.com)\n\n- one\n- two\n");
    expect(await page.evaluate(() => (window as any).notices.length)).toBe(1);
  });

  it("pastes Markdown text formatted", async () => {
    await open("");
    await caretAt(0, 0);
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      const data = new DataTransfer();
      data.setData("text/plain", "## Hi\n\nSome **bold** text.");
      doc.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    expect(await md()).toBe("## Hi\n\nSome **bold** text.\n");
  });

  it("ends a link where it ends, and a heading's Return opens a paragraph", async () => {
    await open("## See [docs](page.docs)\n");
    await caretAt(0, 8);
    await page.keyboard.type(" now");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Body");
    expect(await md()).toBe("## See [docs](page.docs) now\n\nBody\n");
  });

  it("writes code: ``` opens a block, Return is a new line, Return on an empty last line leaves", async () => {
    await open("");
    await caretAt(0, 0);
    await page.keyboard.type("```");
    await page.keyboard.type("let a = 1;");
    await page.keyboard.press("Enter");
    await page.keyboard.type("a *= 2;");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("After");
    expect(await md()).toBe("```\nlet a = 1;\na *= 2;\n```\n\nAfter\n");
  });

  it("makes a divider from --- and keeps typing below it", async () => {
    await open("Above\n");
    await caretAt(0, 5);
    await page.keyboard.press("Enter");
    await page.keyboard.type("---");
    await page.keyboard.type("Below");
    expect(await md()).toBe("Above\n\n---\n\nBelow\n");
  });

  it("undoes a Return and redoes it", async () => {
    await open("ab\n");
    await caretAt(0, 1);
    await page.keyboard.press("Enter");
    expect(await md()).toBe("a\n\nb\n");
    await page.keyboard.press("Control+z");
    expect(await md()).toBe("ab\n");
    await page.keyboard.press("Control+Shift+z");
    expect(await md()).toBe("a\n\nb\n");
  });

  it("bolds what's typed next after ⌘B on a caret", async () => {
    await open("Start\n");
    await caretAt(0, 5);
    await page.keyboard.press("Control+b");
    await page.keyboard.type(" loud");
    await page.keyboard.press("Control+b");
    await page.keyboard.type(" quiet");
    expect(await md()).toBe("Start **loud** quiet\n");
  });

  it("copies blocks and pastes them back as blocks", async () => {
    await open("## Head\n\n- one\n- two\n\nEnd\n");
    const copied = await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      doc.focus();
      const a = doc.children[0]!.firstChild!;
      const b = doc.children[2]!.firstChild!;
      window.getSelection()!.setBaseAndExtent(a, 0, b, 3);
      const data = new DataTransfer();
      doc.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      return { md: data.getData("text/plain"), html: data.getData("text/html"), own: data.getData("application/x-outboard-blocks") };
    });
    expect(copied.md).toBe("## Head\n\n- one\n- two");
    expect(copied.html).toBe("<h2>Head</h2><ul><li>one</li><li>two</li></ul>");
    await caretAt(3, 3);
    await page.evaluate((own: string) => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      const data = new DataTransfer();
      data.setData("application/x-outboard-blocks", own);
      data.setData("text/plain", "x");
      doc.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, copied.own);
    expect(await md()).toBe("## Head\n\n- one\n- two\n\nEnd\n\n## Head\n\n- one\n- two\n");
  });

  it("stays quick on a long post", async () => {
    const long = Array.from({ length: 1500 }, (_, i) => (i % 10 === 0 ? `## Section ${i}` : `Paragraph ${i} with **some** words and a [link](https://example.com/${i}).`)).join("\n\n") + "\n";
    await open(long);
    await caretAt(750, 3);
    const ms = await page.evaluate(async () => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      const t0 = performance.now();
      for (let i = 0; i < 100; i++) {
        doc.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true, cancelable: true }));
        document.execCommand("insertText", false, "x");
      }
      return (performance.now() - t0) / 100;
    });
    // Each keystroke, the editor's share included, well inside a frame.
    expect(ms).toBeLessThan(8);
    expect((await md()).length).toBe(long.length + 100);
  });

  it("links a selection from the toolbar", async () => {
    await open("see the docs\n");
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      doc.focus();
      const t = doc.children[0]!.firstChild!;
      window.getSelection()!.setBaseAndExtent(t, 8, t, 12);
    });
    await page.waitForTimeout(60);
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(30);
    await page.keyboard.type("example.com");
    await page.keyboard.press("Enter");
    expect(await md()).toBe("see the [docs](https://example.com)\n");
  });
  it("keeps the toolbar while the keyboard is on it, and turns a block from its menu", async () => {
    await open("make this a heading\n");
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      doc.focus();
      const t = doc.children[0]!.firstChild!;
      window.getSelection()!.setBaseAndExtent(t, 0, t, 4);
    });
    await page.waitForTimeout(60);
    const shadow = "document.getElementById('host').shadowRoot";
    // Alt+F10 goes to the bar; the arrows move along it; the bar stays.
    await page.keyboard.press("Alt+F10");
    await page.waitForTimeout(40);
    expect(await page.evaluate(`${shadow}.activeElement?.getAttribute('aria-label')`)).toBe("Block type: Text");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(40);
    expect(await page.evaluate(`${shadow}.activeElement?.getAttribute('aria-label')`)).toBe("Bold");
    expect(await page.evaluate(`!!${shadow}.querySelector('.kbe-bar')`)).toBe(true);
    // Bold from the bar acts on the text's selection.
    await page.keyboard.press("Enter");
    await page.waitForTimeout(40);
    expect(await md()).toBe("**make** this a heading\n");
    // Back to Turn into, open its menu, pick Heading.
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(60);
    expect(await page.evaluate(`${shadow}.activeElement?.getAttribute('role')`)).toBe("menuitemradio");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(60);
    expect(await md()).toBe("## **make** this a heading\n");
    // Escape from the bar puts the keyboard back in the text.
    await page.keyboard.press("Alt+F10");
    await page.waitForTimeout(40);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(40);
    expect(await page.evaluate(`${shadow}.activeElement?.className`)).toContain("kbe__doc");
  });

  it("names the active block choice to assistive tech", async () => {
    await open("");
    await caretAt(0, 0);
    await page.keyboard.type("/");
    await page.waitForTimeout(60);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(40);
    const a = await page.evaluate(() => {
      const root = document.getElementById("host")!.shadowRoot!;
      const doc = root.querySelector(".kbe__doc")!;
      const id = doc.getAttribute("aria-activedescendant");
      return { expanded: doc.getAttribute("aria-expanded"), label: id ? root.getElementById(id)?.textContent : null };
    });
    expect(a).toEqual({ expanded: "true", label: "Heading##" });
  });
  /** The centre of block `b`'s element, in the page. */
  const blockPoint = (b: number) =>
    page.evaluate((b: number) => {
      const el = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc")!.children[b]!.getBoundingClientRect();
      return { x: el.left + 8, y: el.top + el.height / 2 };
    }, b);

  it("types over a triple-clicked paragraph without touching the next block", async () => {
    await open("First para here.\n\n## Heading\n\nLast.\n");
    const at = await blockPoint(0);
    await page.mouse.click(at.x, at.y, { clickCount: 3 });
    await page.waitForTimeout(40);
    await page.keyboard.type("Replaced");
    expect(await md()).toBe("Replaced\n\n## Heading\n\nLast.\n");
  });

  it("puts each line break at the caret", async () => {
    await open("abcd\n");
    await caretAt(0, 2);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("x");
    expect(await md()).toBe("ab\n\nxcd\n");
    expect((await page.evaluate(() => document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc")!.children.length))).toBe(1);
  });

  it("redraws a block the browser styled in place, once", async () => {
    await open("hello world\n\nnext\n");
    await caretAt(0, 5);
    await page.evaluate(() => document.execCommand("insertHTML", false, '<span style="letter-spacing: 1px">z</span>'));
    await page.waitForTimeout(30);
    await caretAt(1, 4);
    await page.keyboard.type("!");
    expect(await md()).toBe("helloz world\n\nnext!\n");
    expect((await page.evaluate(() => document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc")!.children.length))).toBe(2);
  });

  it("keeps typing after a composition interrupted by the block menu", async () => {
    await open("Intro\n");
    await caretAt(0, 5);
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.waitForTimeout(40);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "み", selectionStart: 1, selectionEnd: 1 });
    await page.waitForTimeout(40);
    // Return confirming the input method's text is not a pick.
    await page.click(".kbe-menu__item:nth-child(2)").catch(async () => {
      await page.evaluate(() => (document.getElementById("host")!.shadowRoot!.querySelector(".kbe-menu__item:nth-child(2)") as HTMLElement).click());
    });
    await page.waitForTimeout(40);
    await cdp.send("Input.insertText", { text: "見" });
    await page.waitForTimeout(40);
    await page.keyboard.type(" more");
    await page.keyboard.press("Enter");
    await page.keyboard.type("next");
    const out = await md();
    expect(out).toContain("more");
    expect(out.trimEnd().endsWith("next")).toBe(true);
    await page.keyboard.press("Control+z");
    expect(await md()).not.toBe(out);
  });

  it("composes over a selection across blocks without rewriting the rest", async () => {
    await open("* one\n* two\n\nPara one\n\nPara two\n\n3. three\n");
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      doc.focus();
      window.getSelection()!.setBaseAndExtent(doc.children[1]!.firstChild!, 1, doc.children[2]!.firstChild!, 4);
    });
    await page.waitForTimeout(30);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "日", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.insertText", { text: "日" });
    await page.waitForTimeout(40);
    expect(await md()).toBe("- one\n- t日 one\n\nPara two\n\n3. three\n");
  });

  it("picks a divider on Backspace, deletes it on the next, and types after a picked one", async () => {
    await open("a\n\n---\n\nb\n");
    await caretAt(2, 0);
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(30);
    expect(await page.evaluate(() => !!document.getElementById("host")!.shadowRoot!.querySelector(".kb-hr.is-picked"))).toBe(true);
    await page.keyboard.type("x");
    expect(await md()).toBe("a\n\n---\n\nx\n\nb\n");
    await caretAt(2, 0);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    expect(await md()).toBe("a\n\nx\n\nb\n");
  });

  it("removes a divider at the end", async () => {
    await open("a\n\n---\n");
    await caretAt(2, 0);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    expect(await md()).toBe("a\n");
  });

  it("runs typing shortcuts only on typing, never on deleting", async () => {
    await open("\\- xy\n\n\\## Notes\n");
    await caretAt(0, 4);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await caretAt(1, 4);
    await page.keyboard.press("Backspace");
    expect(await md()).toBe("\\-\n\n\\## otes\n");
  });

  it("refuses a malformed or unsafe paste of its own type", async () => {
    await open("keep\n");
    await caretAt(0, 4);
    await page.evaluate(() => {
      const doc = document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement;
      const data = new DataTransfer();
      data.setData("application/x-outboard-blocks", JSON.stringify([{}, { type: "p", runs: [{ text: " bad", href: "javascript:alert(1)" }] }, { type: "raw", text: "<script>" }]));
      data.setData("text/plain", "x");
      doc.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.keyboard.type("!");
    expect(await md()).toBe("keep bad!\n");
  });
  it("shows an image block as the image, and keeps its source as written", async () => {
    const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"/>');
    await open("Intro\n\n![The team at a table](asset.about.office)\n\n![Elsewhere](https://example.com/x.png \"t\")\n\n![Unknown](asset.nope)\n", { "asset.about.office": svg });
    const shown = await page.evaluate(() => [...document.getElementById("host")!.shadowRoot!.querySelectorAll(".kb-raw")].map((el) => ({ img: el.querySelector("img")?.getAttribute("src") ?? null, label: el.getAttribute("aria-label") })));
    expect(shown).toEqual([
      { img: expect.stringMatching(/^data:image\/svg/), label: "The team at a table" },
      { img: "https://example.com/x.png", label: "Elsewhere" },
      { img: null, label: "Image, kept as written" },
    ]);
    await caretAt(0, 5);
    await page.keyboard.type("!");
    expect(await md()).toBe("Intro!\n\n![The team at a table](asset.about.office)\n\n![Elsewhere](https://example.com/x.png \"t\")\n\n![Unknown](asset.nope)\n");
  });

  // A field of saved words: an agent's role, a task's prompt.
  const people = [
    { handle: "claude", name: "Claude", agent: true },
    { handle: "voice", name: "Voice", agent: true },
    { handle: "dana", name: "Dana Reyes" },
  ];
  const chips = async () => page.evaluate(() => [...document.getElementById("host")!.shadowRoot!.querySelectorAll(".kbe-mention")].map((n) => n.textContent));
  const who = async () => page.evaluate(() => [...document.getElementById("host")!.shadowRoot!.querySelectorAll(".kbe-who [role=option]")].map((n) => n.querySelector(".mfield__handle")!.textContent));

  it("draws known mentions as chips in a field, and keeps the text as written", async () => {
    await open("Hand copy to @voice, ask @nobody.\n\n- Check with @dana\n", undefined, people);
    expect(await chips()).toEqual(["@voice", "@dana"]);
    await caretAt(0, 0);
    await page.keyboard.type("Then ");
    expect(await md()).toBe("Then Hand copy to @voice, ask @nobody.\n\n- Check with @dana\n");
    expect(await chips()).toEqual(["@voice", "@dana"]);
  });

  it("offers people and agents after @ and inserts the pick", async () => {
    await open("", undefined, people);
    await caretAt(0, 0);
    await page.keyboard.type("When done, mention @v");
    await page.waitForTimeout(40);
    expect(await who()).toEqual(["@voice"]);
    await page.keyboard.press("Enter");
    await page.keyboard.type("and stop.");
    expect(await md()).toBe("When done, mention @voice and stop.\n");
    expect(await chips()).toEqual(["@voice"]);
    await page.waitForTimeout(40);
    expect(await who()).toEqual([]);
  });

  it("chips a mention typed out in full, and unchips it once broken", async () => {
    await open("", undefined, people);
    await caretAt(0, 0);
    await page.keyboard.type("Ask @claude");
    await page.keyboard.press("Escape");
    await page.keyboard.type(" first");
    expect(await chips()).toEqual(["@claude"]);
    await caretAt(0, 11);
    await page.keyboard.type("x");
    expect(await chips()).toEqual([]);
    expect(await md()).toBe("Ask @claudex first\n");
  });

  it("leaves buttons out of a field's block menu", async () => {
    await open("", undefined, people);
    await caretAt(0, 0);
    await page.keyboard.type("/");
    await page.waitForTimeout(40);
    const labels = await page.evaluate(() => [...document.getElementById("host")!.shadowRoot!.querySelectorAll(".kbe-menu__label")].map((n) => n.textContent));
    expect(labels).toContain("Bulleted list");
    expect(labels).not.toContain("Button");
  });
  it("shows a body written in HTML as formatted text and writes typing back as HTML", async () => {
    const html = `<p>First <a href="https://outboard.test/x" target="_blank">link</a> here</p>\n\n<h2>A heading</h2>\n\n<p>Last one</p>\n`;
    await open(html);
    const shown = await page.evaluate(() => (document.getElementById("host")!.shadowRoot!.querySelector(".kbe__doc") as HTMLElement).innerText);
    expect(shown).not.toContain("<p>");
    expect(shown).toContain("A heading");
    await caretAt(2, 8);
    await page.keyboard.type(" & more");
    await page.keyboard.press("Enter");
    await page.keyboard.type("New");
    expect(await md()).toBe(html.replace("<p>Last one</p>", "<p>Last one &amp; more</p>\n\n<p>New</p>"));
  });

});
