import { describe, expect, it } from "vitest";
import { EMPTY_THEME, ThemeDocSchema, themeCss, themeVariables } from "../src/index.js";

// The theme: values by the pairing's variable names, one rule on :root.

describe("the theme record", () => {
  it("takes names without the -- and values that are one CSS token or a number", () => {
    expect(ThemeDocSchema.safeParse({ $schema: "corpus/theme/v0.1", vars: { "theme-accent": "#d14424", "h1-size-max": 6 } }).success).toBe(true);
    expect(ThemeDocSchema.safeParse({ $schema: "corpus/theme/v0.1", vars: { "--theme-accent": "#d14424" } }).success).toBe(false);
    expect(ThemeDocSchema.safeParse({ $schema: "corpus/theme/v0.1", vars: { "theme-accent": "red; } body { display: none" } }).success).toBe(false);
    expect(ThemeDocSchema.safeParse({ $schema: "corpus/theme/v0.1", vars: { x: "" } }).success).toBe(false);
  });

  it("writes one rule, and nothing when nothing is set", () => {
    expect(themeCss(EMPTY_THEME)).toBe("");
    expect(themeCss(null)).toBe("");
    expect(themeCss({ $schema: "corpus/theme/v0.1", vars: { "theme-accent": "#0073e6", "h1-weight": 600 } })).toBe(":root{--theme-accent:#0073e6;--h1-weight:600}");
    expect(themeCss({ $schema: "corpus/theme/v0.1", vars: { "theme-accent": "#0073e6" } }, ".k-page")).toBe(".k-page{--theme-accent:#0073e6}");
  });

  it("walks a declaration depth first", () => {
    const groups = [{ id: "a", label: "A", variables: [{ name: "x", label: "X", kind: "text" as const, default: "1" }], groups: [{ id: "b", label: "B", variables: [{ name: "y", label: "Y", kind: "number" as const, default: 2 }] }] }];
    expect(themeVariables(groups).map((v) => v.name)).toEqual(["x", "y"]);
  });
});
