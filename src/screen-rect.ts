// 예전 WebKit 은 zoom 이 걸린 요소의 위치를 배율로 나눈 값으로 돌려준다. 한 번 재서 화면 좌표로 되돌린다
let zoomedRectsAreLocal: boolean | null = null;

export function screenRect(element: Element, zoom: number): { top: number; left: number; width: number; height: number } {
  if (zoomedRectsAreLocal === null) {
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;zoom:2";
    const inner = document.createElement("div");
    inner.style.cssText = "width:10px;height:10px";
    probe.append(inner);
    document.body.append(probe);
    zoomedRectsAreLocal = inner.getBoundingClientRect().width < 15;
    probe.remove();
  }
  const scale = zoomedRectsAreLocal ? zoom : 1;
  const rect = element.getBoundingClientRect();
  return { top: rect.top * scale, left: rect.left * scale, width: rect.width * scale, height: rect.height * scale };
}
