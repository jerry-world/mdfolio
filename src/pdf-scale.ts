/** PDF 1포인트(1/72인치)를 화면 픽셀(1/96인치)로 바꾼 값 - 이것이 100% */
export const ACTUAL_SIZE = 96 / 72;
export const MIN_SCALE = ACTUAL_SIZE * 0.25;
export const MAX_SCALE = ACTUAL_SIZE * 4;
const AUTO_MAX_SCALE = ACTUAL_SIZE * 1.25;
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

/** auto: 폭에 맞추되 넓은 칸에서 너무 커지지 않게 125% 까지만 */
export type PdfFit = "auto" | "width" | "page";

export function isPdfFit(value: unknown): value is PdfFit {
  return value === "auto" || value === "width" || value === "page";
}

export interface Size {
  width: number;
  height: number;
}

export function clampScale(scale: number, min = MIN_SCALE): number {
  return Math.min(MAX_SCALE, Math.max(min, scale));
}

// 맞춤은 최소 배율에 걸리지 않게 한다 - 좁은 화면에서 큰 쪽(16:9 발표 자료 등)이 잘린다
export function fitScale(fit: PdfFit, page: Size, area: Size): number {
  const width = area.width / page.width;
  if (fit === "width") return Math.min(width, MAX_SCALE);
  if (fit === "page") return Math.min(width, area.height / page.height, MAX_SCALE);
  return Math.min(width, AUTO_MAX_SCALE);
}

export function stepScale(scale: number, direction: number): number {
  const percent = scale / ACTUAL_SIZE;
  const next = direction > 0 ? STEPS.find((step) => step > percent + 0.005) : STEPS.filter((step) => step < percent - 0.005).pop();
  return ACTUAL_SIZE * (next ?? (direction > 0 ? STEPS[STEPS.length - 1] : Math.min(percent, STEPS[0])));
}

/** 그림판 픽셀 수가 한도를 넘으면 해상도를 낮춰 그린다(큰 도면을 확대해도 메모리가 넘치지 않게) */
export function renderScale(page: Size, scale: number, pixelRatio: number, maxPixels: number): number {
  const wanted = scale * pixelRatio;
  const pixels = page.width * page.height * wanted * wanted;
  return pixels > maxPixels ? wanted * Math.sqrt(maxPixels / pixels) : wanted;
}
