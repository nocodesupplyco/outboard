import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../src/server/config.js";
import { signInPage } from "../src/server/signin.js";
import { parseTheme, THEME_TOKENS, themeDeclarations, themeSheet, withScheme } from "../src/server/theme.js";

describe("theme", () => {
  it("keeps the base tokens a site sets and reports the rest", () => {
    const warnings: string[] = [];
    const theme = parseTheme(
      {
        color: { hue: 250, saturation: 0.5, light: "#ffffff", dark: "oklch(0.2 0.01 250)", scheme: "dark" },
        font: { primary: '"Inter", system-ui, sans-serif', accent: "url(x)", size: "13px" },
        radius: { base: "6px" },
        space: { unit: "4em" },
        extra: true,
      },
      (m) => warnings.push(m),
    );
    expect(theme).toEqual({
      color: { hue: 250, saturation: 0.5, light: "#ffffff", dark: "oklch(0.2 0.01 250)", scheme: "dark" },
      font: { primary: '"Inter", system-ui, sans-serif', size: "13px" },
      radius: { base: "6px" },
    });
    expect(warnings).toHaveLength(2);
    expect(warnings.join(" ")).toMatch(/font\.accent/);
    expect(warnings.join(" ")).toMatch(/space\.unit/);
  });

  it("rejects values that could break out of a rule", () => {
    expect(parseTheme({ color: { light: "red; } body { color: red" }, font: { primary: "</style><script>" } })).toEqual({});
    expect(parseTheme({ color: { hue: 400, saturation: -1 } })).toEqual({});
  });

  it("writes a theme as the public custom properties", () => {
    expect(themeDeclarations({ color: { hue: 250 }, radius: { base: "6px" } })).toBe("--outboard-color-hue: 250; --outboard-radius-base: 6px;");
    expect(Object.values(THEME_TOKENS).map(([p]) => p)).toEqual([
      "--outboard-color-hue",
      "--outboard-color-saturation",
      "--outboard-color-light",
      "--outboard-color-dark",
      "--outboard-color-scheme",
      "--outboard-font-primary",
      "--outboard-font-accent",
      "--outboard-font-size",
      "--outboard-radius-base",
      "--outboard-space-unit",
    ]);
  });

  it("derives every token from the base ones, and scales lengths by the zoom", () => {
    const sheet = themeSheet(":host");
    expect(sheet).toContain("--outboard-radius-base: 4px;");
    expect(sheet).toContain("--rdock: calc(var(--r) * 2)");
    expect(sheet).toContain("--h: calc(var(--lh) + calc(10px * var(--outboard-zoom)))");
    // The release colours turn with the base hue.
    expect(sheet).toMatch(/--rel-teal: oklch\(0\.53 calc\(0\.08 \* var\(--outboard-color-saturation\)\) calc\(var\(--outboard-color-hue\) \+ 33\)\)/);
    expect(sheet).toContain("--rel-green: oklch(0.517 calc(0.103 * var(--outboard-color-saturation)) var(--outboard-color-hue))");
    // No neutral is a literal: each is the light, the dark, or a mix of them.
    expect(sheet).toMatch(/--paper: color-mix\(in oklab, var\(--outboard-color-light\) 13\.1%, #fff\)/);
    expect(sheet).not.toMatch(/--(muted|faint|surface|shell|rule-c): #/);
  });

  it("fixes the colour scheme when a theme asks", () => {
    const css = "a{} @media (prefers-color-scheme: dark) { a{} }";
    expect(withScheme(css, "dark")).toContain("(min-width: 0px)");
    expect(withScheme(css, "light")).toContain("(max-width: 0px)");
    expect(withScheme(css, "auto")).toBe(css);
  });

  it("reads theme from outboard.json and puts it on the sign-in page", () => {
    const config = normalizeConfig({ site: { name: "S" }, theme: { color: { hue: 30, scheme: "light" } } });
    expect(config.theme).toEqual({ color: { hue: 30, scheme: "light" } });
    expect(normalizeConfig({ site: { name: "S" } }).theme).toBeUndefined();
    const html = signInPage({ base: "/outboard", siteName: "S", next: "/", theme: config.theme });
    expect(html).toContain(":root { --outboard-color-hue: 30; --outboard-color-scheme: light; }");
    expect(html).not.toContain("prefers-color-scheme: dark");
  });
});
