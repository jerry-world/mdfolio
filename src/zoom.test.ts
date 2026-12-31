import { describe, expect, it } from "vitest";
import { clampZoom, gestureZoomFactor, parseZoom, pinchZoom, stepZoom, wheelZoomFactor } from "./zoom";

describe("zoom", () => {
  it("moves to the nearest step from a pinched level", () => {
    expect(stepZoom(1.14, 1)).toBe(1.2);
    expect(stepZoom(1.14, -1)).toBe(1.1);
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.67, -1)).toBe(0.67);
  });

  it("keeps pinching inside the range and settles on 100%", () => {
    expect(clampZoom(9)).toBe(2);
    expect(clampZoom(0.1)).toBe(0.67);
    expect(pinchZoom(1.015)).toBe(1);
    expect(pinchZoom(1.234)).toBe(1.23);
  });

  it("limits a mouse wheel notch to about ten percent", () => {
    expect(wheelZoomFactor(-120)).toBeCloseTo(1.105, 2);
    expect(wheelZoomFactor(120)).toBeCloseTo(0.905, 2);
  });

  it("amplifies a trackpad pinch symmetrically", () => {
    expect(gestureZoomFactor(1)).toBe(1);
    expect(gestureZoomFactor(1.3)).toBeGreaterThan(1.4);
    expect(gestureZoomFactor(1.3) * gestureZoomFactor(1 / 1.3)).toBeCloseTo(1);
  });

  it("reads the new value first and falls back to the old step index", () => {
    expect(parseZoom("1.23", "4")).toBe(1.23);
    expect(parseZoom(null, "6")).toBe(1.2);
    expect(parseZoom(null, null)).toBe(1);
    expect(parseZoom("broken", "99")).toBe(1);
  });
});
