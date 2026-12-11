// A site's own code for the overlay: Outboard builds `outboard/mods/`
// from the repository's files, serves it beside the overlay, and nothing it
// commits may touch that folder.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSiteMods, siteModsBuilder } from "../src/server/site-mods.js";
import { SiteModsWriteError, guardSiteMods } from "../src/server/service.js";
import { memoryStore } from "../src/server/index.js";
import { client, testOutboard } from "./helpers.js";

const author = { name: "Ana", email: "ana@example.com" };
const bytes = (s: string) => new TextEncoder().encode(s);

function modsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "outboard-ui-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const TAB = `import { defineOutboard, Item } from "@nocodesupplyco/outboard/mods";
import { useState } from "react";
function Panel() { const [n] = useState(1); return <Item title={"Step " + n} />; }
export default defineOutboard({ tabs: [{ id: "launch", label: "Launch", Panel }] });`;

describe("the site's code for Outboard", () => {
  it("refuses any Outboard commit under outboard/mods/, and lets the rest through", async () => {
    const store = guardSiteMods(memoryStore({ files: {} }), "outboard");
    await expect(store.commit("main", [{ path: "outboard/mods/index.tsx", content: bytes("x") }], "m", author)).rejects.toBeInstanceOf(SiteModsWriteError);
    await expect(store.commit("main", [{ path: "/outboard/mods/deep/a.ts", content: bytes("x") }], "m", author)).rejects.toBeInstanceOf(SiteModsWriteError);
    await store.commit("main", [{ path: "outboard/uix.json", content: bytes("{}") }], "m", author);
    expect(guardSiteMods(store, "outboard")).toBe(store);
  });

  it("guards the store Outboard is given", async () => {
    const { outboard, store } = testOutboard();
    await client(outboard).call("GET", "/outboard/api/session");
    await expect(store.commit("main", [{ path: "outboard/mods/index.tsx", content: bytes("x") }], "m", author)).rejects.toBeInstanceOf(SiteModsWriteError);
  });

  it("builds the folder into one module on Outboard's React and its own @nocodesupplyco/outboard/mods", async () => {
    const built = await buildSiteMods(modsDir({ "index.tsx": TAB }));
    expect(built).not.toBeNull();
    const js = new TextDecoder().decode(built!.bytes);
    expect(js).toContain("__outboard");
    expect(js).not.toMatch(/from\s*["']react["']/);
    expect(built!.version).toMatch(/^[0-9a-f]{12}$/);
  }, 30_000);

  it("is nothing without an entry, and a builder keeps a failed build quiet", async () => {
    expect(await buildSiteMods(modsDir({ "notes.md": "hi" }))).toBeNull();
    const broken = siteModsBuilder(modsDir({ "index.ts": "export const = ;" }));
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await broken()).toBeNull();
    } finally {
      console.warn = warn;
    }
    expect(await siteModsBuilder(join(tmpdir(), "no-such-outboard-ui"))()).toBeNull();
  }, 30_000);

  it("serves the build beside the overlay and names its version in the session", async () => {
    const built = { bytes: bytes("export {};"), version: "abc123abc123" };
    const { outboard } = testOutboard({ siteMods: async () => built });
    const res = await client(outboard).call("GET", "/outboard/mods.js?v=abc123abc123");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
    expect(res.headers.get("cache-control")).toMatch(/immutable/);
    expect(await res.text()).toBe("export {};");
  });
});
