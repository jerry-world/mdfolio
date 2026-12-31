export const ZOOM_STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.2, 1.33, 1.5, 1.75, 2];
export const DEFAULT_ZOOM = 1;
export const MIN_ZOOM = ZOOM_STEPS[0];
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];
const SNAP_TO_DEFAULT = 0.02;
const MAX_WHEEL_DELTA = 10;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100));
}

// 핀치는 100% 근처에서 딱 맞추기 어려워 살짝 붙인다
export function pinchZoom(zoom: number): number {
  return Math.abs(zoom - DEFAULT_ZOOM) < SNAP_TO_DEFAULT ? DEFAULT_ZOOM : clampZoom(zoom);
}

export function stepZoom(zoom: number, direction: number): number {
  const next = direction > 0 ? ZOOM_STEPS.find((step) => step > zoom + 0.001) : [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001);
  return next ?? zoom;
}

const GESTURE_GAIN = 1.4;

// 트랙패드는 손가락을 벌릴 수 있는 폭이 좁아, 움직인 것보다 조금 더 크게 바꾼다
export function gestureZoomFactor(scale: number): number {
  return Math.max(0.01, scale) ** GESTURE_GAIN;
}

// 마우스 휠 한 칸(100 안팎)과 트랙패드 핀치(1~10)의 크기 차이를 눌러 비슷한 속도로 만든다
export function wheelZoomFactor(delta: number): number {
  return Math.exp(-Math.max(-MAX_WHEEL_DELTA, Math.min(MAX_WHEEL_DELTA, delta)) * 0.01);
}

// legacyIndex 는 0.4.3 까지 쓰던 단계 번호
export function parseZoom(stored: string | null, legacyIndex: string | null): number {
  const zoom = Number(stored);
  if (stored !== null && Number.isFinite(zoom) && zoom > 0) return clampZoom(zoom);
  return (legacyIndex !== null && ZOOM_STEPS[Number(legacyIndex)]) || DEFAULT_ZOOM;
}
