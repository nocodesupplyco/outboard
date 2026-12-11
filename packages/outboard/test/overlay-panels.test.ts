// The dock's panels as a list: the pill's order, a panel replaced by
// its id, one placed before another, and which panel a view belongs to.

import { describe, expect, it } from "vitest";
import { panelById, panelFor, panels, registerPanel, type PanelDef } from "../src/overlay/panel-registry.js";

const def = (id: string, owns: PanelDef["owns"]): PanelDef => ({
  id,
  label: id,
  icon: () => null,
  owns,
  open: () => ({ kind: owns[0]! }) as never,
  isHome: () => true,
  Body: () => null,
});

describe("the dock's panels", () => {
  it("keeps the order they were registered in, replaces by id in place, and places before another", () => {
    registerPanel(def("comments", ["list", "thread"]));
    registerPanel(def("settings", ["settings"]));
    registerPanel(def("alerts", ["alerts", "alert"]), "settings");
    expect(panels().map((p) => p.id)).toEqual(["comments", "alerts", "settings"]);
    // Registered again (an ejected piece), it keeps its place; told where, it moves.
    registerPanel({ ...def("alerts", ["alerts", "alert"]), label: "Inbox" });
    expect(panels().map((p) => p.id)).toEqual(["comments", "alerts", "settings"]);
    expect(panelById("alerts")?.label).toBe("Inbox");
    registerPanel(def("settings", ["settings"]), "comments");
    expect(panels().map((p) => p.id)).toEqual(["settings", "comments", "alerts"]);
  });

  it("finds the panel a view belongs to, and none for a release's review", () => {
    expect(panelFor({ kind: "thread", id: "main/1" })?.id).toBe("comments");
    expect(panelFor({ kind: "alert", id: "x" })?.id).toBe("alerts");
    expect(panelFor({ kind: "release", slug: "spring" })).toBeNull();
  });
});
