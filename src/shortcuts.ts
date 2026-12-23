export const IS_MAC = /mac/i.test(navigator.platform) || /Mac OS X/.test(navigator.userAgent);

const MAC_SYMBOLS: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥", Ctrl: "⌃" };
const OTHER_NAMES: Record<string, string> = { Mod: "Ctrl", Shift: "Shift", Alt: "Alt", Ctrl: "Ctrl" };

function formatCombination(combination: string): string {
  const parts = combination.split("+");
  if (IS_MAC) return parts.map((part) => MAC_SYMBOLS[part] ?? part).join("");
  return parts.map((part) => OTHER_NAMES[part] ?? part).join("+");
}

export function formatKeys(keys: string): string {
  return keys.split(" / ").map(formatCombination).join(" / ");
}

export const SHORTCUT_GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: "파일",
    items: [
      ["Mod+,", "설정"],
      ["Mod+T", "새 탭(새 문서)"],
      ["Mod+N", "새 창"],
      ["Mod+Shift+N", "새 창으로 이동"],
      ["Mod+O", "파일 열기"],
      ["Mod+S", "저장"],
      ["Mod+E", "편집 / 읽기 전환"],
      ["Mod+Alt+O", "폴더 열기"],
      ["Mod+P", "최근 연 파일"],
      ["Mod+W", "탭 닫기"],
      ["Mod+Shift+T", "닫은 탭 다시 열기"],
      ["Mod+R", "새로 고침"],
      ["Mod+Shift+R", IS_MAC ? "Finder에서 보기" : "폴더에서 보기"],
      ["Mod+Alt+C", "파일 경로 복사"],
    ],
  },
  {
    title: "탭",
    items: [
      ["Mod+Shift+]", "다음 탭"],
      ["Mod+Shift+[", "이전 탭"],
      ["Ctrl+Tab", "다음 탭"],
      ["Ctrl+Shift+Tab", "이전 탭"],
      ["Mod+1 … 8", "탭 1~8"],
      ["Mod+9", "마지막 탭"],
    ],
  },
  {
    title: "분할(배치)",
    items: [
      ["Mod+Alt+L", "배치"],
      ["Mod+\\", "칸 추가"],
      ["Mod+Shift+\\", "칸 합치기"],
      ["Mod+Alt+\\", "좌우 / 상하 전환"],
      ["Alt+← / Alt+→ / Alt+↑ / Alt+↓", "그 방향의 칸으로 (편집기 밖)"],
      ["Mod+Alt+→ / Mod+Alt+←", "다음 / 이전 칸"],
      ["Mod+Alt+Shift+→ / Mod+Alt+Shift+←", "탭을 다음 / 이전 칸으로"],
    ],
  },
  {
    title: "보기",
    items: [
      ["Mod+B", "사이드바"],
      ["Mod+F1", "폴더 트리로 이동"],
      ["Mod+Shift+E", "사이드바에서 현재 파일 표시"],
      ["Mod+클릭", "옆 칸에 열기"],
      ["↑ ↓ ← →", "트리 이동·펼치기·접기"],
      ["Enter", "트리에서 고른 파일 탭으로 열기"],
      ["Mod+F", "찾기"],
      ["Mod+G / Mod+Shift+G", "다음 / 이전 찾기"],
      ["Mod+Shift+O", "목차"],
      ["Mod+= / Mod+- / Mod+0", "확대 / 축소 / 실제 크기"],
      ["Mod+Shift+L", "테마 전환"],
      ["Mod+/", "단축키 보기"],
      ["Esc", "닫기"],
    ],
  },
];
