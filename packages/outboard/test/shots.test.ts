import { describe, expect, it } from "vitest";
import { cleanShot, memoryShots, shotPath } from "../src/server/shots.js";
import { client, signIn, testOutboard } from "./helpers.js";

// The first bytes of a WebP and of a PNG, as data URLs.
const webp = `data:image/webp;base64,${btoa("RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00")}AAAA`;
const png = `data:image/png;base64,${btoa("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")}`;

describe("cleanShot", () => {
  it("keeps a WebP or PNG with its length and colours", () => {
    expect(cleanShot({ url: webp, height: 3200.4, tone: { bg: "rgb(10, 10, 10)", fg: "#fff" } }, 7)).toEqual({ url: webp, height: 3200, tone: { bg: "rgb(10, 10, 10)", fg: "#fff" }, at: 7 });
    expect(cleanShot({ url: png, height: 900 }, 7)).toEqual({ url: png, height: 900, at: 7 });
  });

  it("refuses what isn't a picture: another type, bytes that don't match the label, no length, too large", () => {
    expect(cleanShot({ url: "data:text/html;base64,PGI+", height: 900 }, 0)).toBeNull();
    expect(cleanShot({ url: webp.replace("image/webp", "image/png"), height: 900 }, 0)).toBeNull();
    expect(cleanShot({ url: `data:image/svg+xml;base64,${btoa("<svg onload=alert(1)>")}`, height: 900 }, 0)).toBeNull();
    expect(cleanShot({ url: webp }, 0)).toBeNull();
    expect(cleanShot({ url: webp + "A".repeat(1_500_000), height: 900 }, 0)).toBeNull();
  });

  it("drops colours that aren't colours", () => {
    expect(cleanShot({ url: webp, height: 900, tone: { bg: "url(javascript:1);", fg: "#fff" } }, 0)?.tone).toBeUndefined();
  });
});

describe("shotPath", () => {
  it("is the page's path alone", () => {
    expect(shotPath("/pricing/?a=1#b")).toBe("/pricing");
    expect(shotPath("/")).toBe("/");
    expect(shotPath("//evil.example")).toBeNull();
    expect(shotPath("pricing")).toBeNull();
  });
});

describe("memoryShots", () => {
  it("keeps the newest few", async () => {
    const keep = memoryShots(2);
    await keep.put("a", "1");
    await keep.put("b", "2");
    await keep.put("a", "3");
    await keep.put("c", "4");
    expect([await keep.get("a"), await keep.get("b"), await keep.get("c")]).toEqual(["3", null, "4"]);
  });
});

describe("/outboard/api/shots", () => {
  it("one browser leaves a page's picture, another reads it, by release and page", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    const put = await cobie.json<{ ok: boolean; at: number }>("PUT", "/outboard/api/shots", { scope: "main", path: "/pricing/", url: webp, height: 4100, tone: { bg: "#111", fg: "#eee" } });
    expect(put.status).toBe(200);
    const got = await ana.json<{ shot: { url: string; height: number; at: number } | null }>("GET", "/outboard/api/shots?scope=main&path=%2Fpricing");
    expect(got.body.shot).toMatchObject({ url: webp, height: 4100, tone: { bg: "#111", fg: "#eee" }, at: put.body.at });
    // Nothing newer than the one held: no picture travels.
    expect((await ana.json<{ shot: unknown }>("GET", `/outboard/api/shots?scope=main&path=%2Fpricing&since=${put.body.at}`)).body.shot).toBeNull();
    // Another page, another release: none.
    expect((await ana.json<{ shot: unknown }>("GET", "/outboard/api/shots?scope=main&path=%2F")).body.shot).toBeNull();
    expect((await ana.json<{ shot: unknown }>("GET", "/outboard/api/shots?scope=spring&path=%2Fpricing")).body.shot).toBeNull();
  });

  it("refuses what isn't a picture, and anyone signed out", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("PUT", "/outboard/api/shots", { scope: "main", path: "/", url: "data:text/html;base64,PGI+", height: 900 })).status).toBe(400);
    expect((await client(outboard).json("GET", "/outboard/api/shots?scope=main&path=%2F")).status).toBe(401);
  });

  it("nothing is committed", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const before = store.commits.length;
    await cobie.json("PUT", "/outboard/api/shots", { scope: "main", path: "/", url: webp, height: 900 });
    expect(store.commits.length).toBe(before);
  });
});
