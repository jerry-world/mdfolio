export type DocWidth = "narrow" | "normal" | "wide" | "full";
export type DocFont = "sans" | "serif" | "mono";

export interface Settings {
  /** 시작할 때 지난 탭·배치 복원(첫 창) */
  restoreSession: boolean;
  /** 열어 둔 파일이 바뀌면 다시 읽기 */
  autoReload: boolean;
  /** 시작할 때 새 버전 확인(첫 창) */
  checkUpdates: boolean;
  docWidth: DocWidth;
  docFont: DocFont;
  codeWrap: boolean;
  mermaid: boolean;
  /** 폴더 트리에 점(.)으로 시작하는 폴더·파일 보이기 */
  showHidden: boolean;
  /** 폴더 트리에서 뺄 폴더 이름(쉼표로 구분) */
  ignoredFolders: string;
  /** 폴더 트리에서 .md 확장자 숨기기 */
  hideMdExtension: boolean;
  /** 문서 테마(water·github·simple·newcss·sakura·tufte) */
  docTheme: string;
}

export const DEFAULT_SETTINGS: Settings = {
  restoreSession: true,
  autoReload: true,
  checkUpdates: true,
  docWidth: "normal",
  docFont: "sans",
  codeWrap: false,
  mermaid: true,
  showHidden: false,
  ignoredFolders: "node_modules, target, dist, build, __pycache__",
  hideMdExtension: true,
  docTheme: "water",
};

// doc-styles 의 DOC_THEMES 키와 같아야 한다(설정 검사는 CSS 를 불러오지 않고 하려고 이름만 둔다)
export const DOC_THEME_IDS = ["water", "github", "simple", "newcss", "sakura", "tufte"];

export const DOC_WIDTHS: Record<DocWidth, { label: string; css: string }> = {
  narrow: { label: "좁게 (720px)", css: "720px" },
  normal: { label: "보통 (860px)", css: "860px" },
  wide: { label: "넓게 (1100px)", css: "1100px" },
  full: { label: "창에 맞춤", css: "none" },
};

export const DOC_FONTS: Record<DocFont, { label: string; css: string }> = {
  sans: {
    label: "기본 (고딕)",
    css: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", Roboto, sans-serif',
  },
  serif: { label: "명조 (세리프)", css: '"AppleMyungjo", "Nanum Myeongjo", "Noto Serif KR", "Batang", Georgia, serif' },
  mono: { label: "고정폭", css: '"SF Mono", Menlo, "D2Coding", Consolas, "Noto Sans Mono", monospace' },
};

const STORAGE_KEY = "mdfolio.settings";
export const STORAGE_PREFIX = "mdfolio.";

// 저장값을 믿지 않고 항목마다 타입·허용값을 검사해 기본값과 합친다
export function loadSettings(): Settings {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {};
  } catch {
    raw = {};
  }
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const value = raw[key];
    if (typeof value !== typeof DEFAULT_SETTINGS[key]) continue;
    if (key === "docWidth" && !(value as string in DOC_WIDTHS)) continue;
    if (key === "docFont" && !(value as string in DOC_FONTS)) continue;
    if (key === "docTheme" && !DOC_THEME_IDS.includes(value as string)) continue;
    (settings as Record<string, unknown>)[key] = value;
  }
  return settings;
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

// 다른 창에서 설정을 바꾸면 storage 이벤트로 알려 와 이 창에도 바로 반영한다
export function onSettingsChangedElsewhere(listener: (settings: Settings) => void): void {
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) listener(loadSettings());
  });
}

export function ignoredFolderList(settings: Settings): string[] {
  return settings.ignoredFolders
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}
