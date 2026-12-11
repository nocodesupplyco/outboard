// Device preview: the site as the other kind of device. A comment
// opens at the size it was made at; a phone frame stays inside its stage;
// a desktop frame's camera fits, pinches about a point and pans, and a drag
// past its edge scrolls its page.

import { describe, expect, it } from "vitest";
import { clampCamera, clampSize, deviceOf, DESKTOP_PRESETS, fitCamera, fitZoom, freshPreview, MAX_SIZE, MAX_ZOOM, panBy, pannable, PHONE, PHONE_MIN, PHONE_PRESETS, PHONE_SIDE, PHONE_TOP, phoneZoom, presetOf, previewForComment, zoomAt } from "../src/overlay/device.js";

describe("which device", () => {
  it("is a phone up to Outboard's compact width", () => {
    expect(deviceOf(390)).toBe("phone");
    expect(deviceOf(600)).toBe("phone");
    expect(deviceOf(768)).toBe("desktop");
    expect(freshPreview("phone")).toEqual({ device: "phone", width: 390, height: 844 });
    expect(freshPreview("desktop")).toEqual({ device: "desktop", width: 1440, height: 900 });
  });

  it("opens a comment at the size it was made at", () => {
    const phone = { width: 375, height: 667 };
    const desk = { width: 1280, height: 800 };
    // On a desktop: a phone's comment opens the phone preview at its size; a desktop's needs nothing.
    expect(previewForComment(phone, false, null)).toEqual({ device: "phone", width: 375, height: 667 });
    expect(previewForComment(desk, false, null)).toBeUndefined();
    // Already previewing a phone: a phone's comment stays; a desktop's goes back to the window.
    expect(previewForComment(phone, false, freshPreview("phone"))).toBeUndefined();
    expect(previewForComment(desk, false, freshPreview("phone"))).toBeNull();
    // On a phone, the other way round.
    expect(previewForComment(desk, true, null)).toEqual({ device: "desktop", width: 1280, height: 800 });
    expect(previewForComment(phone, true, null)).toBeUndefined();
    expect(previewForComment(phone, true, freshPreview("desktop"))).toBeNull();
    // A comment that never said: nothing changes.
    expect(previewForComment(undefined, false, null)).toBeUndefined();
    expect(previewForComment({ width: 0, height: 0 }, true, null)).toBeUndefined();
  });
});

describe("a phone frame on a desktop", () => {
  it("takes any size typed or dragged, between a small phone and MAX_SIZE", () => {
    expect(clampSize({ width: 200, height: 100 })).toEqual(PHONE_MIN);
    expect(clampSize({ width: 9000, height: 600 })).toEqual({ width: MAX_SIZE, height: 600 });
    expect(clampSize({ width: 820.4, height: 700.6 })).toEqual({ width: 820, height: 701 });
    expect(clampSize({ width: Number.NaN, height: 700 })).toEqual({ width: PHONE_MIN.width, height: 700 });
  });

  it("shrinks to fit its stage, never grows past its own size", () => {
    const stage = { width: 1440, height: 900 };
    const room = 900 - PHONE_TOP - 96;
    expect(phoneZoom(PHONE, stage, 96)).toBeCloseTo(room / 844);
    expect(phoneZoom({ width: 375, height: 600 }, stage, 96)).toBe(1);
    // A tablet on a laptop: as tall as the stage allows.
    expect(phoneZoom({ width: 820, height: 1180 }, stage, 96)).toBeCloseTo(room / 1180);
    // Wider than the stage: as wide as it allows, room kept for the handles.
    expect(phoneZoom({ width: 2000, height: 600 }, stage, 96)).toBeCloseTo((1440 - PHONE_SIDE * 2) / 2000);
  });

  it("names the common devices, and nothing else", () => {
    expect(presetOf(PHONE, "phone")?.name).toBe("iPhone 14");
    expect(presetOf({ width: 820, height: 1180 }, "phone")?.name).toBe("iPad Air");
    expect(presetOf({ width: 600, height: 844 }, "phone")).toBeNull();
    expect(presetOf({ width: 1440, height: 900 }, "desktop")?.name).toBe("Desktop");
    expect(presetOf(PHONE, "desktop")).toBeNull();
    expect(new Set(PHONE_PRESETS.map((p) => `${p.width}x${p.height}`)).size).toBe(PHONE_PRESETS.length);
    expect(DESKTOP_PRESETS.every((p) => deviceOf(p.width) === "desktop")).toBe(true);
  });
});

describe("a desktop frame on a phone", () => {
  const frame = { width: 1440, height: 900 };
  const stage = { width: 390, height: 700 };

  it("fits the width, centred, and never shrinks past fit or grows past full size and a half", () => {
    const fit = fitCamera(frame, stage);
    expect(fit.z).toBeCloseTo(fitZoom(frame, stage));
    expect(fit.z).toBeCloseTo((390 - 16) / 1440);
    expect(fit.x).toBeCloseTo(8);
    expect(fit.y).toBeCloseTo((700 - 900 * fit.z) / 2);
    expect(clampCamera({ z: 0.01, x: 0, y: 0 }, frame, stage).z).toBeCloseTo(fit.z);
    expect(clampCamera({ z: 9, x: 0, y: 0 }, frame, stage).z).toBe(MAX_ZOOM);
    // A small frame needs no shrinking.
    expect(fitZoom({ width: 300, height: 200 }, stage)).toBe(1);
  });

  it("pinches about the point under the fingers", () => {
    const fit = fitCamera(frame, stage);
    const at = { x: 100, y: 350 };
    const page = { x: (at.x - fit.x) / fit.z, y: (at.y - fit.y) / fit.z };
    const zoomed = zoomAt(fit, 1, at.x, at.y);
    expect(zoomed.z).toBe(1);
    expect(page.x * zoomed.z + zoomed.x).toBeCloseTo(at.x);
    expect(page.y * zoomed.z + zoomed.y).toBeCloseTo(at.y);
  });

  it("never leaves a gap at an edge once larger than the screen", () => {
    const c = clampCamera({ z: 1, x: 200, y: 300 }, frame, stage);
    expect(c).toEqual({ z: 1, x: 0, y: 0 });
    const far = clampCamera({ z: 1, x: -5000, y: -5000 }, frame, stage);
    expect(far).toEqual({ z: 1, x: 390 - 1440, y: 700 - 900 });
  });

  it("drags the frame first, and scrolls its page with what is left", () => {
    const fit = fitCamera(frame, stage);
    expect(pannable(fit, frame, stage)).toBe(false);
    // Shrunk to fit, a drag up scrolls the page down, in its own pixels.
    const up = panBy(fit, 0, -26, frame, stage);
    expect(up.camera).toEqual(fit);
    expect(up.scroll).toBeCloseTo(26 / fit.z);
    // At full size, the frame moves until its edge, then the page scrolls.
    const full = { z: 1, x: -100, y: -150 };
    expect(pannable(full, frame, stage)).toBe(true);
    const moved = panBy(full, 40, -100, frame, stage);
    expect(moved.camera).toEqual({ z: 1, x: -60, y: -200 });
    expect(moved.scroll).toBeCloseTo(50);
    const sideways = panBy(full, -30, 0, frame, stage);
    expect(sideways).toEqual({ camera: { z: 1, x: -130, y: -150 }, scroll: 0 });
  });
});
