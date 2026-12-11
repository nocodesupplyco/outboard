// @vitest-environment jsdom
// The overlay's size on a touch screen and on a page laid out wider than a phone.

import { afterEach, describe, expect, it } from "vitest";
import { computeScale, scaleCss, setScale, TOUCH, u } from "../src/overlay/scale.js";

function device(opts: { coarse: boolean; landscape?: boolean; screen: [number, number]; laidOut: number }) {
  window.matchMedia = ((q: string) => ({ matches: q.includes("coarse") ? opts.coarse : q.includes("landscape") ? !!opts.landscape : false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window.screen, "width", { value: opts.screen[0], configurable: true });
  Object.defineProperty(window.screen, "height", { value: opts.screen[1], configurable: true });
  Object.defineProperty(document.documentElement, "clientWidth", { value: opts.laidOut, configurable: true });
}

afterEach(() => setScale(1));

describe("computeScale", () => {
  it("draws the design at 1.25 on a touch screen", () => {
    device({ coarse: true, screen: [390, 844], laidOut: 390 });
    expect(computeScale()).toBe(TOUCH);
    expect(TOUCH).toBe(1.25);
  });

  it("multiplies that by the page's width over the device's on a page laid out wider", () => {
    device({ coarse: true, screen: [390, 844], laidOut: 980 });
    expect(computeScale()).toBe(3.14);
    device({ coarse: true, landscape: true, screen: [390, 844], laidOut: 980 });
    expect(computeScale()).toBe(1.45);
  });

  it("is 1 with a mouse whatever the page", () => {
    device({ coarse: false, screen: [1440, 900], laidOut: 1280 });
    expect(computeScale()).toBe(1);
  });
});

describe("scaleCss and u", () => {
  it("multiplies the stylesheet's pixel lengths and nothing else", () => {
    expect(scaleCss(".a{padding:8px 12px;border:1px solid;width:calc(100% - 32px);opacity:.5;font:600 13px/1.4 x}", 2)).toBe(".a{padding:16px 24px;border:2px solid;width:calc(100% - 64px);opacity:.5;font:600 26px/1.4 x}");
    expect(scaleCss(".a{margin:-0.5px}", 2.51)).toBe(".a{margin:-1.25px}");
    expect(scaleCss(".a{top:8px}", 1)).toBe(".a{top:8px}");
  });

  it("scales the lengths the overlay's code places", () => {
    setScale(2.5);
    expect(u(8)).toBe(20);
    setScale(1);
    expect(u(8)).toBe(8);
  });
});
