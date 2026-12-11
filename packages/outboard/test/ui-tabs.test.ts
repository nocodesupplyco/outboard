// outboard.json › ui.tabs: the pill's tabs, in order, each a handle or
// a handle with a name; Settings always stays.

import { describe, expect, it } from "vitest";
import { parseUi } from "../src/server/ui.js";

const read = (tabs: unknown) => {
  const warned: string[] = [];
  return { ui: parseUi({ tabs }, (m) => warned.push(m)), warned };
};

describe("outboard.json › ui.tabs", () => {
  it("keeps the order, a handle or a handle with a label", () => {
    const { ui, warned } = read(["content", { show: "chat", label: "Feedback" }, "inbox", "settings"]);
    expect(ui.tabs).toEqual([{ show: "content" }, { show: "chat", label: "Feedback" }, { show: "inbox" }, { show: "settings" }]);
    expect(warned).toEqual([]);
  });

  it("keeps Settings on the pill, last, when it is left out", () => {
    const { ui, warned } = read(["chat", "content"]);
    expect(ui.tabs?.map((t) => t.show)).toEqual(["chat", "content", "settings"]);
    expect(warned).toHaveLength(1);
  });

  it("drops a bad handle and a second of the same, and keeps a site's own handle", () => {
    const { ui, warned } = read(["chat", "Chat!", "chat", { show: "launch-checklist" }, 4, "settings"]);
    expect(ui.tabs?.map((t) => t.show)).toEqual(["chat", "launch-checklist", "settings"]);
    expect(warned).toHaveLength(3);
  });

  it("leaves Outboard's own tabs when the list is empty or not a list", () => {
    expect(read([]).ui.tabs).toBeUndefined();
    expect(read("chat").ui.tabs).toBeUndefined();
    expect(parseUi({}).tabs).toBeUndefined();
  });

  it("ignores a label that isn't words", () => {
    const { ui, warned } = read([{ show: "inbox", label: "  " }, "settings"]);
    expect(ui.tabs?.[0]).toEqual({ show: "inbox" });
    expect(warned).toHaveLength(1);
  });
});
