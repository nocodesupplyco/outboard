// What the browser made of an element: the agent's check that a
// style it wrote took. A page where a step's picture
// sits two wrappers below `.k-step`, so a rule written for a child of
// `.k-step` styles nothing, and the inspection says so.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeInspection } from "../src/server/agent.js";
import { findChromium, inspectScript, playwrightCapturer } from "../src/server/capture.js";

const chromiumPath = findChromium();

const PAGE = (css: string) => `<!doctype html><html><head><style>
body { margin: 0; font: 16px/1.5 sans-serif; }
.k-media-wrap { width: 100%; }
.k-media { height: 120px; margin: 0; background: #234; }
${css}
</style><link rel="stylesheet" href="/missing.css"></head><body>
<div class="k-step"><div class="k-step__number">02</div>
  <div class="content-wrap"><div class="content-wrap cc-left">
    <h3>Build</h3><p>Automations move tasks between stages.</p>
    <div class="k-media-wrap"><figure class="k-media"></figure></div>
  </div></div>
</div></body></html>`;

describe("inspectScript", () => {
  it("is source text, which no bundler rewrites", () => {
    const script = inspectScript(".x", ["margin-top"]);
    expect(script).toMatch(/^\(function \(arg\) \{/);
    expect(script).toContain('{"selector":".x","properties":["margin-top"]}');
  });
});

describe("describeInspection", () => {
  it("leads with the count, flags stylesheets that failed, and lists the gap and the rules", () => {
    const text = describeInspection(
      {
        url: "http://x/",
        matches: 1,
        stylesheets: { loaded: 1, failed: ["http://x/a.css"] },
        fonts: "loaded",
        elements: [{ element: "div.k-media-wrap", text: "", box: { x: 0, y: 90, width: 400, height: 120 }, styles: { "margin-top": "0px" }, previous: { element: "p", gap: 0 }, next: null, parent: { element: "div.content-wrap.cc-left", display: "block" }, rules: [".k-media-wrap { width: 100%; }"] }],
      },
      ".k-media-wrap",
    );
    expect(text).toMatch(/^1 element match \.k-media-wrap\./);
    expect(text).toContain("1 failed to load (http://x/a.css)");
    expect(text).toContain("before it: p, 0px gap; after it: nothing");
    expect(text).toContain("computed: margin-top: 0px");
    expect(text).toContain(".k-media-wrap { width: 100%; }");
  });
});

describe.skipIf(!chromiumPath)("inspecting a page in Chromium", () => {
  let server: Server;
  let origin = "";
  let css = "";
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/missing.css") return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": "text/html" }).end(PAGE(css));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("shows a rule written for the wrong parent matching nothing, and the right one opening the gap", async () => {
    const capturer = playwrightCapturer();
    css = ".k-step > .rich-text + .k-media-wrap, .k-step > * + .k-media-wrap { margin-top: 1em; }";
    const wrong = await capturer.inspect!({ url: `${origin}/`, selector: ".k-step > * + .k-media-wrap" });
    expect(wrong.matches).toBe(0);
    const before = await capturer.inspect!({ url: `${origin}/`, selector: ".k-media-wrap", properties: ["margin-top"] });
    expect(before.matches).toBe(1);
    expect(before.elements[0]).toMatchObject({ element: "div.k-media-wrap", styles: { "margin-top": "0px" }, previous: { element: "p" }, parent: { element: "div.content-wrap.cc-left" } });
    expect(before.stylesheets.failed).toEqual([`${origin}/missing.css`]);

    css = ".k-step .k-media-wrap { margin-top: 1em; }";
    const after = await capturer.inspect!({ url: `${origin}/`, selector: ".k-media-wrap", properties: ["margin-top"] });
    expect(after.elements[0]!.styles["margin-top"]).toBe("16px");
    expect(after.elements[0]!.previous!.gap).toBeGreaterThanOrEqual(16);
    expect(after.elements[0]!.rules.at(-1)).toMatch(/^\.k-step \.k-media-wrap \{ margin-top: 1em; \}/);
  }, 30_000);

  it("renders the page in the colour scheme it's asked for, light by default", async () => {
    const capturer = playwrightCapturer();
    css = ".k-media-wrap { color: rgb(0, 0, 0); } @media (prefers-color-scheme: dark) { .k-media-wrap { color: rgb(255, 255, 255); } }";
    const ask = (colorScheme?: "light" | "dark") => capturer.inspect!({ url: `${origin}/`, selector: ".k-media-wrap", properties: ["color"], ...(colorScheme ? { colorScheme } : {}) });
    expect((await ask()).elements[0]!.styles.color).toBe("rgb(0, 0, 0)");
    expect((await ask("dark")).elements[0]!.styles.color).toBe("rgb(255, 255, 255)");
  }, 30_000);
});
