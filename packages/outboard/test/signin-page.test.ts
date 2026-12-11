// The sign-in page in the dock's frame: Outboard and the version
// in the release row, a release colour drawn at random, and the version
// constant kept to package.json's.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RELEASE_HUES } from "../src/server/hues.js";
import { signInPage } from "../src/server/signin.js";
import { normalizeConfig } from "../src/server/config.js";
import { VERSION } from "../src/server/version.js";

const page = () => signInPage({ base: "/outboard", siteName: "Meridian", next: "/" });

describe("the sign-in page", () => {
  it("names Outboard and its version in the dock's head", () => {
    const html = page();
    expect(html).toContain(">Outboard</span>");
    expect(html).toContain(`>v${VERSION}</span>`);
  });

  it("opens on a release colour", () => {
    const hues = new Set<string>();
    for (let i = 0; i < 60; i++) hues.add(/data-hue="([a-z]+)"/.exec(page())![1]!);
    for (const hue of hues) expect(["green", ...RELEASE_HUES]).toContain(hue);
    expect(hues.size).toBeGreaterThan(1);
  });

  it("keeps the version to package.json's", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });

  it("shows the site's logo, and says where signing in leads when it is a gated page", () => {
    const plain = page();
    expect(plain).not.toContain('class="logo"');
    expect(plain).toContain("<h1>Sign in to comment</h1>");
    const html = signInPage({ base: "/outboard", siteName: "Meridian", next: "/analytics", logo: { light: "/logo.svg", dark: "/logo-dark.svg" }, going: "Analytics" });
    expect(html).toContain('<source srcset="/logo-dark.svg" media="(prefers-color-scheme: dark)"><img src="/logo.svg" alt="Meridian">');
    expect(html).toContain("<h1>Sign in to see Analytics</h1>");
    expect(html).toContain("Analytics is for Meridian’s team.");
    expect(signInPage({ base: "/outboard", siteName: "Meridian", next: "/analytics", signedInAs: "Ana", going: "Analytics" })).toContain(">Continue to Analytics</a>");
  });

  it("takes a logo that is a path on the site or an https URL, and nothing else", () => {
    const logo = (v: unknown) => normalizeConfig({ site: { name: "M", url: "", logo: v } }).site.logo;
    expect(logo("/logo.svg")).toBe("/logo.svg");
    expect(logo("https://cdn.example/logo.png")).toBe("https://cdn.example/logo.png");
    expect(logo({ light: "/a.svg", dark: "/b.svg" })).toEqual({ light: "/a.svg", dark: "/b.svg" });
    for (const bad of ["//evil.example/x.svg", "javascript:alert(1)", "http://x/y.png", '/a" onerror="x', { light: "/a.svg" }]) expect(logo(bad)).toBeUndefined();
  });
});
