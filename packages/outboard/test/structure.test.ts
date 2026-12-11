// Arranging the Content panel: folders made by hand and dragged
// orders, as operations both the overlay and the server apply, saved to
// outboard/structure.json for everyone.

import { describe, expect, it } from "vitest";
import { applyOps, checkOp, emptyStructure, normalizeStructure, serializeStructure, type StructureOp } from "../src/server/structure.js";
import { applyOrders, buildSections, handRows, rowKey, type Row } from "../src/overlay/content-sections.js";
import type { ContentIndex, IndexItem } from "../src/server/types.js";
import { signIn, testOutboard } from "./helpers.js";

const claim = (id: string, title: string): IndexItem => ({ kind: "claim", id, title });
const shape = (rows: Row[]): string[] => rows.map((r) => (r.kind === "item" ? r.item.id : `[${r.folder.name}: ${shape(r.folder.rows).join(", ")}]`));
const read = async (store: { read(b: string, p: string): Promise<Uint8Array | null> }, path: string) => JSON.parse(new TextDecoder().decode((await store.read("main", path))!));

describe("arranging operations", () => {
  it("makes, fills, nests, renames and deletes folders, what a deleted one held moving up", () => {
    let s = applyOps(emptyStructure(), [
      { op: "folder", section: "claims", id: "pricing", name: "Pricing" },
      { op: "folder", section: "claims", id: "plans", name: "Plans", in: "pricing" },
      { op: "move", section: "claims", keys: ["claim.a", "claim.b"], to: "plans" },
      { op: "move", section: "claims", keys: ["claim.b"], to: "pricing" },
      { op: "rename", section: "claims", id: "plans", name: "  Paid plans " },
    ]);
    expect(s.sections.claims!.folders).toEqual([
      { id: "pricing", name: "Pricing", items: ["claim.b"] },
      { id: "plans", name: "Paid plans", in: "pricing", items: ["claim.a"] },
    ]);
    s = applyOps(s, [{ op: "delete", section: "claims", id: "plans" }]);
    expect(s.sections.claims!.folders).toEqual([{ id: "pricing", name: "Pricing", items: ["claim.b", "claim.a"] }]);
  });

  it("never puts a folder inside itself, and ignores a move to a folder that's gone", () => {
    const s = applyOps(emptyStructure(), [
      { op: "folder", section: "claims", id: "a", name: "A" },
      { op: "folder", section: "claims", id: "b", name: "B", in: "a" },
      { op: "move", section: "claims", keys: ["folder:a"], to: "b" },
      { op: "move", section: "claims", keys: ["claim.x"], to: "gone" },
    ]);
    expect(s.sections.claims!.folders.find((f) => f.id === "a")?.in).toBeUndefined();
    expect(s.sections.claims!.folders.flatMap((f) => f.items)).toEqual([]);
  });

  it("keeps a level's order, and sorts it A to Z again with null", () => {
    let s = applyOps(emptyStructure(), [{ op: "order", section: "pages", level: "blog", keys: ["/blog/two", "/blog"] }]);
    expect(s.sections.pages!.orders).toEqual({ blog: ["/blog/two", "/blog"] });
    s = applyOps(s, [{ op: "order", section: "pages", level: "blog", keys: null }]);
    expect(serializeStructure(s)).toEqual({ $schema: "outboard/structure/v0.1", sections: {} });
  });

  it("reads a hand-edited file without failing, and refuses an operation it can't use", () => {
    const s = normalizeStructure({ sections: { claims: { folders: [{ id: "a", name: "A", in: "a", items: ["x", "x", 3] }, { id: "a", name: "Twin" }, { name: "No id" }], orders: { "": ["x"], "bad level!": ["y"] } }, "Bad Name": {} } });
    expect(s).toEqual({ sections: { claims: { folders: [{ id: "a", name: "A", items: ["x"] }], orders: { "": ["x"] } } } });
    expect(normalizeStructure(null)).toEqual(emptyStructure());
    expect(checkOp({ op: "folder", section: "claims", id: "a", name: "" })).toMatch(/name/);
    expect(checkOp({ op: "explode", section: "claims" })).toMatch(/op/);
    expect(checkOp({ op: "move", section: "claims", keys: ["claim.a"], to: null })).toBeNull();
  });
});

describe("the panel arranged", () => {
  const items = [claim("claim.price", "Team price"), claim("claim.soc2", "SOC 2"), claim("claim.free", "Free trial"), claim("claim.uptime", "Uptime")];
  const s = applyOps(emptyStructure(), [
    { op: "folder", section: "claims", id: "pricing", name: "Pricing" },
    { op: "folder", section: "claims", id: "empty", name: "Empty" },
    { op: "move", section: "claims", keys: ["claim.price", "claim.gone"], to: "pricing" },
  ]);

  it("puts things in their folders, keeps an empty folder, and leaves the rest A to Z", () => {
    expect(shape(handRows(items, s.sections.claims))).toEqual(["[Empty: ]", "claim.free", "[Pricing: claim.price]", "claim.soc2", "claim.uptime"]);
  });

  it("puts a dragged order first, and what it doesn't list after it", () => {
    const rows = handRows(items, s.sections.claims);
    const ordered = applyOrders(rows, { "": ["claim.uptime", "folder:pricing"] });
    expect(ordered.map(rowKey)).toEqual(["claim.uptime", "folder:pricing", "folder:empty", "claim.free", "claim.soc2"]);
  });

  it("builds a corpus site's sections with the arrangement the index carries", () => {
    const index: ContentIndex = { pages: [], corpus: { collections: [], items }, structure: applyOps(s, [{ op: "order", section: "claims", level: "", keys: ["claim.soc2"] }]) };
    const claims = buildSections(index).find((x) => x.id === "claims")!;
    expect(claims.hand).toBe(true);
    expect(shape(claims.rows)[0]).toBe("claim.soc2");
  });
});

describe("PUT /outboard/api/structure", () => {
  it("saves an editor's arrangement as one commit each, reads it back with the index, and refuses a commenter", async () => {
    const { outboard, store } = testOutboard();
    const ana = await signIn(outboard, "ana@example.com");
    const ops: StructureOp[] = [
      { op: "folder", section: "claims", id: "pricing", name: "Pricing" },
      { op: "move", section: "claims", keys: ["claim.price"], to: "pricing" },
    ];
    const saved = await ana.json("PUT", "/outboard/api/structure", { ops });
    expect(saved.status).toBe(200);
    expect(saved.body.structure.sections.claims.folders).toEqual([{ id: "pricing", name: "Pricing", items: ["claim.price"] }]);
    expect(await read(store, "outboard/structure.json")).toMatchObject({ $schema: "outboard/structure/v0.1", sections: { claims: { folders: [{ id: "pricing" }] } } });
    expect(store.commits.at(-1)).toMatchObject({ message: "Content: add the folder “Pricing” to claims", paths: ["outboard/structure.json"] });

    // A second person's change lands on the file as it now stands.
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("PUT", "/outboard/api/structure", { ops: [{ op: "rename", section: "claims", id: "pricing", name: "Prices" }] });
    expect((await read(store, "outboard/structure.json")).sections.claims.folders[0]).toEqual({ id: "pricing", name: "Prices", items: ["claim.price"] });
    expect(store.commits.at(-1)?.message).toBe("Content: rename “Pricing” to “Prices”");

    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("PUT", "/outboard/api/structure", { ops })).status).toBe(403);
    expect((await ana.json("PUT", "/outboard/api/structure", { ops: [] })).status).toBe(400);
    expect((await ana.json("PUT", "/outboard/api/structure", { ops: [{ op: "folder", section: "claims", id: "x", name: "" }] })).status).toBe(400);
  });
});
