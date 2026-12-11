// The mention field in a real browser: a mention's padding is
// invisible spaces only the field shows, so typing, picking, deleting and
// copying must all act on the text as if they weren't there. Skipped where
// no Chromium is installed.

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findChromium } from "../src/server/capture.js";

const chromiumPath = findChromium();

type Page = {
  setContent(html: string): Promise<void>;
  evaluate<T>(fn: string | ((arg: any) => T), arg?: unknown): Promise<T>;
  keyboard: { type(t: string): Promise<void>; press(k: string): Promise<void> };
  waitForTimeout(ms: number): Promise<void>;
};

describe.skipIf(!chromiumPath)("mention field in Chromium", () => {
  let browser: { newPage(): Promise<Page>; close(): Promise<void> };
  let page: Page;
  let bundle = "";

  beforeAll(async () => {
    const out = await build({
      entryPoints: [fileURLToPath(new URL("./mention-harness.tsx", import.meta.url))],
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

  const open = async (value: string) => {
    page = await browser.newPage();
    await page.setContent(`<!doctype html><body><div id="host"></div><script>${bundle.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.evaluate((v) => (window as any).mount(v), value);
    await page.waitForTimeout(50);
    await page.evaluate(() => (document.getElementById("host")!.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement).focus());
  };
  const field = () =>
    page.evaluate(() => {
      const root = document.getElementById("host")!.shadowRoot!;
      const ta = root.querySelector("textarea") as HTMLTextAreaElement;
      const mirror = root.querySelector(".mfield__mirror");
      return { text: (window as any).text as string, shown: ta.value, caret: ta.selectionStart, mirror: mirror ? mirror.textContent!.replace(/​$/, "") : null };
    });
  const caretAt = (at: number) =>
    page.evaluate((at) => {
      const ta = document.getElementById("host")!.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
      ta.setSelectionRange(at, at);
      ta.dispatchEvent(new Event("select"));
    }, at);

  it("pads a picked mention in the field only, and keeps typing after it", async () => {
    await open("");
    await page.keyboard.type("@cla");
    await page.keyboard.press("Enter");
    await page.keyboard.type("hi");
    const f = await field();
    expect(f.text).toBe("@claude hi");
    expect(f.shown).toBe("  @claude   hi");
    expect(f.mirror).toBe(f.shown);
    expect(f.caret).toBe(f.shown.length);
  });

  it("pads a typed mention once its handle is whole, and unpads it when it isn't", async () => {
    await open("");
    await page.keyboard.type("ask @cobie");
    let f = await field();
    expect(f.shown).toBe("ask   @cobie  ");
    expect(f.caret).toBe("ask   @cobie".length);
    await page.keyboard.type("x now");
    f = await field();
    expect(f.text).toBe("ask @cobiex now");
    expect(f.shown).toBe(f.text);
  });

  it("deletes through a pad as if it weren't there", async () => {
    await open("@cobie and");
    let f = await field();
    // After the outer pad, before the space: Backspace takes the handle's last letter.
    await caretAt("  @cobie  ".length);
    await page.keyboard.press("Backspace");
    f = await field();
    expect(f.text).toBe("@cobi and");
    expect(f.shown).toBe("@cobi and");
    expect(f.caret).toBe(5);
    // Before a mention's pads: Delete takes its @.
    await page.keyboard.type("e ");
    await page.keyboard.type("@claude");
    await caretAt((await field()).shown.indexOf("  @claude"));
    await page.keyboard.press("Delete");
    f = await field();
    expect(f.text).toBe("@cobie claude and");
  });

  it("copies and cuts the text without its pads", async () => {
    await open("hey @claude there");
    const copied = await page.evaluate(() => {
      const ta = document.getElementById("host")!.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
      ta.setSelectionRange(0, ta.value.length);
      const data = new DataTransfer();
      ta.dispatchEvent(new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData("text/plain");
    });
    await page.waitForTimeout(20);
    expect(copied).toBe("hey @claude there");
    expect((await field()).text).toBe("");
  });
});
