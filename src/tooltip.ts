const GAP_PX = 6;
const EDGE_PX = 6;

// 기본 title 툴팁은 1초 가까이 늦게 떠서, data-tip 이 붙은 요소는 올리자마자 바로 띄운다
export function installTooltips(): void {
  const tip = document.createElement("div");
  tip.id = "tooltip";
  tip.hidden = true;
  document.body.append(tip);
  let current: HTMLElement | null = null;

  const hide = () => {
    current = null;
    tip.hidden = true;
  };

  const show = (element: HTMLElement) => {
    current = element;
    tip.textContent = element.dataset.tip ?? "";
    tip.hidden = false;
    const target = element.getBoundingClientRect();
    const box = tip.getBoundingClientRect();
    let left = target.left + target.width / 2 - box.width / 2;
    left = Math.max(EDGE_PX, Math.min(window.innerWidth - box.width - EDGE_PX, left));
    let top = target.bottom + GAP_PX;
    if (top + box.height > window.innerHeight - EDGE_PX) top = target.top - box.height - GAP_PX;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  };

  document.addEventListener("pointerover", (event) => {
    const element = (event.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? null;
    if (!element) hide();
    else if (element !== current) show(element);
  });
  document.addEventListener("pointerout", (event) => {
    if (!event.relatedTarget) hide();
  });
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("keydown", hide, true);
  window.addEventListener("blur", hide);
}
