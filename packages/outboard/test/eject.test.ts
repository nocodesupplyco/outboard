// Eject: a site takes one of Outboard's panels into its repository,
// builds it against @nocodesupplyco/outboard/mods/internal, and doctor shows and merges
// what changed in Outboard since.

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { PIECES, doctor, eject, missingInternals, rewriteImports } from "../src/node/eject.js";

const PIECES_FILES = () => Object.values(PIECES).map((p) => p.file);
import { buildSiteMods } from "../src/server/site-mods.js";

const overlay = join(import.meta.dirname, "../src/overlay");

describe("eject", () => {
  it("internal is current, and offers every name the pieces and their indexes import", async () => {
    const { internalSource } = await import("../scripts/internal.mjs");
    expect(readFileSync(join(overlay, "internal.ts"), "utf8")).toBe(internalSource());
    const outboard = mkdtempSync(join(tmpdir(), "outboard-eject-names-"));
    for (const [name, piece] of Object.entries(PIECES)) {
      eject(outboard, name);
      for (const f of [piece.file.split("/").pop()!, "index.tsx"]) expect(missingInternals(readFileSync(join(outboard, "mods/ejected", name, f), "utf8")), `${name}/${f}`).toEqual([]);
    }
    expect(PIECES_FILES()).toEqual((await import("../scripts/internal.mjs")).PIECE_FILES);
  });

  it("points a copy's relative imports at the internal modules", () => {
    const text = `import { a } from "./actions.js";\nimport type { T } from "../server/types.js";\nconst m = import("./ui/icons.js");\nimport { useState } from "react";`;
    expect(rewriteImports("overlay/content.tsx", text)).toBe(
      `import { a } from "@nocodesupplyco/outboard/mods/internal/overlay/actions";\nimport type { T } from "@nocodesupplyco/outboard/mods/internal/server/types";\nconst m = import("@nocodesupplyco/outboard/mods/internal/overlay/ui/icons");\nimport { useState } from "react";`,
    );
  });

  it("copies a piece, imports it from the folder's index, and builds it on the overlay's own modules", async () => {
    const outboard = mkdtempSync(join(tmpdir(), "outboard-eject-"));
    const { files: wrote } = eject(outboard, "inbox");
    expect(wrote.map((f) => relative(outboard, f)).sort()).toEqual(["mods/ejected/inbox/inbox.tsx", "mods/ejected/inbox/index.tsx", "mods/index.tsx"]);
    expect(readFileSync(join(outboard, "mods/index.tsx"), "utf8")).toContain('import "./ejected/inbox";');
    expect(() => eject(outboard, "inbox")).toThrow(/already ejected/);
    expect(() => eject(outboard, "pill")).toThrow(/No piece/);
    // A second piece joins the same index once.
    eject(outboard, "settings");
    eject(outboard, "settings", { force: true });
    expect(readFileSync(join(outboard, "mods/index.tsx"), "utf8").match(/ejected\/settings/g)).toHaveLength(1);

    const built = await buildSiteMods(join(outboard, "mods"));
    expect(built!.version).toMatch(/^[0-9a-f]{12}i$/);
    const js = new TextDecoder().decode(built!.bytes);
    expect(js).toContain('"overlay/panel-registry"');
    expect(js).toContain('"overlay/store"');
  }, 60_000);

  it("ejects every piece it names", () => {
    const outboard = mkdtempSync(join(tmpdir(), "outboard-eject-all-"));
    for (const name of Object.keys(PIECES)) eject(outboard, name);
    for (const [name, piece] of Object.entries(PIECES)) {
      const index = readFileSync(join(outboard, "mods/ejected", name, "index.tsx"), "utf8");
      expect(index).toContain(`panelById(${JSON.stringify(piece.panel)})`);
      const copy = readFileSync(join(outboard, "mods/ejected", name, piece.file.split("/").pop()!), "utf8");
      for (const use of piece.uses) expect(copy, `${name} exports ${use}`).toMatch(new RegExp(`export (function|const) ${use}\\b`));
    }
  });

  it("doctor: up to date, then Outboard's change shown and merged beside the site's own", () => {
    const outboard = mkdtempSync(join(tmpdir(), "outboard-doctor-"));
    expect(doctor(outboard)).toEqual([]);
    eject(outboard, "thread");
    expect(doctor(outboard)).toMatchObject([{ piece: "thread", changed: false, missing: [], diff: "" }]);

    // As if this piece were ejected from an older Outboard: its first line differed then.
    const dir = join(outboard, "mods/ejected/thread");
    const now = readFileSync(join(dir, "thread.tsx"), "utf8");
    const [first, ...rest] = now.split("\n");
    const older = ["// an older first line", ...rest].join("\n");
    writeFileSync(join(dir, ".upstream/thread.tsx"), older);
    // The site changed its copy near the end.
    writeFileSync(join(dir, "thread.tsx"), ["// an older first line", ...rest, "// the site's own line"].join("\n"));

    const seen = doctor(outboard);
    expect(seen[0]).toMatchObject({ changed: true });
    expect(seen[0]!.diff).toContain(`+${first}`);
    const merged = doctor(outboard, { merge: true });
    expect(merged[0]).toMatchObject({ changed: true, conflicts: 0 });
    const mine = readFileSync(join(dir, "thread.tsx"), "utf8");
    expect(mine.startsWith(first!)).toBe(true);
    expect(mine).toContain("// the site's own line");
    expect(doctor(outboard)[0]).toMatchObject({ changed: false });
    expect(existsSync(join(dir, ".upstream/thread.tsx.new"))).toBe(false);
  });

  it("doctor names an internal module the copy imports that this version doesn't have", () => {
    const outboard = mkdtempSync(join(tmpdir(), "outboard-doctor-gone-"));
    eject(outboard, "thread");
    const file = join(outboard, "mods/ejected/thread/thread.tsx");
    writeFileSync(file, `import { x } from "@nocodesupplyco/outboard/mods/internal/overlay/retired";\n${readFileSync(file, "utf8")}`);
    writeFileSync(file, `import { notOffered } from "@nocodesupplyco/outboard/mods/internal/overlay/store";\n${readFileSync(file, "utf8")}`);
    expect(doctor(outboard)[0]!.missing).toEqual(["overlay/store › notOffered", "overlay/retired"]);
  });
});
