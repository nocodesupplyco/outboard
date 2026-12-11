// Settings › Connect your AI's Add to Claude: Claude's own add-a-connector
// box with the site's name and address filled in, for a public address only.

import { describe, expect, it } from "vitest";
import { addToClaude } from "../src/overlay/connect.js";

describe("Add to Claude", () => {
  it("fills in Claude's add-a-connector box with the site's name and address", () => {
    const link = new URL(addToClaude("https://example.com/outboard/mcp", "Meridian & Co")!);
    expect(`${link.origin}${link.pathname}`).toBe("https://claude.ai/customize/connectors");
    expect(Object.fromEntries(link.searchParams)).toEqual({ modal: "add-custom-connector", connectorName: "Meridian & Co (Outboard)", connectorUrl: "https://example.com/outboard/mcp" });
  });
  it("offers nothing for an address Claude can't reach", () => {
    expect(addToClaude("http://localhost:4321/outboard/mcp", "Dev")).toBeNull();
  });
});
