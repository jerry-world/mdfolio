import { describe, expect, it } from "vitest";
import { ACTUAL_SIZE, clampScale, fitScale, MAX_SCALE, MIN_SCALE, renderScale, stepScale } from "./pdf-scale";

const A4 = { width: 595, height: 842 };

describe("PDF 배율", () => {
  it("폭·쪽·자동 맞춤", () => {
    expect(fitScale("width", A4, { width: 1190, height: 500 })).toBeCloseTo(2);
    expect(fitScale("page", A4, { width: 1190, height: 842 })).toBeCloseTo(1);
    expect(fitScale("auto", A4, { width: 1190, height: 500 })).toBeCloseTo(ACTUAL_SIZE * 1.25);
    expect(fitScale("auto", A4, { width: 400, height: 500 })).toBeCloseTo(400 / 595);
  });

  it("좁은 화면에서 큰 가로 쪽도 잘리지 않게 맞춘다", () => {
    const slide = { width: 1920, height: 1080 };
    for (const fit of ["auto", "width", "page"] as const) expect(fitScale(fit, slide, { width: 388, height: 700 })).toBeCloseTo(388 / 1920);
    expect(stepScale(ACTUAL_SIZE * 0.2, -1)).toBeCloseTo(ACTUAL_SIZE * 0.2);
  });

  it("단계 이동은 가장 가까운 다음 단계로 가고 끝에서 멈춘다", () => {
    expect(stepScale(ACTUAL_SIZE, 1)).toBeCloseTo(ACTUAL_SIZE * 1.1);
    expect(stepScale(ACTUAL_SIZE * 1.03, -1)).toBeCloseTo(ACTUAL_SIZE);
    expect(stepScale(MAX_SCALE, 1)).toBeCloseTo(MAX_SCALE);
    expect(stepScale(MIN_SCALE, -1)).toBeCloseTo(MIN_SCALE);
    expect(clampScale(100)).toBe(MAX_SCALE);
  });

  it("픽셀 한도를 넘으면 해상도만 낮춘다", () => {
    expect(renderScale(A4, 1, 2, 1e8)).toBe(2);
    const limited = renderScale(A4, 4, 2, 1e6);
    expect(A4.width * A4.height * limited * limited).toBeCloseTo(1e6, -1);
  });
});
