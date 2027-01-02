export interface PinchTarget {
  start: (x: number, y: number) => void;
  /** factor 는 두 손가락을 댔을 때의 간격에 대한 비율 */
  move: (factor: number, x: number, y: number) => void;
  end: () => void;
}

const centerOf = ([first, second]: TouchList | Touch[]) => ({
  x: (first.clientX + second.clientX) / 2,
  y: (first.clientY + second.clientY) / 2,
  distance: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
});

export function installPinch(element: HTMLElement, target: PinchTarget): void {
  let distance = 0;
  let frame = 0;
  let latest = { x: 0, y: 0, distance: 0 };
  const stop = () => {
    if (!distance) return;
    cancelAnimationFrame(frame);
    if (frame) target.move(latest.distance / distance, latest.x, latest.y);
    frame = 0;
    distance = 0;
    target.end();
  };
  element.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length !== 2) return stop();
      event.preventDefault();
      latest = centerOf(event.touches);
      distance = latest.distance || 1;
      target.start(latest.x, latest.y);
    },
    { passive: false },
  );
  element.addEventListener(
    "touchmove",
    (event) => {
      if (!distance || event.touches.length !== 2) return;
      event.preventDefault();
      latest = centerOf(event.touches);
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        target.move(latest.distance / distance, latest.x, latest.y);
      });
    },
    { passive: false },
  );
  for (const name of ["touchend", "touchcancel"]) element.addEventListener(name, stop);
}
