import { describe, expect, it } from "vitest";
import { PRESENCE_TTL_MS, PresenceBoard } from "../src/server/presence.js";
import { client, signIn, testOutboard } from "./helpers.js";

describe("PresenceBoard", () => {
  const cobie = { handle: "cobie", name: "Cobie Moss" };
  const beat = (tab: string, page = "/", state: "viewing" | "commenting" = "viewing") => ({ tab, page, scope: "main", state });

  it("lists one entry per person, their latest tab, newest first", () => {
    const b = new PresenceBoard();
    b.beat(cobie, beat("t1", "/"), 1000);
    b.beat({ handle: "ana", name: "Ana Ruiz" }, beat("a1", "/about"), 2000);
    b.beat(cobie, beat("t2", "/pricing", "commenting"), 3000);
    const list = b.list(3500);
    expect(list.map((p) => [p.handle, p.page, p.state])).toEqual([
      ["cobie", "/pricing", "commenting"],
      ["ana", "/about", "viewing"],
    ]);
  });

  it("forgets a tab whose beats stopped, and a tab that left", () => {
    const b = new PresenceBoard();
    b.beat(cobie, beat("t1"), 0);
    b.beat({ handle: "ana", name: "Ana Ruiz" }, beat("a1"), 0);
    b.leave("ana", "a1");
    expect(b.list(PRESENCE_TTL_MS - 1).map((p) => p.handle)).toEqual(["cobie"]);
    expect(b.list(PRESENCE_TTL_MS + 1)).toEqual([]);
  });
});

describe("POST /outboard/api/presence", () => {
  it("records a beat and answers with everyone present", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    await cobie.json("POST", "/outboard/api/presence", { tab: "tab-cobie", page: "/pricing", title: "Pricing · Meridian", scope: "main", state: "commenting" });
    const res = await ana.json<{ people: { handle: string; page: string; state: string }[] }>("POST", "/outboard/api/presence", { tab: "tab-ana1", page: "/", scope: "main" });
    expect(res.status).toBe(200);
    expect(res.body.people.map((p) => [p.handle, p.page, p.state])).toEqual([
      ["ana", "/", "viewing"],
      ["cobie", "/pricing", "commenting"],
    ]);
    const left = await cobie.json<{ people: { handle: string }[] }>("POST", "/outboard/api/presence", { tab: "tab-cobie", leaving: true });
    expect(left.body.people.map((p) => p.handle)).toEqual(["ana"]);
  });

  it("puts the later of two beats in the same instant first", async () => {
    const { PresenceBoard } = await import("../src/server/presence.js");
    const board = new PresenceBoard();
    board.beat({ handle: "cobie", name: "Cobie" }, { tab: "t1", page: "/pricing", scope: "main", state: "viewing" }, 1000);
    board.beat({ handle: "ana", name: "Ana" }, { tab: "t2", page: "/", scope: "main", state: "viewing" }, 1000);
    board.beat({ handle: "ana", name: "Ana" }, { tab: "t3", page: "/about", scope: "main", state: "viewing" }, 1000);
    expect(board.list(1000).map((p) => [p.handle, p.page])).toEqual([
      ["ana", "/about"],
      ["cobie", "/pricing"],
    ]);
  });

  it("says where someone is typing, and forgets it when they stop", async () => {
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const ana = await signIn(outboard, "ana@example.com");
    type Answer = { people: { handle: string; where?: { field?: string; entry?: string } }[] };
    await cobie.json("POST", "/outboard/api/presence", { tab: "tab-cobie", page: "/pricing", scope: "main", state: "editing", at: { field: "pages/pricing#b3.text", junk: "x".repeat(400) } });
    const seen = await ana.json<Answer>("POST", "/outboard/api/presence", { tab: "tab-ana1", page: "/pricing", scope: "main", at: { entry: "x".repeat(400) } });
    expect(seen.body.people.find((p) => p.handle === "cobie")?.where).toEqual({ field: "pages/pricing#b3.text" });
    // Too long to be a field: dropped, and nothing else said.
    expect(seen.body.people.find((p) => p.handle === "ana")?.where).toBeUndefined();
    await cobie.json("POST", "/outboard/api/presence", { tab: "tab-cobie", page: "/pricing", scope: "main", state: "editing" });
    const after = await ana.json<Answer>("POST", "/outboard/api/presence", { tab: "tab-ana1", page: "/pricing", scope: "main" });
    expect(after.body.people.find((p) => p.handle === "cobie")?.where).toBeUndefined();
  });

  it("needs a session and a tab id", async () => {
    const { outboard } = testOutboard();
    expect((await client(outboard).json("POST", "/outboard/api/presence", { tab: "tab-x1" })).status).toBe(401);
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("POST", "/outboard/api/presence", { page: "/" })).status).toBe(400);
  });
});
