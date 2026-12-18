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
      ["Mod+N", "새 창"],
      ["Mod+Shift+N", "탭을 새 창으로 옮기기"],
      ["Mod+O", "파일 열기"],
      ["Mod+Alt+O", "폴더 열기(사이드바에 트리)"],
      ["Mod+P", "빠른 열기(폴더 안 파일 이름으로 찾기)"],
      ["Mod+W", "탭 닫기"],
      ["Mod+Shift+T", "닫은 탭 다시 열기"],
      ["Mod+R", "다시 읽기"],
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
      ["Mod+1 … 8", "1~8번째 탭"],
      ["Mod+9", "마지막 탭"],
    ],
  },
  {
    title: "분할(배치)",
    items: [
      ["Mod+Alt+L", "배치 고르기(1칸·좌우 2칸·상하 2칸·좌우 3칸·2×2·사용자 지정)·잠금"],
      ["Mod+\\", "칸 추가(현재 문서를 오른쪽 새 칸에)"],
      ["Mod+Shift+\\", "칸 하나로 합치기"],
      ["Mod+Alt+\\", "2칸 좌우/상하 전환"],
      ["Mod+Alt+→ / Mod+Alt+←", "다음 / 이전 칸으로"],
      ["Mod+Alt+Shift+→ / Mod+Alt+Shift+←", "탭을 다음 / 이전 칸으로 보내기"],
      ["탭 끌기", "칸의 왼쪽·오른쪽 끝까지 끌면 열을 늘려 옆에, 아래 끝까지 끌면 줄을 늘려 아래에 새 칸(미리보기). 빈자리면 그 자리에"],
      ["⠿ 끌기", "칸 순서 바꾸기(다른 칸 위로 끌면 자리 바꿈, 빈자리에 놓으면 고정)"],
    ],
  },
  {
    title: "보기",
    items: [
      ["Mod+B", "사이드바 보기/숨기기"],
      ["Mod+Shift+E", "사이드바에서 현재 파일 찾기"],
      ["Mod+클릭", "트리·빠른 열기에서 옆 분할 창에 열기"],
      ["Mod+F", "찾기"],
      ["Mod+G / Mod+Shift+G", "다음 / 이전 찾기"],
      ["Mod+Shift+O", "목차"],
      ["Mod+= / Mod+- / Mod+0", "확대 / 축소 / 실제 크기"],
      ["Mod+Shift+L", "테마 바꾸기(자동 → 라이트 → 다크)"],
      ["Mod+/", "단축키 보기"],
      ["Esc", "찾기·목차·도움말 닫기"],
    ],
  },
];
